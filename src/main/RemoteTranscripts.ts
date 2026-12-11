import { spawn } from 'child_process'
import { chmodSync, closeSync, existsSync, ftruncateSync, mkdirSync, openSync, rmSync, writeSync } from 'fs'
import { join } from 'path'
import type { RemoteConversation, RemoteTarget, RemoteTmuxRef } from '../shared/remoteSession'
import { isValidRemoteHost, isValidTmuxName, remoteTmuxSessionFor, REMOTE_TMUX_SOCKET, shQuote } from '../shared/remoteSession'

/**
 * Remote Chat (decision 0018, 2nd stage ②): the agent on the host writes its transcript there, the
 * Chat reads files on this Mac. Every tick, one ssh per host (multiplexed, so it is a channel on an
 * open connection, not a new login) asks for each of that host's sessions: which Claude conversation
 * runs in its tmux pane (the pane's process tree → `~/.claude/sessions/<pid>.json`, Claude's own
 * registry), and the bytes its transcript grew by. They are appended to a copy here
 * (`<dir>/<session id>.jsonl`, 0600) that the TranscriptReader reads like any transcript.
 *
 * The answer is framed: a sentinel line first (a login profile may print before it), then for each
 * session `@@ <session id> <conversation id|-> <size> <offset> <count>` and exactly `count` bytes.
 */

/** How many transcript bytes one tick brings per session: a long conversation catches up over a few ticks. */
export const REMOTE_SYNC_CHUNK_BYTES = 4 * 1024 * 1024
/** Between ticks. The Chat polls its file every 700 ms, so the copy is at most this much behind. */
export const REMOTE_SYNC_TICK_MS = 1_500
/** One tick's ssh gives up after this — a host that stops answering must not hold the next tick. */
const REMOTE_SYNC_TIMEOUT_MS = 20_000

const UUID = /^[0-9a-fA-F-]{36}$/
/** a session id we put into the script and a file name: the app makes uuids, anything else stays out */
const SESSION_ID = /^[A-Za-z0-9-]{1,64}$/

export interface RemoteSyncRow {
    sessionId: string
    tmux: RemoteTmuxRef
    /** A session in the host's terminal daemon (decision 0024): its shell's pid on the host, read instead of a tmux pane. */
    pid?: number
    /** the conversation the copy holds, '-' for none */
    known: string
    /** bytes of it already copied */
    offset: number
}

export interface RemoteSyncFrame {
    sessionId: string
    conversation: string | null
    size: number
    offset: number
    bytes: Buffer
}

/**
 * The script the host's login shell runs (POSIX sh, macOS and Linux): for each row, the Claude
 * conversation under its tmux pane — the shallowest process with a registry file — and its
 * transcript's growth since `offset`. A different conversation, or a file shorter than the offset
 * (rewritten), sends from the start. Paths are globbed there, never built here: Claude's folder
 * name for a path is made from the host's own path (`/tmp` is `/private/tmp` on a Mac).
 */
export function remoteSyncScript(rows: RemoteSyncRow[], sentinel: string, chunk = REMOTE_SYNC_CHUNK_BYTES): string {
    const lines = [
        `printf '%s\\n' ${shQuote(sentinel)}`,
        'procs=$(ps -A -o pid= -o ppid= 2>/dev/null)',
        'conv_of() {',
        // breadth-first under the pane: children before grandchildren, so the agent closest to the shell wins
        '  for p in $(printf \'%s\\n\' "$procs" | awk -v r="$1" \'{ c[$2] = c[$2] " " $1 } END { q = r; out = ""; while (q != "") { n = split(q, a, " "); q = ""; for (i = 1; i <= n; i++) { out = out " " a[i]; q = q c[a[i]] } } print out }\'); do',
        '    f="$HOME/.claude/sessions/$p.json"',
        '    [ -f "$f" ] || continue',
        '    id=$(tr -d \'\\n\' < "$f" | sed -n \'s/.*"sessionId"[[:space:]]*:[[:space:]]*"\\([0-9a-fA-F-]*\\)".*/\\1/p\')',
        '    [ -n "$id" ] && { printf \'%s\' "$id"; return 0; }',
        '  done',
        '  return 1',
        '}',
        // our socket, or the person's own tmux (an attached session, ④)
        `tm() { if [ "$1" = default ]; then shift; tmux "$@"; else shift; tmux -L ${REMOTE_TMUX_SOCKET} "$@"; fi; }`,
        'row() {',
        '  sid=$1; socket=$2; name=$3; known=$4; off=$5',
        '  if [ "$socket" = pid ]; then pane=$name; else pane=$(tm "$socket" list-panes -t "=$name" -F \'#{pane_pid}\' 2>/dev/null | head -n 1); fi',
        '  conv=""',
        '  [ -n "$pane" ] && conv=$(conv_of "$pane")',
        '  if [ -z "$conv" ]; then printf \'@@ %s - 0 0 0\\n\' "$sid"; return; fi',
        '  file=$(ls "$HOME"/.claude/projects/*/"$conv".jsonl 2>/dev/null | head -n 1)',
        '  if [ -z "$file" ]; then printf \'@@ %s %s 0 0 0\\n\' "$sid" "$conv"; return; fi',
        '  [ "$conv" = "$known" ] || off=0',
        '  size=$(wc -c < "$file" | tr -d \' \')',
        '  [ "$size" -lt "$off" ] && off=0',
        `  n=$((size - off)); [ "$n" -gt ${chunk} ] && n=${chunk}`,
        '  printf \'@@ %s %s %s %s %s\\n\' "$sid" "$conv" "$size" "$off" "$n"',
        '  [ "$n" -gt 0 ] && tail -c +$((off + 1)) "$file" | head -c "$n"',
        '  return 0',
        '}'
    ]
    for (const row of rows) {
        const where = row.pid !== undefined && Number.isInteger(row.pid) && row.pid > 0
            ? `pid ${row.pid}`
            : `${row.tmux.socket === 'default' ? 'default' : 'ours'} ${shQuote(row.tmux.name)}`
        lines.push(`row ${shQuote(row.sessionId)} ${where} ${shQuote(row.known)} ${Math.max(0, Math.floor(row.offset))}`)
    }
    lines.push('exit 0')
    return lines.join('\n')
}

/**
 * What ssh runs: the login shell (its PATH finds tmux), which hands the script to /bin/sh — the
 * person's shell may be zsh, which neither splits words nor forgives a glob that matches nothing.
 */
export function remoteSyncCommand(script: string): string {
    return `exec "$SHELL" -lc ${shQuote(`exec /bin/sh -c ${shQuote(script)}`)}`
}

/**
 * Reads the frames out of the host's answer. Whatever precedes the sentinel line is the login
 * profile's; a frame whose bytes are cut short (the connection dropped mid-answer) is left out,
 * and so is anything after it.
 */
export function parseRemoteSync(output: Buffer, sentinel: string, wanted?: ReadonlySet<string>): RemoteSyncFrame[] {
    const marker = Buffer.from(`${sentinel}\n`)
    const start = output.indexOf(marker)
    if (start < 0) return []
    const frames: RemoteSyncFrame[] = []
    let at = start + marker.length
    while (at < output.length) {
        const newline = output.indexOf(0x0a, at)
        if (newline < 0) break
        const header = /^@@ (\S+) (\S+) (\d+) (\d+) (\d+)$/.exec(output.subarray(at, newline).toString('utf8'))
        if (!header) break
        const count = Number(header[5])
        const end = newline + 1 + count
        if (end > output.length) break
        const conversation = header[2] === '-' ? null : header[2]
        if (conversation !== null && !UUID.test(conversation)) break
        at = end
        // `wanted`: the sessions asked about. A host's other frames are skipped without being kept, and
        // a session answers once — a flood of frames cannot grow this list (review)
        if (wanted && (!wanted.has(header[1]) || frames.some((frame) => frame.sessionId === header[1]))) continue
        frames.push({ sessionId: header[1], conversation, size: Number(header[3]), offset: Number(header[4]), bytes: output.subarray(newline + 1, end) })
        if (wanted && frames.length === wanted.size) break
    }
    return frames
}

export interface RemoteTranscriptSession {
    sessionId: string
    target: RemoteTarget
    /** In the host's terminal daemon: the shell's pid there (decision 0024). */
    pid?: number
}

export interface RemoteTranscriptsDeps {
    /** Remote sessions whose connection is up right now (a waiting one is left until it is back). */
    sessions: () => RemoteTranscriptSession[]
    /** The agent conversation in that session changed (null: none runs there now). */
    onConversation: (sessionId: string, conversation: RemoteConversation | null) => void
    /** Folder for the copies. */
    dir: string
    /** ssh program (tests: a fake one). */
    sshBinary?: string
    /** ssh's ControlPath folder: short (a unix socket path is at most 104 bytes) and private. */
    controlDir: string
    tickMs?: number
}

interface Copy {
    conversation: string | null
    offset: number
    /** a session with no conversation yet waits a tick between asks; one that has one is asked every tick */
}

/** Copies remote transcripts to this Mac, one tick at a time (see the file comment). */
export class RemoteTranscripts {
    private readonly copies = new Map<string, Copy>()
    /** conversation id → the stored remote session holding it (RemoteTranscripts.remember) */
    private readonly held = new Map<string, string>()
    private readonly busyHosts = new Set<string>()
    private timer: NodeJS.Timeout | null = null

    constructor(private readonly deps: RemoteTranscriptsDeps) {}

    start(): void {
        if (this.timer) return
        this.timer = setInterval(() => void this.tick(), this.deps.tickMs ?? REMOTE_SYNC_TICK_MS)
        this.timer.unref?.()
    }

    stop(): void {
        if (this.timer) clearInterval(this.timer)
        this.timer = null
    }

    /**
     * The copy the Chat reads for this conversation id, or undefined when no remote session holds it. A
     * conversation a stored session holds but this run has not copied yet answers too (its copy is missing
     * for now): never the same id's transcript on this Mac (review). Asked on every Claude `locate`, local
     * ones included — a map, not a read of the store.
     */
    fileFor(conversationId: string): string | undefined {
        for (const [sessionId, copy] of this.copies) {
            if (copy.conversation === conversationId) return this.copyPath(sessionId)
        }
        const held = this.held.get(conversationId)
        return held === undefined ? undefined : this.copyPath(held)
    }

    /** What a stored session holds (at start, and whenever it changes or the session goes): conversation id → session. */
    remember(sessionId: string, conversationId: string | null): void {
        for (const [id, owner] of this.held) if (owner === sessionId) this.held.delete(id)
        if (conversationId) this.held.set(conversationId, sessionId)
    }

    /** The session was ended: its copy goes with it. */
    forget(sessionId: string): void {
        this.copies.delete(sessionId)
        this.remember(sessionId, null)
        rmSync(this.copyPath(sessionId), { force: true })
    }

    /** One round: every host with connected sessions, at most one ssh per host at a time. */
    async tick(): Promise<void> {
        const byHost = new Map<string, RemoteTranscriptSession[]>()
        for (const session of this.deps.sessions()) {
            if (!isValidRemoteHost(session.target.host)) continue
            const list = byHost.get(session.target.host) ?? []
            list.push(session)
            byHost.set(session.target.host, list)
        }
        await Promise.all([...byHost].map(([host, sessions]) => this.syncHost(host, sessions)))
    }

    private async syncHost(host: string, sessions: RemoteTranscriptSession[]): Promise<void> {
        if (this.busyHosts.has(host)) return
        this.busyHosts.add(host)
        try {
            const rows: RemoteSyncRow[] = []
            for (const session of sessions) {
                const tmux = remoteTmuxSessionFor(session.target, session.sessionId)
                if (!isValidTmuxName(tmux.name) || !SESSION_ID.test(session.sessionId)) continue
                const copy = this.copies.get(session.sessionId)
                rows.push({ sessionId: session.sessionId, tmux, ...(session.pid ? { pid: session.pid } : {}), known: copy?.conversation ?? '-', offset: copy?.conversation ? copy.offset : 0 })
            }
            if (rows.length === 0) return
            const sentinel = `__CLIM_SYNC_${Math.random().toString(36).slice(2)}__`
            const output = await this.run(host, remoteSyncScript(rows, sentinel))
            if (!output) return
            for (const frame of parseRemoteSync(output, sentinel, new Set(rows.map((row) => row.sessionId)))) this.apply(frame)
        } finally {
            this.busyHosts.delete(host)
        }
    }

    private apply(frame: RemoteSyncFrame): void {
        const copy = this.copies.get(frame.sessionId) ?? { conversation: null, offset: 0 }
        if (frame.conversation !== copy.conversation) {
            copy.conversation = frame.conversation
            copy.offset = 0
            this.copies.set(frame.sessionId, copy)
            this.write(frame.sessionId, 0, Buffer.alloc(0))
            this.deps.onConversation(frame.sessionId, frame.conversation ? { agent: 'claude', id: frame.conversation } : null)
        }
        this.copies.set(frame.sessionId, copy)
        if (frame.conversation === null) return
        // the host restarted from 0 (a rewritten file), or we are where it continued from
        if (frame.offset !== copy.offset && frame.offset !== 0) return
        this.write(frame.sessionId, frame.offset, frame.bytes)
        copy.offset = frame.offset + frame.bytes.length
    }

    /** Writes `bytes` at `offset`, cutting the copy there first (0 = start over). 0600 in a 0700 folder. */
    private write(sessionId: string, offset: number, bytes: Buffer): void {
        mkdirSync(this.deps.dir, { recursive: true, mode: 0o700 })
        const path = this.copyPath(sessionId)
        const fd = openSync(path, existsSync(path) ? 'r+' : 'w', 0o600)
        try {
            ftruncateSync(fd, offset)
            if (bytes.length > 0) writeSync(fd, bytes, 0, bytes.length, offset)
        } finally {
            closeSync(fd)
        }
        chmodSync(path, 0o600)
    }

    /** Where the copy of this session's remote conversation is kept (whether or not it is there yet). */
    copyPath(sessionId: string): string {
        return join(this.deps.dir, `${sessionId.replace(/[^0-9a-zA-Z-]/g, '')}.jsonl`)
    }

    /**
     * After a long sleep the kept connection to each host is dead though ssh's master has not noticed:
     * ask each master to exit (`ssh -O exit`), so the next tick dials afresh instead of timing out on it.
     */
    dropConnections(hosts: string[]): void {
        for (const host of new Set(hosts)) {
            try {
                const child = spawn(this.deps.sshBinary ?? 'ssh', ['-O', 'exit', '-o', `ControlPath=${join(this.deps.controlDir, '%C')}`, host], { stdio: 'ignore' })
                child.on('error', () => undefined)
            } catch {
                // no master there: nothing to drop
            }
        }
    }

    /** One ssh, multiplexed over a kept connection; null when it failed (the next tick tries again). */
    private run(host: string, script: string): Promise<Buffer | null> {
        mkdirSync(this.deps.controlDir, { recursive: true, mode: 0o700 })
        return new Promise((resolve) => {
            const chunks: Buffer[] = []
            let size = 0
            const child = spawn(this.deps.sshBinary ?? 'ssh', [
                '-o', 'BatchMode=yes',
                '-o', 'ConnectTimeout=5',
                '-o', 'ControlMaster=auto',
                '-o', `ControlPath=${join(this.deps.controlDir, '%C')}`,
                '-o', 'ControlPersist=120',
                '-o', 'ServerAliveInterval=15',
                host,
                remoteSyncCommand(script)
            ], { stdio: ['ignore', 'pipe', 'ignore'] })
            const timer = setTimeout(() => child.kill('SIGKILL'), REMOTE_SYNC_TIMEOUT_MS)
            child.stdout.on('data', (chunk: Buffer) => {
                size += chunk.length
                // more than every session's chunk plus headers is not an answer to this script
                if (size > REMOTE_SYNC_CHUNK_BYTES * 64) child.kill('SIGKILL')
                else chunks.push(chunk)
            })
            child.on('error', () => {
                clearTimeout(timer)
                resolve(null)
            })
            child.on('close', (code) => {
                clearTimeout(timer)
                resolve(code === 0 ? Buffer.concat(chunks) : null)
            })
        })
    }
}
