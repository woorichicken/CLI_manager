import { remoteCodeResultProbe } from './RemoteCodeFolder'
import { groupSshArgs, sshControlPath } from './group/groupFiles'
import { endSsh } from './endSsh'
import { type AskedTerminal, type ForegroundReader, readerScript, readForeground } from './shellPrompt'
import { spawn } from 'child_process'
import { accessSync, constants, statSync, chmodSync, closeSync, existsSync, fstatSync, fsyncSync, ftruncateSync, mkdirSync, openSync, readSync, readdirSync, renameSync, rmSync, writeSync } from 'fs'
import { join } from 'path'
import type { TerminalSession, Workspace, NewSessionView } from '../shared/types'
import type { RemoteConversationChange, RemoteConversation, RemoteTarget, RemoteTmuxRef } from '../shared/remoteSession'
import { isValidRemoteHost, isValidTmuxName, remoteTmuxSessionFor, REMOTE_TMUX_SOCKET, shQuote } from '../shared/remoteSession'
import { hostFolder } from './RemoteCommands'
import { FIND_PYTHON } from './remoteCodexSkillsProbe'
import { FRONT_LINE_CHARS, FRONT_LINES, remoteTranscriptProbe } from './remoteTranscriptProbe'
import { OPENCODE_SESSION_ID } from './transcript/opencodeTranscript'
import { MAX_SESSION_BYTES } from './transcript/opencodeStore'
import { appLog } from './appLog'
import { MAX_FIRST_READ_BYTES } from './TranscriptReader'

type Agent = RemoteConversation['agent']

/** How many transcript bytes one tick brings per session: a long conversation catches up over a few ticks. */
export const REMOTE_SYNC_CHUNK_BYTES = 4 * 1024 * 1024
/** Between ticks. The Chat polls its file every 700 ms, so the copy is at most this much behind. */
export const REMOTE_SYNC_TICK_MS = 1_500
/** An ssh that has been silent this long is given up — a host that stops answering must not hold the next tick. */
const REMOTE_SYNC_TIMEOUT_MS = 20_000
/**
 * Log bytes one request brings for all sessions of a host together. It follows the line's speed, so that a request
 * lasts about REMOTE_SYNC_TRANSFER_MS: the watched session's next answer waits for the request before it.
 */
const REMOTE_SYNC_BUDGET = { first: 1024 * 1024, min: 256 * 1024, max: 16 * 1024 * 1024 }
const REMOTE_SYNC_TRANSFER_MS = 1_000
/** Fewer bytes than this say nothing about the line's speed. */
const MEASURED_BYTES = 64 * 1024
/** Failed requests in a row, and time behind, before the app's log hears of it: a hiccup is not news. */
const CUTS_TO_LOG = 3
const EMPTY_CUTS_BEFORE_FRESH = 2
const RETRY_AFTER_FRESH_MS = 15_000
const SSH_ERROR_BYTES = 4096
const LAG_TO_LOG_MS = 60_000
/** How much of a copy's end is asked for again after a restart, to see that the host's file still goes on from it. */
const RESUME_OVERLAP_BYTES = 4 * 1024
const ASIDE = '.aside'
/** A shorter copy that is being written, before it takes the place of the longer one. */
const CUT = '.cut'
/** What a copy keeps of a longer conversation, from its end: all that a Chat opened now reads. */
const KEPT_BYTES = MAX_FIRST_READ_BYTES
/** APFS frees the disk under a hole from this size on; a shorter one is written out as zeros (macOS 15.6 · 26.2, 2027-01-02). */
const MIN_HOLE_BYTES = 16 * 1024 * 1024
/** A copy is cut when that frees as much: each cut writes the kept bytes once more. */
const MIN_FREED_BYTES = 8 * 1024 * 1024
/** A copy known to miss bytes of its log is «behind» after this long: a usual answer is taken in within a request or two. */
export const REMOTE_BEHIND_AFTER_MS = 4_000
/**
 * The same when nothing came from the host at all. A healthy request over a slow line takes up to about 4 s with the
 * tick before it (login shell, `ps`, REMOTE_SYNC_TRANSFER_MS of bytes): counting from less would come and go with each.
 */
export const REMOTE_SILENT_AFTER_MS = 8_000

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
/** a session id we put into the script and a file name: the app makes uuids, anything else stays out */
const SESSION_ID = /^[A-Za-z0-9-]{1,64}$/

export interface RemoteSyncRow {
    sessionId: string
    tmux: RemoteTmuxRef
    code?: { id: string; owner: string }
    agent?: Agent
    version?: string
    title?: string
    opencodeHome?: boolean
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
    exitCode?: number
    /** The CODEX_HOME its log is in: the process may have one of its own. */
    codexHome?: string
    /** The folder a Codex session began in: a copy that starts later does not hold the line that says it. */
    codexCwd?: string
    /** The host began anew, at `offset`: what is before it stays there. */
    fromTail?: boolean
    /** No conversation was found: the command lines in front there. Not to be kept or logged. */
    front?: string[]
}

export function remoteSyncScript(rows: RemoteSyncRow[], sentinel: string, chunk = REMOTE_SYNC_CHUNK_BYTES, budget = REMOTE_SYNC_BUDGET.max, kept = KEPT_BYTES): string {
    const request = shQuote(JSON.stringify([rows, chunk, budget, kept]))
    const probe = rows.some(row => row.code) ? remoteCodeResultProbe + remoteTranscriptProbe : remoteTranscriptProbe
    const lines = [
        `printf '%s\\n' ${shQuote(sentinel)}`,
        FIND_PYTHON,
        `if [ -n "$py" ]; then "$py" -I -c ${shQuote(probe)} ${request} && exit 0; fi`,
        `left=${budget}`,
        'procs=$(ps -A -o pid= -o ppid= 2>/dev/null) || exit 1',
        'conv_of() {',
        // breadth-first under the pane: children before grandchildren, so the agent closest to the shell wins
        '  for p in $(printf \'%s\\n\' "$procs" | awk -v r="$1" \'{ c[$2] = c[$2] " " $1 } END { q = r; out = ""; while (q != "") { n = split(q, a, " "); q = ""; for (i = 1; i <= n; i++) { out = out " " a[i]; q = q c[a[i]]; delete c[a[i]] } } print out }\'); do',
        '    f="$HOME/.claude/sessions/$p.json"',
        '    [ -f "$f" ] || continue',
        // `claude -p` and the SDK write a registry entry too: a one-off run, not this terminal's conversation
        '    tr -d \'\\n\' < "$f" | grep -q \'"entrypoint"[[:space:]]*:[[:space:]]*"sdk\' && continue',
        '    id=$(tr -d \'\\n\' < "$f" | sed -n \'s/.*"sessionId"[[:space:]]*:[[:space:]]*"\\([0-9a-fA-F-]*\\)".*/\\1/p\')',
        '    [ -n "$id" ] && { printf \'%s\' "$id"; return 0; }',
        '  done',
        '  return 1',
        '}',
        // every command line in front there, nearest to the shell first
        'front_of() {',
        `  ps -axww -o pid= -o ppid= -o pgid= -o tpgid= -o args= 2>/dev/null | awk -v r="$1" '{ p = $1; c[$2] = c[$2] " " p; g[p] = $3; if (p == r) t = $4; $1 = $2 = $3 = $4 = ""; a[p] = substr($0, 5) } END { q = r; while (q != "") { m = split(q, b, " "); q = ""; for (i = 1; i <= m; i++) { p = b[i]; if ((t <= 0 || g[p] == t) && length(a[p]) <= ${FRONT_LINE_CHARS} && n++ < ${FRONT_LINES}) print a[p]; q = q c[p]; delete c[p] } } }'`,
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
        `  from=; [ "$off" -eq 0 ] && [ "$size" -gt ${kept} ] && { off=$((size - ${kept})); from=' tail'; }`,
        `  n=$((size - off)); [ "$n" -gt ${chunk} ] && n=${chunk}`,
        '  [ "$n" -gt "$left" ] && n=$left',
        '  left=$((left - n))',
        '  printf \'@@ %s claude %s %s %s %s%s\\n\' "$sid" "$conv" "$size" "$off" "$n" "$from"',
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
        const header = /^@@ (\S+) (?:(claude|codex|agy|opencode|-) )?(\S+) (\d+) (\d+) (\d+)(?: ([a-f0-9]{1,64}|-))?(?: ((?:[a-f0-9]{2})+))?(?: cwd=((?:[a-f0-9]{2})+))?(?: (tail))?(?: exit=(\d{1,3}))?$/.exec(output.subarray(at, newline).toString('utf8'))
        if (!header) break
        const [, sessionId, kind, id, total, startAt, length, version, home, cwd, tail, exit] = header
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
        if (conversation) {
            frames.push({
                sessionId, agent, conversation, version, size, offset, bytes,
                ...(home ? { codexHome: Buffer.from(home, 'hex').toString('utf8') } : {}),
                ...(cwd ? { codexCwd: Buffer.from(cwd, 'hex').toString('utf8') } : {}),
                ...(tail ? { fromTail: true } : {})
            })
        } else frames.push({ sessionId, agent, conversation, version, size: 0, offset, bytes: Buffer.alloc(0), front: bytes.toString('utf8').split('\n') })
        if (exit !== undefined && Number(exit) <= 255) frames[frames.length - 1].exitCode = Number(exit)
        if (wanted && frames.length === wanted.size) break
    }
    return frames
}

export interface RemoteTranscriptSession {
    sessionId: string
    target: RemoteTarget
    title?: string | null
    opencodeHome?: boolean
    /** In the host's terminal daemon: the shell's pid there (decision 0024). */
    pid?: number
    /** The terminal it is attached to (TerminalManager.attachedPty): an answer asked under another one is dropped. */
    pty?: unknown
    /** Its Chat is open: asked about first. */
    watched?: boolean
}

export interface RemoteTranscriptsDeps {
    /** Remote sessions whose connection is up right now (a waiting one is left until it is back). Asked again when an answer comes. */
    sessions: () => RemoteTranscriptSession[]
    /** The agent conversation in that session changed (null: none runs there now). */
    onConversation: (sessionId: string, conversation: RemoteConversation | null, copy: CopyState) => void
    onExitCode?: (sessionId: string, exitCode: number) => void
    /** What was seen in front: an agent with its conversation, or, without one, the command lines (`front`). */
    onAgent?: (sessionId: string, front?: string[]) => void
    /** The saved conversation is being opened again in this session: «none runs there», or its file missing, is not believed yet. */
    keeps?: (sessionId: string) => boolean
    /** A Chat holds what it read of the session's copy, and may read there again. */
    isHeld?: (sessionId: string) => boolean
    /** Folder for the copies. */
    dir: string
    /** ssh program (tests: a fake one). */
    sshBinary?: string
    /** ssh's ControlPath folder: short (a unix socket path is at most 104 bytes) and private. */
    controlDir: string
    tickMs?: number
    timeoutMs?: number
}

type CopyState = 'empty' | 'ready' | 'first-bytes'

export function batchRemoteConversations(deps: {
    workspaces: () => Workspace[]
    save: (rows: Workspace[]) => void
    remember: (id: string, conversation: RemoteConversation | null) => void
    defaults: () => (session: TerminalSession) => NewSessionView | undefined
    startingHere?: (session: TerminalSession) => boolean
    canSwitch?: (id: string) => boolean
    publish: (changes: RemoteConversationChange[]) => void
}): RemoteTranscriptsDeps['onConversation'] {
    let pending = new Map<string, { conversation: RemoteConversation | null; copy: CopyState }>()
    let retry: ReturnType<typeof setTimeout> | undefined
    function flush(): void {
        const batch = pending
        pending = new Map()
        retry = undefined
        try {
            persist(batch)
        } catch {
            const scheduled = pending.size > 0
            for (const [id, update] of batch) if (!pending.has(id)) pending.set(id, update)
            if (!scheduled) retry = setTimeout(flush, REMOTE_SYNC_TICK_MS)
        }
    }
    function persist(batch: typeof pending): void {
        const rows = deps.workspaces()
        const defaultView = deps.defaults()
        const updates: RemoteConversationChange[] = []
        let dirty = false
        for (const workspace of rows) {
            for (const session of workspace.sessions ?? []) {
                const update = batch.get(session.id)
                if (!session.remote || !update) continue
                const { conversation, copy } = update
                const previous = session.remote.conversation
                if (previous?.id !== conversation?.id || previous?.agent !== conversation?.agent) {
                    if (conversation) session.remote.conversation = conversation
                    else delete session.remote.conversation
                    dirty = true
                } else if (copy !== 'first-bytes') continue
                const starting = conversation && deps.startingHere?.(session)
                const view = conversation && (starting || copy !== 'empty') ? defaultView(session) : undefined
                updates.push({
                    sessionId: session.id, conversation, defaultView: view,
                    openNow: !!starting && view === 'chat' && deps.canSwitch?.(session.id)
                })
            }
        }
        if (dirty) deps.save(rows)
        for (const update of updates) deps.remember(update.sessionId, update.conversation)
        if (updates.length) deps.publish(updates)
    }
    return (id, conversation, copy) => {
        if (retry || !pending.size) {
            clearTimeout(retry)
            retry = undefined
            queueMicrotask(flush)
        }
        pending.set(id, { conversation, copy })
    }
}

interface Copy {
    agent: Agent | null
    /** The file's version as Python last told it: kept when the plain shell, which cannot tell, answers after it. */
    version?: string
    /** Its last bytes came from the shell; for a copy an earlier run left, unknown until one of the two has compared it. */
    byShell?: boolean
    conversation: string | null
    offset: number
    /** Bytes the host's file held beyond what was brought. */
    left?: number
    /** To be compared with the host's file before more is added: the copy's end, which starts at `offset`. */
    end?: Buffer
    /** The host said that nothing runs there, or that the file is gone: what was brought until then, out of sight. */
    aside?: Copy
}

/** How far a session's copy is known to follow the host, since its connection came up. */
interface Standing {
    /** Typing on the /new screen hides its hint before the new conversation gets a title. */
    opencodeHome?: boolean
    /** The host last answered about it; before the first answer, when it was first asked. */
    heardAt: number
    /** Since when the host's file is known to hold more than the copy. */
    behindSince?: number
    isWhole?: boolean
}

type SshRoute = 'kept' | 'fresh'

function sshReason(message: string) {
    if (/mux_client_|control socket|multiplexing/i.test(message)) return 'mux'
    if (/could not resolve hostname/i.test(message)) return 'dns'
    if (/host key verification failed/i.test(message)) return 'host-key'
    if (/permission denied/i.test(message)) return 'denied'
    if (/connection refused/i.test(message)) return 'refused'
    if (/timed out/i.test(message)) return 'timeout'
    if (/no route to host|network is unreachable/i.test(message)) return 'unreachable'
    if (/connection reset|broken pipe/i.test(message)) return 'reset'
    if (/connection closed/i.test(message)) return 'closed'
    return 'other'
}

interface SshEnd {
    why: string
    bytes: number
    reason: ReturnType<typeof sshReason>
}

interface HostCuts {
    since: number
    tries: number
    empty: number
    retryAt: number
    logged: Set<SshRoute>
}

function fileSize(path: string): number {
    return statSync(path, { throwIfNoEntry: false })?.size ?? 0
}

function readBytes(path: string, from: number): Buffer {
    const fd = openSync(path, 'r')
    try {
        const bytes = Buffer.alloc(fstatSync(fd).size - from)
        if (readSync(fd, bytes, 0, bytes.length, from) !== bytes.length) throw new Error('read short')
        return bytes
    } finally {
        closeSync(fd)
    }
}

/** A new file (0600) that holds `bytes` at `offset` and nothing before them. */
function writeBytes(path: string, bytes: Buffer, offset: number): void {
    const fd = openSync(path, 'w', 0o600)
    try {
        for (let done = 0; done < bytes.length; ) done += writeSync(fd, bytes, done, bytes.length - done, offset + done)
        fsyncSync(fd)
    } finally {
        closeSync(fd)
    }
}

/** Copies remote transcripts to this Mac, one tick at a time (decision 0028). */
export class RemoteTranscripts {
    private readonly copies = new Map<string, Copy>()
    private readonly held = new Map<string, RemoteConversation>()
    private readonly codexHomes = new Map<string, string>()
    private readonly codexCwds = new Map<string, string>()
    /** Sessions whose copy may take more of the disk than it needs: after the app starts all, then those that grew. */
    private toCut: Set<string> | null = null
    private keepsHoles: boolean | undefined
    private readonly budgets = new Map<string, number>()
    private readonly pendingProbes = new Map<string, Set<string>>()
    private readonly pendingSnapshots = new Map<string, Set<string>>()
    private readonly standings = new Map<string, Standing>()
    private readonly cuts = new Map<string, HostCuts>()
    private readonly freshPending = new Set<string>()
    private readonly lags = new Map<string, { since: number; told: boolean }>()
    private tickedAt = 0
    private timer: NodeJS.Timeout | null = null

    constructor(private readonly deps: RemoteTranscriptsDeps) {}

    /**
     * Whether the copy has been behind the host's conversation for some seconds: bytes left to bring, or no answer at
     * all. False while that is not known: not connected, just connected, or this Mac itself did not ask (it slept).
     */
    behind(sessionId: string): boolean {
        const standing = this.standings.get(sessionId)
        const now = Date.now()
        if (!standing || now - this.tickedAt >= REMOTE_SILENT_AFTER_MS) return false
        return now - (standing.behindSince ?? now) >= REMOTE_BEHIND_AFTER_MS || now - standing.heardAt >= REMOTE_SILENT_AFTER_MS
    }

    isCurrent(sessionId: string): boolean {
        const standing = this.standings.get(sessionId)
        return standing?.isWhole === true && Date.now() - standing.heardAt < REMOTE_SILENT_AFTER_MS
    }

    private noteLeft(sessionId: string, left: number): void {
        const standing = this.standings.get(sessionId)
        if (!standing) return
        standing.heardAt = Date.now()
        standing.isWhole = left <= 0
        standing.behindSince = left > 0 ? standing.behindSince ?? standing.heardAt : undefined
    }

    start(): void {
        if (this.timer) return
        const { dir } = this.deps
        for (const name of existsSync(dir) ? readdirSync(dir) : []) if (name.endsWith(ASIDE) || name.endsWith(CUT)) rmSync(join(dir, name), { force: true })
        this.timer = setInterval(() => void this.tick(), this.deps.tickMs ?? REMOTE_SYNC_TICK_MS)
        this.timer.unref?.()
    }

    stop(): void {
        if (this.timer) clearInterval(this.timer)
        this.timer = null
    }

    fileFor(conversationId: string, key?: string): string | undefined {
        if (key !== undefined) {
            const linked = this.copies.get(key)?.conversation ?? this.held.get(key)?.id
            return linked === conversationId ? this.copyPath(key) : undefined
        }
        for (const [sessionId, copy] of this.copies) {
            if (copy.conversation === conversationId) return this.copyPath(sessionId)
        }
        for (const [sessionId, { id }] of this.held) {
            if (id === conversationId) return this.copyPath(sessionId)
        }
        return undefined
    }

    codexHomeOf(sessionId: string): string | undefined {
        return this.codexHomes.get(sessionId)
    }

    /** The folder its Codex session began in, as the host last told it. */
    codexCwdOf(sessionId: string): string | undefined {
        return this.codexCwds.get(sessionId)
    }

    remember(sessionId: string, conversation: RemoteConversation | null): void {
        if (conversation) this.held.set(sessionId, conversation)
        else this.held.delete(sessionId)
    }

    /** The session was ended: its copy goes with it. */
    forget(sessionId: string): void {
        for (const pending of this.pendingProbes.values()) pending.delete(sessionId)
        for (const pending of this.pendingSnapshots.values()) pending.delete(sessionId)
        this.copies.delete(sessionId)
        this.standings.delete(sessionId)
        this.codexHomes.delete(sessionId)
        this.codexCwds.delete(sessionId)
        this.toCut?.delete(sessionId)
        this.remember(sessionId, null)
        rmSync(this.copyPath(sessionId), { force: true })
        rmSync(this.asidePath(sessionId), { force: true })
    }

    async tick(): Promise<void> {
        this.cutOne()
        const byHost = new Map<string, RemoteTranscriptSession[]>()
        const sessions = this.deps.sessions()
        const now = Date.now()
        const woke = now - this.tickedAt >= REMOTE_SILENT_AFTER_MS
        if (woke) this.cuts.clear()
        const connected = new Set(woke ? [] : sessions.map((session) => session.sessionId))
        for (const sessionId of this.standings.keys()) if (!connected.has(sessionId)) this.standings.delete(sessionId)
        this.tickedAt = now
        for (const session of sessions) {
            if (!isValidRemoteHost(session.target.host)) continue
            const list = byHost.get(session.target.host) ?? []
            list.push(session)
            byHost.set(session.target.host, list)
        }
        await Promise.all([...byHost].map(([host, sessions]) => this.syncHost(host, sessions)))
        for (const map of [this.cuts, this.lags]) for (const host of map.keys()) if (!byHost.has(host)) map.delete(host)
        for (const [host, sessions] of byHost) this.logLag(host, sessions)
    }

    /** The log hears of a host's line when it fails time after time and when it answers again, not of every request. */
    private noteRequest(host: string, session: string, cut: (SshEnd & { route: SshRoute; kept: number }) | null): void {
        const now = Date.now()
        const before = this.cuts.get(host)
        if (!cut) {
            this.cuts.delete(host)
            if (before?.logged.size) appLog.event('remote-chat-answers', { session, tries: before.tries, ms: now - before.since })
            return
        }
        const failing = before ?? { since: now, tries: 0, empty: 0, retryAt: 0, logged: new Set<SshRoute>() }
        failing.tries++
        failing.empty = cut.route === 'kept' && !cut.bytes ? failing.empty + 1 : 0
        if (cut.route === 'fresh' && !cut.bytes) failing.retryAt = now + RETRY_AFTER_FRESH_MS
        this.cuts.set(host, failing)
        if (failing.logged.has(cut.route)) return
        if (cut.route === 'kept' && failing.empty < EMPTY_CUTS_BEFORE_FRESH && failing.tries < CUTS_TO_LOG) return
        failing.logged.add(cut.route)
        appLog.event('remote-chat-cut', { session, tries: failing.tries, ms: now - failing.since, ...cut })
    }

    private logLag(host: string, sessions: RemoteTranscriptSession[]): void {
        const now = Date.now()
        const late = sessions.filter(({ sessionId }) => this.behind(sessionId))
        const lag = this.lags.get(host)
        if (!late.length) {
            this.lags.delete(host)
            if (lag?.told) appLog.event('remote-chat-caught-up', { session: sessions[0].sessionId, ms: now - lag.since })
        } else if (!lag) this.lags.set(host, { since: now, told: false })
        else if (!lag.told && now - lag.since >= LAG_TO_LOG_MS) {
            lag.told = true
            const left = late.reduce((sum, { sessionId }) => sum + (this.copies.get(sessionId)?.left ?? 0), 0)
            appLog.event('remote-chat-behind', { session: late[0].sessionId, late: late.length, sessions: sessions.length, bytes: left })
        }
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

    /** What reads the keys typed into that terminal on `host`; null when it did not say in time. */
    async foregroundReader(host: string, terminal: AskedTerminal, withinMs: number): Promise<ForegroundReader | null> {
        const mark = `__CLIM_READS_${Math.random().toString(36).slice(2)}__`
        const script = isValidRemoteHost(host) ? readerScript(terminal, mark) : null
        const output = script && (await this.run(host, script, undefined, withinMs))
        return output ? readForeground(output.toString('utf8'), mark) : null
    }

    /** Frames of the sessions still attached to the terminal they were asked about. */
    private async request(host: string, rows: (RemoteSyncRow & { pty: unknown })[], pending: Map<string, Set<string>>): Promise<RemoteSyncFrame[]> {
        if (!rows.length || pending.has(host)) return []
        const cuts = this.cuts.get(host)
        if (cuts && Date.now() < cuts.retryAt) return []
        const route = cuts && cuts.empty >= EMPTY_CUTS_BEFORE_FRESH && !this.freshPending.has(host) ? 'fresh' : 'kept'
        if (route === 'fresh') this.freshPending.add(host)
        const wanted = new Set(rows.map(row => row.sessionId))
        pending.set(host, wanted)
        try {
            const sentinel = `__CLIM_SYNC_${Math.random().toString(36).slice(2)}__`
            const budget = this.budgets.get(host) ?? REMOTE_SYNC_BUDGET.first
            let whole = false
            let ended: SshEnd = { why: 'no-ssh', bytes: 0, reason: 'other' }
            const script = remoteSyncScript(rows, sentinel, REMOTE_SYNC_CHUNK_BYTES, budget, this.canCut() ? KEPT_BYTES : Number.MAX_SAFE_INTEGER)
            const onEnd = (complete: boolean, bytesPerMs: number | undefined, how: SshEnd) => {
                whole = complete
                ended = how
                if (bytesPerMs === undefined) return
                const next = Math.min(bytesPerMs * REMOTE_SYNC_TRANSFER_MS, budget * 2, REMOTE_SYNC_BUDGET.max)
                this.budgets.set(host, Math.floor(Math.max(next, REMOTE_SYNC_BUDGET.min)))
            }
            const output = await this.run(host, script, { route, ended: onEnd })
            const frames = output ? parseRemoteSync(output, sentinel, wanted) : []
            const answered = whole && !!output?.includes(sentinel)
            if (answered) this.noteRequest(host, rows[0].sessionId, null)
            else if (route === 'kept' || this.cuts.get(host) === cuts) {
                this.noteRequest(host, rows[0].sessionId, { ...ended, why: whole ? 'no-answer' : ended.why, route, kept: frames.length })
            }
            if (!output) return []
            // a session it said nothing about is one it cannot tell of (no lsof there), not one it is slow with
            if (answered) {
                for (const { sessionId } of rows) {
                    const standing = this.standings.get(sessionId)
                    if (standing) standing.heardAt = Date.now()
                }
            }
            const asked = new Map(rows.map(row => [row.sessionId, row.pty]))
            const attached = new Map(this.deps.sessions().map(session => [session.sessionId, session.pty]))
            return frames
                .filter(({ sessionId }) => attached.has(sessionId) && attached.get(sessionId) === asked.get(sessionId))
        } finally {
            if (route === 'fresh') this.freshPending.delete(host)
            pending.delete(host)
        }
    }

    private async syncHost(host: string, sessions: RemoteTranscriptSession[]): Promise<void> {
        const rows: (RemoteSyncRow & { pty: unknown })[] = []
        const copies = new Map(sessions.map(({ sessionId }) => {
            const current = this.copies.get(sessionId) ?? this.leftCopy(sessionId)
            return [sessionId, current?.aside ?? current]
        }))
        // an end to compare is of use only whole, so those go before the rest. Then the shortest backlog first: a long
        // one would take the whole request, time after time
        const turn = ({ sessionId, watched }: RemoteTranscriptSession): number[] => {
            const copy = copies.get(sessionId)
            return [watched ? 0 : copy?.end ? 1 : 2, copy?.left ?? 0]
        }
        for (const session of [...sessions].sort((a, b) => turn(a)[0] - turn(b)[0] || turn(a)[1] - turn(b)[1])) {
            if (this.pendingSnapshots.get(host)?.has(session.sessionId)) continue
            const tmux = remoteTmuxSessionFor(session.target, session.sessionId)
            if (!isValidTmuxName(tmux.name) || !SESSION_ID.test(session.sessionId)) continue
            const standing: Standing = this.standings.get(session.sessionId) ?? { heardAt: Date.now() }
            standing.opencodeHome = session.title === 'OpenCode' && (session.opencodeHome || standing.opencodeHome)
            this.standings.set(session.sessionId, standing)
            const copy = copies.get(session.sessionId)
            const code = session.target.code
            rows.push({
                ...(code && session.target.command && code.exitCode === undefined ? { code: { id: code.id, owner: code.owner } } : {}),
                sessionId: session.sessionId, tmux, pid: session.pid, pty: session.pty,
                title: session.title?.startsWith('OC | ') ? session.title.slice(0, 128) : undefined,
                opencodeHome: standing.opencodeHome || undefined,
                agent: copy?.agent ?? undefined, version: copy?.version,
                known: copy?.conversation ?? '-', offset: copy?.offset ?? 0
            })
        }
        const changed = new Set<string>()
        for (const frame of await this.request(host, rows, this.pendingProbes)) {
            if (frame.exitCode !== undefined) this.deps.onExitCode?.(frame.sessionId, frame.exitCode)
            this.deps.onAgent?.(frame.sessionId, frame.front)
            if (frame.codexHome) {
                this.codexHomes.set(frame.sessionId, frame.codexHome)
                const cwd = hostFolder(frame.codexCwd)
                if (cwd) this.codexCwds.set(frame.sessionId, cwd)
                else this.codexCwds.delete(frame.sessionId)
            }
            if (frame.agent === 'opencode' && frame.size === 0) {
                changed.add(frame.sessionId)
                this.noteLeft(frame.sessionId, 1)
            } else this.apply(frame)
        }
        if (!changed.size) return
        const snapshots = rows.filter(row => changed.has(row.sessionId)).map(row => ({ ...row, fetchSnapshot: true }))
        for (const frame of await this.request(host, snapshots, this.pendingSnapshots)) this.apply(frame)
    }

    private apply(frame: RemoteSyncFrame): void {
        const { sessionId, conversation, agent } = frame
        const version = frame.version === '-' ? undefined : frame.version
        let { offset, bytes } = frame
        const isAnew = !offset || frame.fromTail === true
        if (isAnew && !bytes.length) offset = 0
        const previous = this.copies.get(sessionId)
        const empty = conversation === null || (frame.size === 0 && conversation === (previous?.conversation ?? this.held.get(sessionId)?.id))
        if (empty && this.deps.keeps?.(sessionId)) return this.noteLeft(sessionId, 0)
        const changed = previous ? previous.conversation !== conversation || previous.agent !== agent
            : Boolean(conversation || this.held.has(sessionId))
        const asked = previous?.aside ?? previous
        if (!isAnew) {
            if (!asked) return
            const { end } = asked
            const isAnother = asked.version && version && asked.version !== version
            const onDisk = fileSize(previous?.aside ? this.asidePath(sessionId) : this.copyPath(sessionId))
            if (asked.conversation !== conversation || asked.agent !== agent || asked.offset !== offset || isAnother
                || onDisk < offset + (end?.length ?? 0)) return this.startOver(frame)
            if (end) {
                if (bytes.length < end.length && offset + bytes.length < frame.size) {
                    asked.left = frame.size - offset
                    return this.noteLeft(sessionId, asked.left)
                }
                if (!bytes.subarray(0, end.length).equals(end)) return this.startOver(frame)
                offset += end.length
                bytes = bytes.subarray(end.length)
            } else if (!bytes.length) {
                asked.left = frame.size - offset
                return this.noteLeft(sessionId, asked.left)
            } else if (!asked.byShell !== !!version) {
                // the host's plain shell and its Python took turns, and the shell cannot tell which file it read:
                // asked once more, with the end to compare
                this.copies.set(sessionId, { ...asked, ...this.endOf(sessionId), left: frame.size - offset })
                return this.noteLeft(sessionId, frame.size - offset)
            }
            if (previous?.aside) {
                renameSync(this.asidePath(sessionId), this.copyPath(sessionId))
                this.toCut?.add(sessionId)
            }
        }
        const isGone = frame.size === 0 && (conversation === null || (conversation === asked?.conversation && agent === asked.agent))
        const aside = isGone ? previous?.aside ?? this.setAside(sessionId, previous) : undefined
        if (!aside && isAnew && (changed || previous?.aside)) rmSync(this.asidePath(sessionId), { force: true })
        if (bytes.length > 0 || (isAnew && (changed || previous?.offset))) this.write(sessionId, offset, bytes, isAnew)
        const copied = offset + bytes.length
        const left = copied ? frame.size - copied : Math.min(frame.size, KEPT_BYTES)
        const same = conversation && conversation === asked?.conversation && agent === asked.agent ? asked : undefined
        const byShell = bytes.length ? !version : same?.byShell ?? !version
        this.copies.set(sessionId, { conversation, agent, version: version ?? same?.version, byShell, offset: copied, left, aside })
        this.noteLeft(sessionId, left)
        const firstBytes = !previous?.offset && copied > 0
        if (changed || firstBytes) {
            this.deps.onConversation(sessionId, conversation && agent ? { agent, id: conversation } : null,
                firstBytes ? 'first-bytes' : copied ? 'ready' : 'empty')
        }
    }

    /** What came does not go on from the copy. Asked for again in the same way, the host would send the same again. */
    private startOver({ sessionId, size }: RemoteSyncFrame): void {
        const copy = this.copies.get(sessionId)
        if (!copy) return
        rmSync(this.asidePath(sessionId), { force: true })
        this.copies.set(sessionId, { conversation: copy.conversation, agent: copy.agent, version: (copy.aside ?? copy).version, offset: 0, left: Math.min(size, KEPT_BYTES) })
        this.noteLeft(sessionId, size)
    }

    /**
     * A host that is starting up, or whose `lsof` did not answer, says for a moment that no conversation runs there. The
     * Chat shows none then, as for one that ended; the bytes wait beside it for the same conversation to come back.
     * Not those the shell went on with: it may have read on in another file, and coming anew puts that right.
     */
    private setAside(sessionId: string, copy: Copy | undefined): Copy | undefined {
        if (!copy?.conversation || !copy.offset || copy.byShell || copy.agent === 'opencode') return undefined
        const end = this.endOf(sessionId)
        if (!end) return undefined
        renameSync(this.copyPath(sessionId), this.asidePath(sessionId))
        return { ...copy, ...end }
    }

    /**
     * The copy an earlier run of the app left of the conversation the session holds, taken up at its end. A database
     * snapshot (OpenCode) is not a log that grows: it comes anew.
     */
    private leftCopy(sessionId: string): Copy | undefined {
        const held = this.held.get(sessionId)
        const end = held && held.agent !== 'opencode' ? this.endOf(sessionId) : undefined
        if (!held || !end) return undefined
        const copy = { conversation: held.id, agent: held.agent, ...end }
        this.copies.set(sessionId, copy)
        return copy
    }

    /** The end of the copy on disk. It never starts at 0: from there the host's answer is a new copy. */
    private endOf(sessionId: string): { offset: number; end: Buffer } | undefined {
        if (!existsSync(this.copyPath(sessionId))) return undefined
        const fd = openSync(this.copyPath(sessionId), 'r')
        try {
            const { size } = fstatSync(fd)
            if (!size) return undefined
            const offset = Math.max(1, size - RESUME_OVERLAP_BYTES)
            const end = Buffer.alloc(size - offset)
            if (readSync(fd, end, 0, end.length, offset) !== end.length) return undefined
            return { offset, end }
        } finally {
            closeSync(fd)
        }
    }

    /**
     * Cuts one copy that takes more of the disk than it needs to its last KEPT_BYTES. Not one that a Chat holds: it waits
     * until that is let go. Not an OpenCode snapshot, which is one value.
     */
    private cutOne(): void {
        this.toCut ??= new Set(this.held.keys())
        for (const sessionId of this.toCut) {
            const agent = this.copies.get(sessionId)?.agent ?? this.held.get(sessionId)?.agent
            const path = this.copyPath(sessionId)
            const stat = statSync(path, { throwIfNoEntry: false })
            const from = (stat?.size ?? 0) - KEPT_BYTES
            if (!stat || !agent || agent === 'opencode' || from < MIN_HOLE_BYTES || stat.blocks * 512 - KEPT_BYTES < MIN_FREED_BYTES || !this.canCut()) {
                this.toCut.delete(sessionId)
                continue
            }
            if (this.deps.isHeld?.(sessionId)) continue
            this.toCut.delete(sessionId)
            this.cut(path, from)
            return
        }
    }

    /**
     * Puts a file in the copy's place that holds the bytes from `from` on where they stood, after a hole: an offset in the
     * copy stays one in the host's file. When it cannot be written whole (a full disk) the copy stays as it is.
     */
    private cut(path: string, from: number): void {
        const shorter = path + CUT
        try {
            const kept = readBytes(path, from)
            writeBytes(shorter, kept, from)
            renameSync(shorter, path)
        } catch {
            rmSync(shorter, { force: true })
        }
    }

    /** Whether this disk frees what is under a hole. HFS+ writes it out as zeros: there, copies come and stay whole. */
    private canCut(): boolean {
        if (this.keepsHoles !== undefined) return this.keepsHoles
        const probe = join(this.deps.dir, `hole${CUT}`)
        try {
            mkdirSync(this.deps.dir, { recursive: true, mode: 0o700 })
            writeBytes(probe, Buffer.alloc(1), MIN_HOLE_BYTES)
            this.keepsHoles = statSync(probe).blocks * 512 < MIN_FREED_BYTES
        } catch {
            return true
        } finally {
            rmSync(probe, { force: true })
        }
        return this.keepsHoles
    }

    /**
     * Writes `bytes` at `offset`, cutting the copy there first; `isAnew`: nothing of the copy before stays, and what is
     * before `offset` is a hole. 0600 in a 0700 folder.
     */
    private write(sessionId: string, offset: number, bytes: Buffer, isAnew: boolean): void {
        mkdirSync(this.deps.dir, { recursive: true, mode: 0o700 })
        const path = this.copyPath(sessionId)
        const fd = openSync(path, existsSync(path) ? 'r+' : 'w', 0o600)
        try {
            ftruncateSync(fd, isAnew ? 0 : offset)
            if (bytes.length > 0) writeSync(fd, bytes, 0, bytes.length, offset)
        } finally {
            closeSync(fd)
        }
        chmodSync(path, 0o600)
        this.toCut?.add(sessionId)
    }

    hasReadableCopy(sessionId: string): boolean {
        const path = this.copyPath(sessionId)
        try {
            const file = statSync(path)
            if (!file.isFile() || !file.size) return false
            accessSync(path, constants.R_OK)
            return true
        } catch {
            return false
        }
    }

    /** Where the copy of this session's remote conversation is kept (whether or not it is there yet). */
    copyPath(sessionId: string): string {
        return join(this.deps.dir, `${sessionId.replace(/[^0-9a-zA-Z-]/g, '')}.jsonl`)
    }

    private asidePath(sessionId: string): string {
        return this.copyPath(sessionId) + ASIDE
    }

    /**
     * After a long sleep the kept connection to each host is dead though ssh's master has not noticed:
     * ask each master to exit (`ssh -O exit`), so the next tick dials afresh instead of timing out on it.
     */
    dropConnections(hosts: string[]): void {
        for (const host of new Set(hosts)) {
            this.cuts.delete(host)
            try {
                const child = spawn(this.deps.sshBinary ?? 'ssh', [...groupSshArgs(host), '-O', 'exit', '-o', `ControlPath=${sshControlPath(host, this.deps.controlDir)}`, host], { stdio: 'ignore' })
                child.on('error', () => undefined)
            } catch {
                // no master there: nothing to drop
            }
        }
    }

    /**
     * What the host answered, also when the line was cut or went silent
     * (parseRemoteSync leaves out the frame that was cut). `ended`: whether it came whole, and how fast when that shows.
     * `withinMs`: the whole answer is due by then, however much a login profile prints first.
     */
    private run(host: string, script: string, sync?: {
        route: SshRoute
        ended: (whole: boolean, bytesPerMs: number | undefined, how: SshEnd) => void
    }, withinMs?: number): Promise<Buffer | null> {
        mkdirSync(this.deps.controlDir, { recursive: true, mode: 0o700 })
        return new Promise((resolve) => {
            const chunks: Buffer[] = []
            let size = 0
            let flood = false
            let silent = false
            // from the first bytes on: how long the host looked around before is not the line's speed
            let first: { at: number; size: number } | null = null
            let last = 0
            const control = sync?.route === 'fresh'
                ? ['-o', 'ControlMaster=no', '-o', 'ControlPath=none']
                : ['-o', 'ControlMaster=auto', '-o', `ControlPath=${sshControlPath(host, this.deps.controlDir)}`, '-o', 'ControlPersist=120']
            const diagnostic = sync && appLog.on ? Buffer.alloc(SSH_ERROR_BYTES) : null
            let read = 0
            const child = spawn(this.deps.sshBinary ?? 'ssh', [
                ...groupSshArgs(host),
                '-o', 'BatchMode=yes',
                '-o', 'ConnectTimeout=5',
                ...control,
                '-o', 'ServerAliveInterval=15',
                host,
                remoteSyncCommand(script)
            ], { stdio: ['ignore', 'pipe', diagnostic ? 'pipe' : 'ignore'] })
            child.stderr?.on('data', (chunk: Buffer) => {
                if (diagnostic && read < diagnostic.length) read += chunk.copy(diagnostic, read)
            })
            const timer = setTimeout(() => {
                silent = true
                endSsh(child)
            }, withinMs ?? this.deps.timeoutMs ?? REMOTE_SYNC_TIMEOUT_MS)
            child.stdout?.on('data', (chunk: Buffer) => {
                size += chunk.length
                last = Date.now()
                if (withinMs === undefined) timer.refresh()
                if (!first && size >= RESUME_OVERLAP_BYTES) first = { at: last, size }
                // more than every session's chunk plus headers is not an answer to this script
                if (size > REMOTE_SYNC_CHUNK_BYTES * 64) {
                    flood = true
                    endSsh(child)
                } else chunks.push(chunk)
            })
            child.on('error', () => {
                clearTimeout(timer)
                resolve(null)
            })
            child.on('close', (code) => {
                clearTimeout(timer)
                const speed = first && size - first.size >= MEASURED_BYTES ? (size - first.size) / Math.max(1, last - first.at) : undefined
                sync?.ended(code === 0, speed, {
                    why: flood ? 'too-much' : silent ? 'silent' : `ssh-exit-${code ?? 'signal'}`,
                    bytes: size,
                    reason: diagnostic && read ? sshReason(diagnostic.toString('utf8', 0, read)) : 'other'
                })
                resolve(flood ? null : Buffer.concat(chunks))
            })
        })
    }
}
