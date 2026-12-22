import { spawn } from 'child_process'
import { chmodSync, closeSync, existsSync, ftruncateSync, mkdirSync, openSync, rmSync, writeSync } from 'fs'
import { join } from 'path'
import type { RemoteConversation, RemoteTarget, RemoteTmuxRef } from '../shared/remoteSession'
import { isValidRemoteHost, isValidTmuxName, remoteTmuxSessionFor, REMOTE_TMUX_SOCKET, shQuote } from '../shared/remoteSession'
import { isInteractiveAgent } from './remoteResume'
import { FRONT_LINE_CHARS, FRONT_LINES, remoteTranscriptProbe } from './remoteTranscriptProbe'
import { OPENCODE_SESSION_ID } from './transcript/opencodeTranscript'
import { MAX_SESSION_BYTES } from './transcript/opencodeStore'

type Agent = RemoteConversation['agent']

/** How many transcript bytes one tick brings per session: a long conversation catches up over a few ticks. */
export const REMOTE_SYNC_CHUNK_BYTES = 4 * 1024 * 1024
/** Between ticks. The Chat polls its file every 700 ms, so the copy is at most this much behind. */
export const REMOTE_SYNC_TICK_MS = 1_500
/** One tick's ssh gives up after this — a host that stops answering must not hold the next tick. */
const REMOTE_SYNC_TIMEOUT_MS = 20_000

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
/** a session id we put into the script and a file name: the app makes uuids, anything else stays out */
const SESSION_ID = /^[A-Za-z0-9-]{1,64}$/

export interface RemoteSyncRow {
    sessionId: string
    tmux: RemoteTmuxRef
    agent?: Agent
    version?: string
    title?: string
    fetchSnapshot?: boolean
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
    agent: Agent | null
    version?: string
    size: number
    offset: number
    bytes: Buffer
    /** An agent is in front there and has no conversation to be found yet (Codex and OpenCode, until the first message). */
    fresh?: boolean
}

export function remoteSyncScript(rows: RemoteSyncRow[], sentinel: string, chunk = REMOTE_SYNC_CHUNK_BYTES): string {
    const request = shQuote(JSON.stringify([rows, chunk]))
    const lines = [
        `printf '%s\\n' ${shQuote(sentinel)}`,
        `if command -v python3 >/dev/null 2>&1; then python3 -I -c ${shQuote(remoteTranscriptProbe)} ${request} && exit 0; fi`,
        'procs=$(ps -A -o pid= -o ppid= 2>/dev/null) || exit 1',
        'conv_of() {',
        // breadth-first under the pane: children before grandchildren, so the agent closest to the shell wins
        '  for p in $(printf \'%s\\n\' "$procs" | awk -v r="$1" \'{ c[$2] = c[$2] " " $1 } END { q = r; out = ""; while (q != "") { n = split(q, a, " "); q = ""; for (i = 1; i <= n; i++) { out = out " " a[i]; q = q c[a[i]] } } print out }\'); do',
        '    f="$HOME/.claude/sessions/$p.json"',
        '    [ -f "$f" ] || continue',
        // `claude -p` and the SDK write a registry entry too: a one-off run, not this terminal's conversation
        '    tr -d \'\\n\' < "$f" | grep -q \'"entrypoint"[[:space:]]*:[[:space:]]*"sdk\' && continue',
        '    id=$(tr -d \'\\n\' < "$f" | sed -n \'s/.*"sessionId"[[:space:]]*:[[:space:]]*"\\([0-9a-fA-F-]*\\)".*/\\1/p\')',
        '    [ -n "$id" ] && { printf \'%s\' "$id"; return 0; }',
        '  done',
        '  return 1',
        '}',
        // every command line in front there, nearest to the shell first; which of them is an agent is judged on this Mac
        'front_of() {',
        `  ps -axww -o pid= -o ppid= -o pgid= -o tpgid= -o args= 2>/dev/null | awk -v r="$1" '{ p = $1; c[$2] = c[$2] " " p; g[p] = $3; if (p == r) t = $4; $1 = $2 = $3 = $4 = ""; a[p] = substr($0, 5) } END { q = r; while (q != "") { m = split(q, b, " "); q = ""; for (i = 1; i <= m; i++) { p = b[i]; if ((t <= 0 || g[p] == t) && length(a[p]) <= ${FRONT_LINE_CHARS} && n++ < ${FRONT_LINES}) print a[p]; q = q c[p] } } }'`,
        '}',
        // our socket, or the person's own tmux (an attached session, ④)
        `tm() { if [ "$1" = default ]; then shift; tmux "$@"; else shift; tmux -L ${REMOTE_TMUX_SOCKET} "$@"; fi; }`,
        'row() {',
        '  sid=$1; socket=$2; name=$3; known=$4; off=$5',
        '  if [ "$socket" = pid ]; then pane=$name; else pane=$(tm "$socket" list-panes -t "=$name" -F \'#{pane_pid}\' 2>/dev/null | head -n 1); fi',
        '  conv=""',
        '  [ -n "$pane" ] && conv=$(conv_of "$pane")',
        '  if [ -z "$conv" ]; then front=; [ -n "$pane" ] && front=$(front_of "$pane"); n=$(printf %s "$front" | wc -c | tr -d \' \'); printf \'@@ %s - - %s 0 %s\\n%s\' "$sid" "$n" "$n" "$front"; return; fi',
        '  file=$(ls "$HOME"/.claude/projects/*/"$conv".jsonl 2>/dev/null | head -n 1)',
        '  if [ -z "$file" ]; then printf \'@@ %s claude %s 0 0 0\\n\' "$sid" "$conv"; return; fi',
        '  [ "$conv" = "$known" ] || off=0',
        '  size=$(wc -c < "$file" | tr -d \' \')',
        '  [ "$size" -lt "$off" ] && off=0',
        `  n=$((size - off)); [ "$n" -gt ${chunk} ] && n=${chunk}`,
        '  printf \'@@ %s claude %s %s %s %s\\n\' "$sid" "$conv" "$size" "$off" "$n"',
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
        const header = /^@@ (\S+) (?:(claude|codex|agy|opencode|-) )?(\S+) (\d+) (\d+) (\d+)(?: ([a-f0-9]{1,64}|-))?$/.exec(output.subarray(at, newline).toString('utf8'))
        if (!header) break
        const [, sessionId, kind, id, total, startAt, length, version] = header
        const size = Number(total)
        const offset = Number(startAt)
        const count = Number(length)
        const end = newline + 1 + count
        const conversation = id === '-' ? null : id
        const agent = conversation ? (kind ?? 'claude') as Agent : null
        if (conversation && (kind === '-' || !(agent === 'opencode' ? OPENCODE_SESSION_ID : UUID).test(id))) break
        if (!conversation && ((kind && kind !== '-') || offset || size !== count)) break
        if (!Number.isSafeInteger(size) || offset + count > size || end > output.length) break
        if (agent === 'opencode' ? size > MAX_SESSION_BYTES || (count !== 0 && count !== size) : count > REMOTE_SYNC_CHUNK_BYTES) break
        at = end
        // `wanted`: the sessions asked about. A host's other frames are skipped without being kept, and
        // a session answers once — a flood of frames cannot grow this list (review)
        if (wanted && (!wanted.has(sessionId) || frames.some((frame) => frame.sessionId === sessionId))) continue
        const bytes = output.subarray(newline + 1, end)
        // what is in front there is judged here and kept nowhere
        if (conversation) frames.push({ sessionId, agent, conversation, version, size, offset, bytes })
        else frames.push({ sessionId, agent, conversation, version, size: 0, offset, bytes: Buffer.alloc(0), fresh: bytes.toString('utf8').split('\n').some((line) => isInteractiveAgent(line.trim().split(/\s+/))) })
        if (wanted && frames.length === wanted.size) break
    }
    return frames
}

export interface RemoteTranscriptSession {
    sessionId: string
    target: RemoteTarget
    title?: string | null
    /** In the host's terminal daemon: the shell's pid there (decision 0024). */
    pid?: number
    /** The terminal it is attached to (TerminalManager.attachedPty): an answer asked under another one is dropped. */
    pty?: unknown
}

export interface RemoteTranscriptsDeps {
    /** Remote sessions whose connection is up right now (a waiting one is left until it is back). Asked again when an answer comes. */
    sessions: () => RemoteTranscriptSession[]
    /** The agent conversation in that session changed (null: none runs there now). */
    onConversation: (sessionId: string, conversation: RemoteConversation | null) => void
    /** An agent of that session was seen in front, whether or not its conversation changed. */
    onAgent?: (sessionId: string) => void
    /** The saved conversation is being opened again in this session: «none runs there», or its file missing, is not believed yet. */
    keeps?: (sessionId: string) => boolean
    /** Folder for the copies. */
    dir: string
    /** ssh program (tests: a fake one). */
    sshBinary?: string
    /** ssh's ControlPath folder: short (a unix socket path is at most 104 bytes) and private. */
    controlDir: string
    tickMs?: number
}

interface Copy {
    agent: Agent | null
    version?: string
    conversation: string | null
    offset: number
}

/** Copies remote transcripts to this Mac, one tick at a time (decision 0028). */
export class RemoteTranscripts {
    private readonly copies = new Map<string, Copy>()
    private readonly held = new Map<string, string>()
    private readonly pendingProbes = new Map<string, Set<string>>()
    private readonly pendingSnapshots = new Map<string, Set<string>>()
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

    fileFor(conversationId: string, key?: string): string | undefined {
        if (key !== undefined) {
            const linked = this.copies.get(key)?.conversation ?? this.held.get(key)
            return linked === conversationId ? this.copyPath(key) : undefined
        }
        for (const [sessionId, copy] of this.copies) {
            if (copy.conversation === conversationId) return this.copyPath(sessionId)
        }
        for (const [sessionId, id] of this.held) {
            if (id === conversationId) return this.copyPath(sessionId)
        }
        return undefined
    }

    remember(sessionId: string, conversationId: string | null): void {
        if (conversationId) this.held.set(sessionId, conversationId)
        else this.held.delete(sessionId)
    }

    /** The session was ended: its copy goes with it. */
    forget(sessionId: string): void {
        for (const pending of this.pendingProbes.values()) pending.delete(sessionId)
        for (const pending of this.pendingSnapshots.values()) pending.delete(sessionId)
        this.copies.delete(sessionId)
        this.remember(sessionId, null)
        rmSync(this.copyPath(sessionId), { force: true })
    }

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

    /**
     * Whether the shell `pid` on `host` is alone in the foreground group of its terminal; null when it could not be read.
     * A program a login profile runs shares the shell's group, so the group's other members count too; one it runs with
     * `exec` has the shell's pid, so the name counts as well: a common shell, or that Mac's login shell.
     */
    async shellInFront(host: string, pid: number): Promise<boolean | null> {
        if (!isValidRemoteHost(host) || !Number.isInteger(pid) || pid <= 0) return null
        const sentinel = `__CLIM_FRONT_${Math.random().toString(36).slice(2)}__`
        const output = (await this.run(host, `ps -A -o pid= -o pgid= -o tpgid= -o comm= | awk -v p=${pid} -v own="\${SHELL##*/}" '{ g[$1] = $2 } $1 == p { t = $3; name = $4; sub(/^-/, "", name); sub(/.*\\//, "", name) } END { n = 0; for (q in g) if (g[q] == t) n++; print "${sentinel}", (p in g) ? (g[p] == t && n == 1 && (name == own || name ~ /^(ba|z|da|k|tc|c|fi)?sh$/) ? "shell" : "busy") : "gone" }'`))?.toString('utf8')
        const answer = output?.split('\n').find((line) => line.startsWith(sentinel))?.slice(sentinel.length).trim()
        return answer === 'shell' ? true : answer === 'busy' ? false : null
    }

    /** Frames of the sessions still attached to the terminal they were asked about. */
    private async request(host: string, rows: (RemoteSyncRow & { pty: unknown })[], pending: Map<string, Set<string>>): Promise<RemoteSyncFrame[]> {
        if (!rows.length || pending.has(host)) return []
        const wanted = new Set(rows.map(row => row.sessionId))
        pending.set(host, wanted)
        try {
            const sentinel = `__CLIM_SYNC_${Math.random().toString(36).slice(2)}__`
            const output = await this.run(host, remoteSyncScript(rows, sentinel))
            if (!output) return []
            const asked = new Map(rows.map(row => [row.sessionId, row.pty]))
            const attached = new Map(this.deps.sessions().map(session => [session.sessionId, session.pty]))
            return parseRemoteSync(output, sentinel, wanted)
                .filter(({ sessionId }) => attached.has(sessionId) && attached.get(sessionId) === asked.get(sessionId))
        } finally {
            pending.delete(host)
        }
    }

    private async syncHost(host: string, sessions: RemoteTranscriptSession[]): Promise<void> {
        const rows: (RemoteSyncRow & { pty: unknown })[] = []
        for (const session of sessions) {
            if (this.pendingSnapshots.get(host)?.has(session.sessionId)) continue
            const tmux = remoteTmuxSessionFor(session.target, session.sessionId)
            if (!isValidTmuxName(tmux.name) || !SESSION_ID.test(session.sessionId)) continue
            const copy = this.copies.get(session.sessionId)
            rows.push({
                sessionId: session.sessionId, tmux, pid: session.pid, pty: session.pty,
                title: session.title?.startsWith('OC | ') ? session.title.slice(0, 128) : undefined,
                agent: copy?.agent ?? undefined, version: copy?.version,
                known: copy?.conversation ?? '-', offset: copy?.offset ?? 0
            })
        }
        const changed = new Set<string>()
        for (const frame of await this.request(host, rows, this.pendingProbes)) {
            if (frame.agent || frame.fresh) this.deps.onAgent?.(frame.sessionId)
            if (frame.agent === 'opencode' && frame.size === 0) changed.add(frame.sessionId)
            else this.apply(frame)
        }
        if (!changed.size) return
        const snapshots = rows.filter(row => changed.has(row.sessionId)).map(row => ({ ...row, fetchSnapshot: true }))
        for (const frame of await this.request(host, snapshots, this.pendingSnapshots)) this.apply(frame)
    }

    private apply(frame: RemoteSyncFrame): void {
        const { sessionId, conversation, agent, version, offset, bytes } = frame
        const previous = this.copies.get(sessionId)
        const empty = conversation === null || (frame.size === 0 && conversation === (previous?.conversation ?? this.held.get(sessionId)))
        if (empty && this.deps.keeps?.(sessionId)) return
        const changed = previous ? previous.conversation !== conversation || previous.agent !== agent
            : Boolean(conversation || this.held.has(sessionId))
        if (offset && (changed || previous?.offset !== offset || previous.version !== version)) return
        if (changed || bytes.length > 0 || (previous && previous.offset !== offset)) this.write(sessionId, offset, bytes)
        this.copies.set(sessionId, { conversation, agent, version, offset: offset + bytes.length })
        if (changed) this.deps.onConversation(sessionId, conversation && agent ? { agent, id: conversation } : null)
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
