/**
 * The app's side of the terminal daemon (decision 0023): starts the daemon when none answers, talks to it over its
 * Unix socket, and hands TerminalManager pty objects that look like node-pty's (pid · write · resize · kill · onData
 * · onExit) so the rest of the app does not care where a pty lives.
 *
 * Endpoint: `<userData>/pty-daemon/` (0700) holds `token` (0600), `daemon.log`, `daemon.pid` (Orca: pid, generation), `daemon.identity` (pid, protocol, start time) and the socket
 * `v<protocol>.sock` (0600). A socket path longer than macOS allows (104 bytes) moves to a short folder under the
 * temp directory named by a hash of the long one.
 */
import net from 'net'
import type { Duplex } from 'stream'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { checkSocketFolder, PtyDaemonEndpointError } from './socketFolder'
import type { HostBehind } from './hostChanging'
import { withGuessedMouseEncoding } from '../../shared/terminalSnapshot'
import { execFileSync, spawn } from 'child_process'
import { createHash, randomBytes } from 'crypto'
import {
    ClientMessage,
    DaemonMessage,
    PTY_DAEMON_HANDOFF_FEATURE,
    PTY_DAEMON_MAX_LINE_BYTES,
    PTY_DAEMON_PROTOCOL,
    PtyDaemonAttach,
    PtyDaemonTerminalInfo,
    socketFileName,
    takeLines
} from './protocol'
import type { PtyDaemonRunning } from '../../shared/types'

/** `sun_path` is 104 bytes on macOS including the terminating NUL. */
const MAX_SOCKET_PATH_BYTES = 103
/** A temp directory too deep for a socket name (a job's own TMPDIR): the system's shared one, private folder inside. */
const SHORT_SOCKET_ROOT = '/tmp'
/** A started daemon answers within this, or the app gives up and keeps ptys in its own process. */
const LAUNCH_TIMEOUT_MS = 8_000
const CONNECT_RETRY_MS = 100
const REQUEST_TIMEOUT_MS = 10_000
/**
 * After the daemon could not be reached or started, new terminals start in the app for this long without asking again
 * — a daemon that is alive but silent would otherwise cost every new terminal the whole launch wait (Orca
 * DEGRADED_DAEMON_RECOVERY_RETRY_MS, degraded-daemon-fresh-spawn-routing.ts — 04039cd, MIT).
 */
const RETRY_AFTER_FAILURE_MS = 30_000
/** How long quitting waits for the daemon to confirm it ended every pty. */
const SHUTDOWN_WAIT_MS = 5_000
/** How long a daemon of an earlier protocol has to answer its own hello and list before it is left alone. */
const LEGACY_ASK_MS = 2_000

/**
 * A daemon of an earlier protocol (left by an update that changed it — QA-01). Its hello, list and shutdown have kept
 * their shape across protocols 1–3 (orca-port/contract.ts), so it is asked in its own words, like Orca's legacy adapters
 * (providers/routing/daemon-legacy-adapters.ts:16-54) — it is not taken over: only ended once nothing runs in it.
 * Returns its live terminal count, or null when it does not answer (or refuses the token).
 */
function askLegacyDaemon(socketPath: string, protocol: number, token: string, then: 'list' | 'shutdown-if-idle' | 'shutdown'): Promise<number | null> {
    return new Promise((resolve) => {
        const socket = net.connect(socketPath)
        let buffer = ''
        let settled = false
        /** After `shutdown`: the answer is the daemon closing the connection (it ends its ptys first). */
        let endsWith: number | null = null
        const done = (value: number | null): void => {
            if (settled) return
            settled = true
            clearTimeout(timer)
            socket.end()
            resolve(value)
        }
        const timer = setTimeout(() => {
            socket.destroy()
            done(endsWith)
        }, LEGACY_ASK_MS)
        const write = (m: object): void => {
            socket.write(JSON.stringify(m) + '\n')
        }
        const shutDown = (live: number): void => {
            endsWith = live
            write({ t: 'shutdown' })
        }
        socket.on('error', () => done(endsWith))
        socket.on('close', () => done(endsWith))
        socket.on('connect', () => write({ t: 'hello', protocol, token }))
        socket.on('data', (chunk) => {
            buffer = takeLines(buffer + chunk.toString('utf8'), (line) => {
                let m: { t?: string; ok?: boolean; rid?: number; terminals?: Array<{ exited?: unknown }> }
                try {
                    m = JSON.parse(line)
                } catch {
                    return done(null)
                }
                if (m.t === 'hello') {
                    if (!m.ok) return done(null)
                    if (then === 'shutdown') return shutDown(0)
                    write({ t: 'list', rid: 1 })
                } else if (m.t === 'reply' && m.rid === 1) {
                    const live = (m.terminals ?? []).filter((t) => !t.exited).length
                    if (live === 0 && then === 'shutdown-if-idle') return shutDown(0)
                    done(live)
                }
            })
        })
    })
}
/** A daemon answers hello at once; an endpoint that does not (a hung process, or not a daemon) is given up on. */
const HELLO_TIMEOUT_MS = 2_000
/** A dropped connection: tries to reach the same daemon again before its ptys count as lost (Orca: 5 within 60 s). */
const RECOVER_ATTEMPTS = 5
const RECOVER_RETRY_MS = 500
/** The daemon runs the new code on trial for up to 30 s; the answer to a check comes after that. */
const HANDOFF_CHECK_TIMEOUT_MS = 40_000
/** Nothing asked and nothing half attached for this long: the connection may drop without disturbing anything. */
const HANDOFF_QUIET_MS = 300
/** The daemon keeps a passed check for five minutes. */
const HANDOFF_QUIET_WAIT_MS = 4 * 60_000
/** The new code starting: connections wait in the listener meanwhile, so these are only for one that timed out. */
const HANDOFF_RECOVER_ATTEMPTS = 15
const HANDOFF_RETRY_MS = 100
/**
 * Input typed while the daemon changes its code goes in when it is back, unless the last of it for that terminal is older
 * than this: the screen has moved on. All of a terminal's or none — the end of a line without its start is another command.
 */
const HANDOFF_INPUT_KEPT_MS = 5_000

/** `ps` reports elapsed time in whole seconds. */
const START_TIME_TOLERANCE_MS = 3_000
/** How long a running daemon whose socket name is gone has to put it back before it is ended (QA-02 race). */
const RECLAIM_WAIT_MS = 3_000
/** How long a daemon told to end (SIGTERM) has before it is killed. */
const RECLAIM_END_WAIT_MS = 2_000

/**
 * A connect that proves nothing listens there (Orca isDaemonGoneError, endpoint/identity/daemon-endpoint-errors.ts:
 * 13-21 — 04039cd, MIT). A hello that times out does not: a stopped daemon accepts and answers later.
 */
function daemonGone(e: unknown): boolean {
    const code = (e as NodeJS.ErrnoException)?.code
    return code === 'ENOENT' || code === 'ECONNREFUSED'
}
/** The daemon answered and refused the token: it is there (its token is about to be written, or written again). */
class PtyDaemonTokenRefusedError extends Error {}

/** `[[dd-]hh:]mm:ss` */
function elapsedSeconds(etime: string): number | null {
    const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(etime)
    if (!m) return null
    return Number(m[1] ?? 0) * 86_400 + Number(m[2] ?? 0) * 3_600 + Number(m[3]) * 60 + Number(m[4])
}

/** Start time and command line of a running process, or null when `ps` cannot tell. */
function processIdentity(pid: number): { startedAtMs: number; command: string } | null {
    try {
        const out = execFileSync('/bin/ps', ['-ww', '-o', 'etime=,command=', '-p', String(pid)], { encoding: 'utf8', timeout: 2_000 })
        const line = out.split('\n').find((l) => l.trim()) ?? ''
        const [etime, ...command] = line.trim().split(/\s+/)
        const seconds = elapsedSeconds(etime ?? '')
        if (seconds === null) return null
        return { startedAtMs: Date.now() - seconds * 1000, command: command.join(' ') }
    } catch {
        return null
    }
}

export interface PtyDaemonPaths {
    dir: string
    socket: string
    token: string
    log: string
}

const SALT_PATTERN = /^[0-9a-f]{32}$/

/**
 * A random value only this user can read (0600), mixed into the name of a socket folder under the shared /tmp so
 * another account cannot work it out and make that folder first. Kept beside the daemon folder, not in it: a removed
 * daemon folder (QA-06) must not move the socket name away from the daemon still listening there. Published whole:
 * written to a private temporary file and hard-linked into place, so a reader sees either no salt or all of it, and
 * the first link wins — a second creator reads the winner's. A salt file that is not ours, not a plain file, or not a
 * salt is refused rather than replaced: replacing it would move the address of a daemon that may be listening.
 */
function socketSalt(userData: string): string {
    const file = path.join(userData, 'pty-socket-salt')
    const existing = readSalt(file)
    if (existing !== null) return existing
    fs.mkdirSync(userData, { recursive: true, mode: 0o700 })
    const draft = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
    fs.writeFileSync(draft, randomBytes(16).toString('hex') + '\n', { mode: 0o600, flag: 'wx' })
    try {
        fs.linkSync(draft, file)
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
    } finally {
        fs.rmSync(draft, { force: true })
    }
    const published = readSalt(file)
    if (published === null) throw new PtyDaemonEndpointError(`pty daemon socket salt ${file} is missing after it was written`)
    return published
}

/** The salt, or null when there is none yet; anything else there is refused (PtyDaemonEndpointError). */
function readSalt(file: string): string | null {
    let stat: fs.Stats
    try {
        stat = fs.lstatSync(file)
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw e
    }
    const uid = typeof process.getuid === 'function' ? process.getuid() : stat.uid
    if (!stat.isFile() || stat.uid !== uid || (stat.mode & 0o077) !== 0) {
        throw new PtyDaemonEndpointError(`pty daemon socket salt ${file} is not this user's private file`)
    }
    const salt = fs.readFileSync(file, 'utf8').trim()
    if (!SALT_PATTERN.test(salt)) throw new PtyDaemonEndpointError(`pty daemon socket salt ${file} does not hold a salt — remove it while no terminal host runs`)
    return salt
}

export function ptyDaemonPaths(userData: string): PtyDaemonPaths {
    const dir = path.join(userData, 'pty-daemon')
    let socket = path.join(dir, socketFileName())
    if (Buffer.byteLength(socket) > MAX_SOCKET_PATH_BYTES) {
        const hash = createHash('sha256').update(dir).digest('hex').slice(0, 12)
        socket = path.join(os.tmpdir(), `climanager-pty-${hash}`, socketFileName())
        if (Buffer.byteLength(socket) > MAX_SOCKET_PATH_BYTES) {
            try {
                const uid = typeof process.getuid === 'function' ? process.getuid() : 0
                const name = createHash('sha256').update(dir).update(socketSalt(userData)).digest('hex').slice(0, 12)
                socket = path.join(SHORT_SOCKET_ROOT, `climanager-pty-${uid}-${name}`, socketFileName())
            } catch (e) {
                console.warn(`[pty-daemon] no short socket address, terminals run in the app: ${String(e)}`)
            }
        }
    }
    return { dir, socket, token: path.join(dir, 'token'), log: path.join(dir, 'daemon.log') }
}

export { PtyDaemonEndpointError, checkSocketFolder } from './socketFolder'

/** Our daemon runs without its socket and would not end: no second daemon may start beside it. */
export class PtyDaemonHostStuckError extends Error {
    constructor(pid: number) {
        super(`terminal host ${pid} runs without its socket and did not end`)
    }
}

async function waitForExit(pid: number, ms: number): Promise<void> {
    const until = Date.now() + ms
    while (pidAlive(pid) && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, CONNECT_RETRY_MS))
}

/** The process groups of a process's direct children — a daemon's are its terminals' sessions. */
function childProcessGroups(pid: number): number[] {
    try {
        const out = execFileSync('/bin/ps', ['-A', '-o', 'ppid=,pgid='], { encoding: 'utf8', timeout: 2_000 })
        const groups = new Set<number>()
        for (const line of out.split('\n')) {
            const [ppid, pgid] = line.trim().split(/\s+/).map(Number)
            if (ppid === pid && Number.isInteger(pgid) && pgid > 1 && pgid !== pid) groups.add(pgid)
        }
        return [...groups]
    } catch {
        return []
    }
}

function pidAlive(pid: number): boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch {
        return false
    }
}

function readTrimmed(file: string): string {
    try {
        return fs.readFileSync(file, 'utf8').trim()
    } catch {
        return ''
    }
}

/** A pty the daemon owns, shaped like the node-pty object TerminalManager already uses. */
export class DaemonPty {
    private dataListeners: Array<(data: string) => void> = []
    private exitListeners: Array<(exit: DaemonPtyExit) => void> = []
    /** Output and an exit that came before TerminalManager listened — kept, not dropped. */
    private early: string[] = []
    private earlyExit: DaemonPtyExit | null = null
    private exited = false
    /** The daemon's screen-wipe guard moved a wiped screen into the scrollback (rendering invariant 8). */
    onScreenSaved?: (rows: number) => void
    /** This client stalled on the pty and the daemon dropped `dropped` bytes of its output (keep-tail). */
    onGap?: (dropped: number) => void
    /**
     * Attached again (after a gap or a dropped connection): lay `attach.snapshot` down as the history, then call
     * `confirmAttached` — what followed the snapshot waits in the daemon until then.
     */
    onReattached?: (attach: PtyDaemonAttach) => void | Promise<void>
    /** @internal */
    reattaching = false
    /**
     * A size asked while there was no connection: the daemon never got it, so it is sent once the pty is attached again
     * (Orca: resize notifications can be dropped — daemon-pty-session-control.ts:315-318).
     */
    unsentSize: { cols: number; rows: number } | null = null
    /** The last size asked that the daemon has not confirmed (`size`); a reattach asks it again if the pty differs. */
    requestedSize: { cols: number; rows: number } | null = null
    /** @internal Asked while this reattach went on: its copy can be of the size before, confirmed or not. */
    sizeWhileReattaching: { cols: number; rows: number } | null = null
    /** @internal A resize went out since the last attach — a reattach does not send the wanted size twice. */
    resizedSinceAttach = false
    private resendsLeft = 0
    /** A Cmd+K asked while there was no connection: sent before the pty is attached again, so its copy comes back clear. */
    unsentClear = false
    /** @internal Killed by this app: a recovery does not attach to it again. */
    killed = false
    /** @internal Let go of by this app (`detach`): a recovery does not attach to it again either. */
    detached = false
    readonly owner = 'daemon' as const

    constructor(
        private readonly client: PtyDaemonClient,
        readonly id: string,
        readonly pid: number,
        /**
         * The incarnation this object stands for (protocol 2): chosen here for a spawn, learned from the reply for an
         * attach (null until then). Output and exits of another incarnation under the same id are not this pty's.
         */
        public gen: string | null = null
    ) {}

    onData(listener: (data: string) => void): void {
        this.dataListeners.push(listener)
        const early = this.early.splice(0)
        if (early.length > 0) listener(early.join(''))
    }

    onExit(listener: (exit: DaemonPtyExit) => void): void {
        this.exitListeners.push(listener)
        if (this.earlyExit) listener(this.earlyExit)
    }

    /** The connection ended with input to this pty still in this process: it did not go, and is not sent again. */
    onInputLost?: () => void

    write(data: string): void {
        this.client.send({ t: 'input', id: this.id, data, ...this.fence() }, (error) => { if (error) this.onInputLost?.() })
    }

    /**
     * Whether keys can reach the daemon now. Keys are not queued while the connection is down: typed against a screen
     * that may have moved on, they could land in another program (Orca PtyWriteUnavailableError,
     * daemon-pty-session-input.ts:21-63 — refused and said, not replayed).
     */
    get writable(): boolean {
        return this.client.connected || this.client.keepsInput
    }

    get attached(): boolean {
        return this.client.isAttached(this)
    }

    /** What a reattach asks for when the copy it brought has another size. */
    get wantedSize(): { cols: number; rows: number } | null {
        return this.unsentSize ?? this.requestedSize ?? this.sizeWhileReattaching
    }

    /** @internal The connection dropped, and the screen it came back with is not laid down yet. */
    dropped: HostBehind | null = null

    /**
     * What this app shows of the terminal may be behind it. Only a person's own keys go in then: an Enter the app presses
     * for someone else could answer a question that came up meanwhile. Null while there is no connection at all: nothing
     * goes in, and `writable` says so.
     */
    get behind(): HostBehind | null {
        if (this.client.keepsInput) return 'updating'
        return this.client.connected ? this.dropped : null
    }

    resize(cols: number, rows: number): void {
        this.requestedSize = { cols, rows }
        if (this.reattaching) this.sizeWhileReattaching = { cols, rows }
        this.resendsLeft = 1
        this.resizedSinceAttach = true
        this.unsentSize = this.client.send({ t: 'resize', id: this.id, cols, rows, ...this.fence() }) ? null : { cols, rows }
    }

    /** @internal The daemon says what it applied: confirmed, or asked once more when it is not what was asked. */
    /** The daemon says the pty has this size and this client asked for none: the Mac that owns it resized it. */
    onHostSize?: (cols: number, rows: number) => void

    appliedSize(cols: number, rows: number): void {
        const wanted = this.requestedSize
        if (!wanted) {
            this.onHostSize?.(cols, rows)
            return
        }
        if (wanted.cols === cols && wanted.rows === rows) {
            this.requestedSize = null
            return
        }
        if (this.resendsLeft <= 0) return
        this.resendsLeft--
        this.client.send({ t: 'resize', id: this.id, cols: wanted.cols, rows: wanted.rows, ...this.fence() })
    }

    kill(): void {
        this.killed = true
        // Fenced, and delivered once the connection is back when there is none now (Orca fenced termination).
        if (!this.client.send({ t: 'kill', id: this.id, ...this.fence() }) && this.gen) this.client.killWhenBack(this.id, this.gen)
        this.client.forget(this.id, this)
    }

    /** The view-side history (main's mirror) was cleared: the daemon's copy forgets it too. */
    clearHistory(): void {
        this.unsentClear = !this.client.send({ t: 'clear', id: this.id, ...this.fence() })
    }

    /** @internal */
    sendUnsentClear(): void {
        if (this.unsentClear && this.client.send({ t: 'clear', id: this.id, ...this.fence() })) this.unsentClear = false
    }

    /** The adopted history is drawn into main's mirror: the daemon may release the output it held for us. */
    confirmAttached(): void {
        this.client.attachConfirmed(this)
        this.client.send({ t: 'attached', id: this.id, ...this.fence() })
    }

    private fence(): { gen?: string } {
        return this.gen ? { gen: this.gen } : {}
    }

    /** @internal */
    emitData(data: string): void {
        if (this.dataListeners.length === 0) this.early.push(data)
        for (const listener of this.dataListeners) listener(data)
    }

    /** @internal */
    emitExit(exit: DaemonPtyExit): void {
        this.dropped = null
        // Once: the daemon may also answer a later message for this id with an exit (G12).
        if (this.exited) return
        this.exited = true
        if (this.exitListeners.length === 0) this.earlyExit = exit
        for (const listener of this.exitListeners) listener(exit)
    }
}

/**
 * How a daemon pty ended. `hostLost`: the connection to the daemon dropped (it crashed or was killed) — the program
 * did not exit, its host did, as Orca tells «agent process lost» from a program exit (catalogue G13).
 */
export interface DaemonPtyExit {
    exitCode: number
    signal?: number
    hostLost?: true
}

/** The daemon did not start a pty. `running`: it already runs one with that id (another app started it). */
export class PtyDaemonSpawnError extends Error {
    readonly running: boolean
    constructor(readonly id: string, readonly reason: string) {
        super(`pty daemon could not start ${id}: ${reason}`)
        this.running = /already running/.test(reason)
    }
}

/**
 * A daemon process that is there but did not answer (stopped, overloaded): what it holds is still its own — an attach
 * waits for it instead of starting the session again (Orca: an attach goes to the session's owner,
 * daemon-pty-router.ts:157; only fresh spawns go elsewhere).
 */
/**
 * A sliding window that lets a dead daemon be started again but contains a crash loop (Orca 04039cd
 * src/main/daemon/launch/daemon-respawn-throttle.ts, MIT): five launches a minute.
 */
export type DaemonRespawnAdmission =
    | { allowed: true }
    | { allowed: false; reason: 'crash_loop'; attemptsInWindow: number; retryAfterMs: number }

export class DaemonRespawnThrottle {
    private readonly maxAttempts: number
    private readonly windowMs: number
    private readonly now: () => number
    private attempts: number[] = []

    constructor(options: { maxAttempts?: number; windowMs?: number; now?: () => number } = {}) {
        this.maxAttempts = options.maxAttempts ?? 5
        this.windowMs = options.windowMs ?? 60_000
        this.now = options.now ?? Date.now
    }

    admit(): DaemonRespawnAdmission {
        const now = this.now()
        this.attempts = this.attempts.filter((at) => now - at < this.windowMs)
        if (this.attempts.length >= this.maxAttempts) {
            const oldest = this.attempts[0] as number
            return { allowed: false, reason: 'crash_loop', attemptsInWindow: this.attempts.length, retryAfterMs: Math.max(0, this.windowMs - (now - oldest)) }
        }
        this.attempts.push(now)
        return { allowed: true }
    }
}

export class DaemonCrashLoopError extends Error {
    override readonly name = 'DaemonCrashLoopError'
    constructor(admission: Extract<DaemonRespawnAdmission, { allowed: false }>) {
        super(
            `the terminal host failed ${admission.attemptsInWindow} times in a row; not starting it again for ` +
                `${Math.ceil(admission.retryAfterMs / 1000)}s (see daemon.log)`
        )
    }
}

export class PtyDaemonSilentError extends Error {
    override readonly name = 'PtyDaemonSilentError'
}

const KEPT_WHILE_HANDING_OVER: ReadonlySet<ClientMessage['t']> = new Set(['input', 'resize', 'clear', 'kill'])

type Pending = { resolve: (m: Extract<DaemonMessage, { t: 'reply' }>) => void; timer: NodeJS.Timeout }

export interface PtyDaemonLaunch {
    /** The app's own executable; run with ELECTRON_RUN_AS_NODE=1. */
    execPath: string
    /** Bundled daemon entry (out/main/ptyDaemon.js). */
    entry: string
    appVersion?: string
    /**
     * Ask a daemon of another version to change to this build. Not from a checkout: it shares the installed app's user
     * data, and the sessions a person works in would go on inside its node_modules.
     */
    handsOver?: boolean
    /** Settings › Terminal: asked right before, so switching it off counts at once. */
    handoffAllowed?: () => boolean
}

export function handsOverFrom(app: { packaged: boolean; ownUserData: boolean }): boolean {
    return app.packaged || app.ownUserData
}

/**
 * Another Mac's daemon, reached through a byte pipe — `ssh <host> <bridge>` (decision 0024). The bridge on the host says
 * hello with the host's token, so this client sends none, never starts a daemon, and never asks after older ones.
 */
export interface PtyDaemonTransport {
    open(): Duplex
    /** For messages: «mac-mini». */
    describe: string
}

/** A dropped pipe to another Mac is retried this often at most, for as long as the client is kept. */
const TRANSPORT_RETRY_MAX_MS = 30_000

export class PtyDaemonClient {
    private socket: Duplex | null = null
    private connecting: Promise<void> | null = null
    private nextRid = 1
    private pending = new Map<number, Pending>()
    private ptys = new Map<string, DaemonPty>()
    /** The daemon this client talks to (pid · generation), once connected. */
    daemon: { pid: number; generation: string } | null = null
    /** What the daemon said it can do (PTY_DAEMON_FEATURES); empty from an older daemon. */
    features: string[] = []
    /** The app version whose code the daemon runs; null from an older daemon. */
    daemonVersion: string | null = null
    /** disconnect() was called and no connection was made since: a dropped pipe is not tried again. */
    private closed = false
    /** The connection came up (true) or dropped (false) — a remote daemon's state for the host mark (decision 0024). */
    onConnection?: (connected: boolean) => void
    /** Input kept while the daemon changed its code was given up for these terminals: nobody else knows it was typed. */
    onInputTooLate?: (ids: string[]) => void
    /** The connection dropped (the daemon died): every pty it held is gone. */
    onLost?: () => void

    constructor(
        readonly paths: PtyDaemonPaths,
        private readonly launch: PtyDaemonLaunch,
        readonly options: { transport?: PtyDaemonTransport } = {}
    ) {}

    /** Connects, starting the daemon first when none answers. */
    ensure(): Promise<void> {
        if (this.leaving) return this.leaving.then(() => this.ensure())
        if (this.socket && !this.socket.destroyed) return Promise.resolve()
        if (!this.connecting) {
            this.connecting = this.connectOrLaunch()
                .then(
                    () => {
                        this.failure = null
                    },
                    (e: unknown) => {
                        this.failure = { error: e, until: Date.now() + RETRY_AFTER_FAILURE_MS }
                        throw e
                    }
                )
                .finally(() => {
                    this.connecting = null
                })
        }
        return this.connecting
    }

    private failure: { error: unknown; until: number } | null = null

    get connected(): boolean {
        return Boolean(this.socket && !this.socket.destroyed && this.daemon)
    }

    async spawn(request: Omit<Extract<ClientMessage, { t: 'spawn' }>, 't' | 'rid'>): Promise<DaemonPty> {
        // Fresh spawns only: an attach still goes to the daemon that holds the session (Orca degraded routing).
        if (this.failure && Date.now() < this.failure.until) throw this.failure.error
        await this.ensure()
        // Registered before asking, under its own incarnation: the first output can arrive in the same read as the reply,
        // and whatever an earlier pty under this id still has in flight is not this one's.
        const gen = randomBytes(8).toString('hex')
        const p = new DaemonPty(this, request.id, 0, gen)
        this.ptys.set(request.id, p)
        const reply = await this.request({ t: 'spawn', rid: 0, ...request, gen })
        if (!reply.ok) {
            this.forget(request.id, p)
            // No answer in time: the daemon may still start it when it wakes, and the app is about to start the session
            // itself (R8). The kill names this incarnation, so it ends that one and never another app's pty under the
            // same id (second review #4; Orca fenced termination). Messages keep their order: it lands after the spawn.
            if (reply.error === 'timeout') this.send({ t: 'kill', id: request.id, gen })
            const refused = new PtyDaemonSpawnError(request.id, reply.error)
            // Connected but silent: the next new terminals do not wait for it either.
            if (reply.error === 'timeout') this.failure = { error: refused, until: Date.now() + RETRY_AFTER_FAILURE_MS }
            throw refused
        }
        ;(p as { pid: number }).pid = reply.pid!
        return p
    }

    /**
     * As `list`, but 'silent' when a daemon process is there and did not answer — what it holds is unknown then, not
     * nothing.
     */
    async listForTakeover(): Promise<PtyDaemonTerminalInfo[] | null | 'silent'> {
        try {
            await this.connectOrReclaim()
        } catch (e) {
            if (daemonGone(e)) return null
            return this.daemonAlive() ? 'silent' : null
        }
        const reply = await this.request({ t: 'list', rid: 0 })
        if (reply.ok) return reply.terminals ?? []
        return this.daemonAlive() ? 'silent' : null
    }

    /**
     * True while our daemon — the one that wrote daemon.pid — runs (a stopped one counts: it may answer later). A live
     * pid is not enough (Orca daemon-pid-identity.ts:71-100): daemon.identity must name that pid and this protocol
     * (another protocol listens on another socket), and the process must have started when it says, running our entry. When `ps` cannot tell, it
     * counts as ours — the sessions it may hold are kept rather than started twice.
     */
    daemonAlive(): boolean {
        let pid: number
        let identity: { pid?: unknown; protocol?: unknown; startedAtMs?: unknown }
        try {
            pid = Number(fs.readFileSync(path.join(this.paths.dir, 'daemon.pid'), 'utf8').split('\n')[0])
            identity = JSON.parse(fs.readFileSync(path.join(this.paths.dir, 'daemon.identity'), 'utf8'))
        } catch {
            return false
        }
        const startedAtMs = Number(identity?.startedAtMs)
        if (!Number.isInteger(pid) || pid <= 0 || identity.pid !== pid) return false
        if (identity.protocol !== PTY_DAEMON_PROTOCOL || !Number.isFinite(startedAtMs)) return false
        try {
            process.kill(pid, 0)
        } catch {
            // ESRCH: gone. EPERM: another user's process, not a daemon this user started.
            return false
        }
        const running = processIdentity(pid)
        if (!running) return true
        return running.command.includes(this.launch.entry) && Math.abs(running.startedAtMs - startedAtMs) <= START_TIME_TOLERANCE_MS
    }

    /** As `list`, of a daemon that listens now: none is started, waited for or ended for it. Null when it does not answer. */
    async listIfListening(): Promise<PtyDaemonTerminalInfo[] | null> {
        try {
            await this.connectExisting()
        } catch {
            return null
        }
        const reply = await this.request({ t: 'list', rid: 0 })
        return reply.ok ? reply.terminals ?? [] : null
    }

    /** The running daemon, which outlives app updates: null when none runs. `version` is null for one that did not note it. */
    running(): PtyDaemonRunning | null {
        if (!this.daemonAlive()) return null
        try {
            const identity = JSON.parse(fs.readFileSync(path.join(this.paths.dir, 'daemon.identity'), 'utf8')) as { appVersion?: unknown; startedAtMs?: unknown }
            const version = typeof identity.appVersion === 'string' && /^[\w.+-]{1,40}$/.test(identity.appVersion) ? identity.appVersion : null
            return { version, startedAtMs: Number(identity.startedAtMs), stays: this.handoffNotAsked() }
        } catch {
            return null
        }
    }

    /**
     * Whether a pty may still run after a request went unanswered. Another Mac's daemon is never read as gone for being
     * slow: this client has no daemon.pid to look at for it, and only an answer (the pty's exit, an unknown id, another
     * incarnation, a refusing bridge) ends a session there.
     */
    private hostMayStillRun(): boolean {
        return Boolean(this.options.transport) || this.daemonAlive()
    }

    /** The daemon's ptys, or null when no daemon answers (none was ever started, or it is gone). */
    /** Why the last `list` got no answer, or null when it did. */
    lastListError: string | null = null

    async list(): Promise<PtyDaemonTerminalInfo[] | null> {
        try {
            await this.connectOrReclaim()
            this.lastListError = null
        } catch (e) {
            this.lastListError = String((e as Error)?.message ?? e)
            return null
        }
        const reply = await this.request({ t: 'list', rid: 0 })
        return reply.ok ? reply.terminals ?? [] : null
    }

    /**
     * Subscribe to a pty the daemon already runs (one the previous app left behind). Output is held until
     * `confirmAttached` — the caller lays the snapshot into main's mirror first. Null when the daemon has no such pty.
     */
    /**
     * Null when the daemon has no such pty (or there is no daemon). Throws PtyDaemonSilentError when a daemon process
     * is there but did not answer.
     */
    async attach(id: string): Promise<{ pty: DaemonPty; attach: PtyDaemonAttach } | null> {
        try {
            await this.ensure()
        } catch (e) {
            if (this.daemonAlive()) throw new PtyDaemonSilentError(`pty daemon did not answer: ${String(e)}`)
            throw e
        }
        const p = new DaemonPty(this, id, 0)
        // Its incarnation is learned from the reply; until then it takes nothing that names one. Nothing does arrive:
        // the daemon queues everything for an attach (output, saved, the exit) until this client sends `attached`.
        this.ptys.set(id, p)
        const reply = await this.request({ t: 'attach', rid: 0, id })
        if (!reply.ok || !reply.attach) {
            if (this.ptys.get(id) === p) this.ptys.delete(id)
            if (!reply.ok && (reply.error === 'timeout' || reply.error === 'disconnected') && this.hostMayStillRun()) {
                throw new PtyDaemonSilentError(`pty daemon did not answer attach ${id}: ${reply.error}`)
            }
            return null
        }
        ;(p as { pid: number }).pid = reply.attach.pid
        p.gen = reply.attach.gen
        this.unconfirmed.add(p)
        return { pty: p, attach: this.attachFromDaemon(reply.attach) }
    }

    /** A daemon from before `mouse-encoding` leaves the mouse encoding out of its snapshot. */
    private attachFromDaemon(attach: PtyDaemonAttach): PtyDaemonAttach {
        if (this.features.includes('mouse-encoding')) return attach
        return { ...attach, snapshot: withGuessedMouseEncoding(attach.snapshot) }
    }

    /**
     * End a pty this client never attached to (a session deleted before any view took it over). Only on a daemon that
     * already answers: none is started for it. Settles when it was sent, or could not be.
     */
    killDetached(id: string, gen: string): Promise<void> {
        // Fenced: one another app started under the id since the list was read is not this one.
        return this.connectExisting().then(() => void this.send({ t: 'kill', id, gen }), () => undefined)
    }

    /**
     * "Terminate All & Quit": end every pty and the daemon. Resolves once the daemon answered (every pty ended) — or
     * after SHUTDOWN_WAIT_MS, so quitting never hangs on a daemon that does not answer. Await it before the app goes:
     * a message still in this process's write buffer goes with it.
     */
    shutdown(options: { keepForeign?: boolean } = {}): Promise<void> {
        if (this.kept) {
            // On its way into new code: it hears this on the other side, or its terminals would outlive «Terminate All».
            const there = this.backFromHandoff(Date.now() + SHUTDOWN_WAIT_MS).then((back) => (back ? this.shutdown(options) : undefined))
            return Promise.race([there, new Promise<void>((resolve) => setTimeout(resolve, SHUTDOWN_WAIT_MS))])
        }
        if (!this.socket || this.socket.destroyed) return Promise.resolve()
        const keepForeign = options.keepForeign === true && this.features.includes('foreign')
        return Promise.race([
            this.request({ t: 'shutdown', rid: 0, ...(keepForeign ? { keepForeign: true } : {}) }).then(() => undefined),
            new Promise<void>((resolve) => setTimeout(resolve, SHUTDOWN_WAIT_MS))
        ])
    }

    /** The new code may take longer to say hello than one attempt waits. */
    private async backFromHandoff(until: number): Promise<boolean> {
        while (Date.now() < until) {
            try {
                await this.connectExisting()
                return true
            } catch (e) {
                if (daemonGone(e)) return false
                await new Promise((resolve) => setTimeout(resolve, HANDOFF_RETRY_MS))
            }
        }
        return false
    }

    /** The app is going away; the daemon and its ptys stay. */
    disconnect(): void {
        this.closed = true
        this.socket?.end()
        this.socket = null
        this.daemon = null
    }

    /** @internal */
    /** False when there is no connection to write it to (it is dropped). */
    send(message: ClientMessage, left?: (error?: Error | null) => void): boolean {
        if (this.kept && KEPT_WHILE_HANDING_OVER.has(message.t)) {
            this.kept.push({ at: Date.now(), message, left })
            return true
        }
        if (!this.socket || this.socket.destroyed) return false
        this.socket.write(JSON.stringify(message) + '\n', left)
        return true
    }

    /** Some of what was sent is in this process's memory only: the daemon reads too slowly, not at all, or changes its code. */
    get holdsUnsent(): boolean {
        return this.kept !== null || Boolean(this.socket?.writableLength)
    }

    /** Terminals whose input waits here until the daemon has changed its code. */
    get inputKeptFor(): string[] {
        return [...new Set((this.kept ?? []).flatMap(({ message }) => (message.t === 'input' ? [message.id] : [])))]
    }

    private get abandonedFile(): string {
        return path.join(this.paths.dir, 'abandoned')
    }

    /**
     * Sessions whose person started a new shell in the app while the host did not answer (QA-09): the host's shell for
     * each is given up — ended once the host answers, in this run or the next. Kept on disk (0600) so an app gone before
     * that does not take the old shell back on its next start.
     */
    abandonedIds(): Set<string> {
        return new Set(readTrimmed(this.abandonedFile).split('\n').filter(Boolean))
    }

    markAbandoned(id: string): void {
        this.writeAbandoned(new Set([...this.abandonedIds(), id]))
    }

    clearAbandoned(id: string): void {
        const ids = this.abandonedIds()
        if (ids.delete(id)) this.writeAbandoned(ids)
    }

    private writeAbandoned(ids: Set<string>): void {
        try {
            if (ids.size === 0) {
                fs.rmSync(this.abandonedFile, { force: true })
                return
            }
            fs.mkdirSync(this.paths.dir, { recursive: true, mode: 0o700 })
            const temp = `${this.abandonedFile}.${process.pid}.tmp`
            fs.writeFileSync(temp, [...ids].join('\n') + '\n', { mode: 0o600 })
            fs.renameSync(temp, this.abandonedFile)
        } catch (e) {
            console.warn('[pty-daemon] could not keep the given-up sessions:', e)
        }
    }

    /** Kills sent while there was no connection, by id: the incarnation each names. */
    private unsentKills = new Map<string, string>()
    private deliveringKills: Promise<void> | null = null

    /**
     * @internal A kill that found no connection: delivered on the next connection — and one is made for it, as nothing
     * else may reconnect (no other pty to recover). A daemon that is gone took the pty with it.
     */
    killWhenBack(id: string, gen: string): void {
        this.unsentKills.set(id, gen)
        if (this.deliveringKills) return
        this.deliveringKills = (async () => {
            for (let attempt = 0; attempt < RECOVER_ATTEMPTS && this.unsentKills.size > 0; attempt++) {
                if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, RECOVER_RETRY_MS * attempt))
                try {
                    await this.connectExisting()
                } catch (e) {
                    if (daemonGone(e) || e instanceof PtyDaemonEndpointError) break
                }
            }
        })().finally(() => {
            this.deliveringKills = null
        })
    }

    private sendUnsentKills(): void {
        for (const [id, gen] of this.unsentKills) {
            if (!this.send({ t: 'kill', id, gen })) return
            this.unsentKills.delete(id)
        }
    }

    /** @internal */
    isAttached(p: DaemonPty): boolean {
        return this.connected && this.ptys.get(p.id) === p && !p.reattaching
    }

    /** @internal */
    forget(id: string, p: DaemonPty): void {
        this.unconfirmed.delete(p)
        if (this.ptys.get(id) === p) this.ptys.delete(id)
    }

    /** Stop getting a pty's output and leave it running (feature `foreign` — another Mac's session, decision 0024). */
    detach(p: DaemonPty): void {
        p.detached = true
        this.forget(p.id, p)
        if (this.features.includes('foreign')) this.send({ t: 'detach', id: p.id, ...(p.gen ? { gen: p.gen } : {}) })
    }

    private request(message: ClientMessage & { rid: number }, timeoutMs = REQUEST_TIMEOUT_MS): Promise<Extract<DaemonMessage, { t: 'reply' }>> {
        const rid = this.nextRid++
        return new Promise((resolve) => {
            const timer = setTimeout(() => {
                this.pending.delete(rid)
                resolve({ t: 'reply', rid, ok: false, error: 'timeout' })
            }, timeoutMs)
            this.pending.set(rid, { resolve, timer })
            this.send({ ...message, rid } as ClientMessage)
        })
    }

    /** Taken over and not yet drawn: the daemon still holds their output for this client. */
    private unconfirmed = new Set<DaemonPty>()

    /** @internal */
    attachConfirmed(p: DaemonPty): void {
        this.unconfirmed.delete(p)
    }

    /** From the moment the daemon is told to change its code until this connection drops, or it says it did not. */
    private leaving: Promise<void> | null = null
    /** What this client would have sent meanwhile, in order: the same ptys take it on the other side. */
    private kept: Array<{ at: number; message: ClientMessage; left?: (error?: Error | null) => void }> | null = null
    /** The daemon `kept` is for. */
    private keptFor: string | null = null
    /** Daemons this client has connected to, by generation. */
    private met = new Set<string>()
    /** The last handoff that did not happen, and why. */
    handoffProblem: string | null = null

    /** @internal */
    get keepsInput(): boolean {
        return this.kept !== null
    }

    private releaseKept(to: 'it' | 'another' | 'nobody'): void {
        const kept = this.kept
        this.kept = null
        if (!kept) return
        const giveUp = ({ message, left }: (typeof kept)[number]): void => {
            // Another daemon does not hold that pty.
            if (message.t === 'kill' && message.gen && to !== 'another') this.killWhenBack(message.id, message.gen)
            left?.(new Error('not sent: the daemon was changing its code'))
        }
        if (to !== 'it') {
            kept.forEach(giveUp)
            return
        }
        const now = Date.now()
        const typedLast = new Map<string, number>()
        for (const { at, message } of kept) if (message.t === 'input') typedLast.set(message.id, at)
        for (const one of kept) {
            const { message, left } = one
            const inTime = message.t !== 'input' || now - typedLast.get(message.id)! <= HANDOFF_INPUT_KEPT_MS
            if (!inTime || !this.send(message, left)) giveUp(one)
        }
        const tooLate = [...typedLast].filter(([, at]) => now - at > HANDOFF_INPUT_KEPT_MS).map(([id]) => id)
        if (tooLate.length === 0) return
        console.warn(`[pty-daemon] input for ${tooLate.length} terminals was not sent: the terminal host was away for more than ${HANDOFF_INPUT_KEPT_MS}ms`)
        this.onInputTooLate?.(tooLate)
    }

    /**
     * An update leaves the daemon on the code it started with. Ask it to change to this app's build in place; whatever
     * goes wrong, it stays as it is and so do its terminals. Once per run — the next start asks again.
     */
    private offerHandoff(): void {
        // Only as it first meets a daemon: two apps of different versions would hand it back and forth.
        const generation = this.daemon!.generation
        if (this.met.has(generation)) return
        this.met.add(generation)
        const version = this.launch.appVersion
        if (this.options.transport || !version || !this.daemonVersion || this.daemonVersion === version) return
        if (this.handoffNotAsked()) return
        void this.handOver(version).then((problem) => {
            this.handoffProblem = problem
            if (problem) console.warn(`[pty-daemon] the terminal host stays on ${this.daemonVersion ?? 'its version'}: ${problem}`)
        })
    }

    /** What a daemon can do is known once this client has met it: until then it is not called too old. */
    private handoffNotAsked(): PtyDaemonRunning['stays'] {
        if (this.met.size > 0 && !this.features.includes(PTY_DAEMON_HANDOFF_FEATURE)) return 'too_old'
        if (!this.launch.handsOver) return 'not_asked'
        return this.launch.handoffAllowed?.() === false ? 'off' : null
    }

    private async handOver(version: string): Promise<string | null> {
        const connection = this.socket
        const check = await this.request(
            { t: 'handoff-check', rid: 0, execPath: this.launch.execPath, entry: this.launch.entry, appVersion: version },
            HANDOFF_CHECK_TIMEOUT_MS
        )
        if (!check.ok) return check.error
        if (!(await this.quiet(connection))) return 'the connection was never at rest'
        if (this.handoffNotAsked()) return 'it was switched off in Settings meanwhile'
        this.kept = []
        const answer = this.request({ t: 'handoff', rid: 0 })
        this.leaving = answer.then(() => {
            this.leaving = null
        })
        const reply = await answer
        if (!reply.ok && reply.error === 'disconnected') return null
        if (this.socket === connection) this.releaseKept('it')
        return reply.ok ? 'an answer that means nothing' : reply.error
    }

    private async quiet(connection: Duplex | null): Promise<boolean> {
        const until = Date.now() + HANDOFF_QUIET_WAIT_MS
        let since = Date.now()
        while (Date.now() < until) {
            if (this.closed || this.socket !== connection || !connection) return false
            const reattaching = [...this.ptys.values()].some((p) => p.reattaching)
            if (this.pending.size > 0 || this.unconfirmed.size > 0 || reattaching) since = Date.now()
            else if (Date.now() - since >= HANDOFF_QUIET_MS) return true
            await new Promise((resolve) => setTimeout(resolve, 50))
        }
        return false
    }

    private legacyChecked = false

    /** The protocols before this one whose daemon may still run beside the new one (QA-01). */
    private legacySockets(): Array<{ protocol: number; socket: string; tokenFile: string }> {
        const folder = path.dirname(this.paths.socket)
        return Array.from({ length: PTY_DAEMON_PROTOCOL - 1 }, (_, i) => i + 1).map((protocol) => ({
            protocol,
            socket: path.join(folder, socketFileName(protocol)),
            tokenFile: path.join(this.paths.dir, `token.v${protocol}`)
        }))
    }

    /**
     * Before the first daemon of this protocol starts — while `token` still holds what the earlier release wrote — ask
     * every earlier daemon still listening: none running → it is told to end; some → left running, its token kept
     * beside ours (0600) so it can be counted and ended later (Settings — and the next launches ask again).
     */
    private async retireLegacy(): Promise<void> {
        if (this.legacyChecked) return
        this.legacyChecked = true
        for (const legacy of this.legacySockets()) {
            if (!fs.existsSync(legacy.socket)) {
                fs.rmSync(legacy.tokenFile, { force: true })
                continue
            }
            const asked = await this.askLegacy(legacy, 'shutdown-if-idle')
            if (!asked) continue
            const { token, live } = asked
            if (live === 0) {
                fs.rmSync(legacy.tokenFile, { force: true })
                continue
            }
            const temp = `${legacy.tokenFile}.${process.pid}.tmp`
            fs.writeFileSync(temp, token + '\n', { mode: 0o600 })
            fs.renameSync(temp, legacy.tokenFile)
            console.warn(`[pty-daemon] a protocol ${legacy.protocol} terminal host still runs ${live} terminal(s) this version cannot show`)
        }
    }

    /**
     * Ask an earlier daemon with each token it may accept: the one kept for it, then the shared `token` file — the
     * protocol-2 daemon reads that file again on every hello (QA-01 round 9), so once ours rewrote it, that is what it
     * accepts. Null when it accepts none or does not answer.
     */
    private async askLegacy(
        legacy: { protocol: number; socket: string; tokenFile: string },
        then: 'list' | 'shutdown-if-idle' | 'shutdown'
    ): Promise<{ token: string; live: number } | null> {
        // Both stay in our 0700 daemon folder (checkSocketFolder): the earlier daemon learns nothing it could not read.
        for (const token of [...new Set([readTrimmed(legacy.tokenFile), readTrimmed(this.paths.token)])].filter(Boolean)) {
            const live = await askLegacyDaemon(legacy.socket, legacy.protocol, token, then)
            if (live !== null) return { token, live }
        }
        return null
    }

    /** Terminals an earlier protocol's daemon still runs (QA-01) — they cannot be shown here. */
    async legacyTerminalCount(): Promise<number> {
        let total = 0
        for (const legacy of this.legacySockets()) {
            if (!fs.existsSync(legacy.socket)) continue
            total += (await this.askLegacy(legacy, 'list'))?.live ?? 0
        }
        return total
    }

    /** End the earlier protocols' daemons and what runs in them (Settings — the person asked). */
    async endLegacy(): Promise<void> {
        for (const legacy of this.legacySockets()) {
            if (!fs.existsSync(legacy.socket)) continue
            if ((await this.askLegacy(legacy, 'shutdown')) !== null) fs.rmSync(legacy.tokenFile, { force: true })
        }
    }

    /** When this client ended a running daemon that could not listen again (QA-02 race); null when it never did. */
    replacedHostAt: number | null = null
    private reclaiming: Promise<boolean> | null = null

    /**
     * Connect — and when there is no socket but our daemon of this protocol runs (daemon.pid + daemon.identity), get it
     * back instead of reading «no daemon» and starting a second one beside it, whose shells no app would reach again
     * (QA-02 race: the app launched within the old daemon's one-second look at its name).
     */
    private async connectOrReclaim(): Promise<void> {
        try {
            await this.connectExisting()
        } catch (e) {
            if (!daemonGone(e) || !this.daemonAlive()) throw e
            if (!this.reclaiming) {
                this.reclaiming = this.reclaim().finally(() => {
                    this.reclaiming = null
                })
            }
            if (!(await this.reclaiming)) throw e
            await this.connectExisting()
        }
    }

    /**
     * Ask the running daemon to listen again now and wait RECLAIM_WAIT_MS for its socket. Not back: end it — its
     * terminals with it — so the daemon that starts next is the only one (Orca ends a stale daemon it identified by its
     * pid file: launch/daemon-stale-kill.ts:91-145, daemon-replacement-preflight.ts:229-231). True when it is back.
     */
    private async reclaim(): Promise<boolean> {
        let pid: number
        let relisten: unknown
        try {
            pid = Number(fs.readFileSync(path.join(this.paths.dir, 'daemon.pid'), 'utf8').split('\n')[0])
            relisten = JSON.parse(fs.readFileSync(path.join(this.paths.dir, 'daemon.identity'), 'utf8'))?.relisten
        } catch {
            return false
        }
        // A daemon from before it understood the signal would take it as «terminate»: it is only waited for.
        if (relisten === 'SIGUSR1') {
            try {
                process.kill(pid, 'SIGUSR1')
            } catch { /* gone meanwhile */ }
        }
        for (let remaining = RECLAIM_WAIT_MS; remaining > 0; remaining -= CONNECT_RETRY_MS) {
            if (fs.existsSync(this.paths.socket)) return true
            if (!pidAlive(pid)) return false
            await new Promise((resolve) => setTimeout(resolve, CONNECT_RETRY_MS))
        }
        // Its terminals' process groups, read now: SIGKILL ends the daemon without ending them, and a shell that
        // ignores the hangup would stay outside every app.
        const groups = childProcessGroups(pid)
        if (fs.existsSync(this.paths.socket)) return true
        console.warn(`[pty-daemon] daemon ${pid} runs but did not listen again within ${RECLAIM_WAIT_MS}ms; ending it and its terminals`)
        try {
            process.kill(pid, 'SIGTERM')
        } catch { /* gone */ }
        await waitForExit(pid, RECLAIM_END_WAIT_MS)
        // As Orca (daemon-stale-kill.ts:112-139): identity again before SIGKILL, so a reused pid is never hit.
        if (pidAlive(pid) && this.daemonAlive()) {
            try {
                process.kill(pid, 'SIGKILL')
            } catch { /* gone */ }
            await waitForExit(pid, RECLAIM_END_WAIT_MS)
        }
        for (const group of groups) {
            try {
                process.kill(-group, 'SIGKILL')
            } catch { /* already ended with the daemon */ }
        }
        // A daemon that outlives SIGKILL keeps its name: no second one beside it (Orca: unconfirmed exit preserves ownership).
        if (pidAlive(pid)) throw new PtyDaemonHostStuckError(pid)
        this.replacedHostAt = Date.now()
        return false
    }

    private async connectOrLaunch(): Promise<void> {
        if (this.options.transport) return this.connectExisting()
        try {
            await this.connectOrReclaim()
            void this.retireLegacy().catch(() => undefined)
            return
        } catch (e) {
            // Not a folder to trust: no daemon is started there either (the caller keeps ptys in the app).
            if (e instanceof PtyDaemonEndpointError || e instanceof PtyDaemonHostStuckError) throw e
            // A daemon answered: its token is on the way (just published, or written again after a deletion).
            if (!(e instanceof PtyDaemonTokenRefusedError)) {
                await this.retireLegacy().catch(() => undefined)
                this.startDaemon()
            }
        }
        const deadline = Date.now() + LAUNCH_TIMEOUT_MS
        let lastError: unknown = null
        while (Date.now() < deadline) {
            try {
                await this.connectExisting()
                return
            } catch (e) {
                if (e instanceof PtyDaemonEndpointError) throw e
                lastError = e
                await new Promise((resolve) => setTimeout(resolve, CONNECT_RETRY_MS))
            }
        }
        throw new Error(`pty daemon did not answer within ${LAUNCH_TIMEOUT_MS}ms: ${String(lastError)}`)
    }

    private greeting: Promise<void> | null = null

    /** One connection attempt at a time: terminals attach all at once at startup. */
    private connectExisting(): Promise<void> {
        if (this.leaving) return this.leaving.then(() => this.connectExisting())
        if (this.socket && !this.socket.destroyed && this.daemon) return Promise.resolve()
        if (!this.greeting) {
            this.greeting = this.greet().finally(() => {
                this.greeting = null
            })
        }
        return this.greeting
    }

    private greet(): Promise<void> {
        return new Promise((resolve, reject) => {
            const transport = this.options.transport
            // The folder first (second review #3): the hello carries the token.
            if (!transport) {
                try {
                    checkSocketFolder(this.paths.socket)
                } catch (e) {
                    reject(e)
                    return
                }
            }
            // No token yet still probes the endpoint (Orca daemon-client-token.ts): no socket means no daemon.
            const token = transport ? '' : this.readToken()
            let socket: Duplex
            try {
                socket = transport ? transport.open() : net.connect(this.paths.socket)
            } catch (e) {
                reject(e)
                return
            }
            socket.setEncoding('utf8')
            let buffer = ''
            let greeted = false
            // An endpoint that accepts and never answers (or closes first) must not hang the app's start (R1).
            const timer = setTimeout(() => {
                if (greeted) return
                socket.destroy()
                reject(new Error(`pty daemon did not say hello within ${HELLO_TIMEOUT_MS}ms`))
            }, HELLO_TIMEOUT_MS)
            socket.once('error', (e) => {
                clearTimeout(timer)
                if (!greeted) reject(e)
            })
            socket.on('data', (chunk: string) => {
                buffer += chunk
                if (buffer.length > PTY_DAEMON_MAX_LINE_BYTES) {
                    // A broken peer; the bytes limit is checked on the daemon side, this bound only keeps memory finite.
                    socket.destroy()
                    return
                }
                buffer = takeLines(buffer, (line) => {
                    let m: DaemonMessage
                    try {
                        m = JSON.parse(line)
                    } catch {
                        return
                    }
                    if (!m || typeof m !== 'object') return
                    if (!greeted) {
                        clearTimeout(timer)
                        if (m.t !== 'hello' || !m.ok) {
                            socket.destroy()
                            const why = `pty daemon refused: ${m.t === 'hello' ? m.error ?? 'refused' : 'no hello'}`
                            reject(m.t === 'hello' && m.error === 'token' ? new PtyDaemonTokenRefusedError(why) : new Error(why))
                            return
                        }
                        greeted = true
                        this.socket = socket
                        this.daemon = { pid: m.pid, generation: m.generation }
                        this.noteBuild(m)
                        this.closed = false
                        this.releaseKept(m.generation === this.keptFor ? 'it' : 'another')
                        this.onConnection?.(true)
                        this.sendUnsentKills()
                        resolve()
                        this.offerHandoff()
                        return
                    }
                    this.dispatch(m)
                })
            })
            socket.on('close', () => {
                clearTimeout(timer)
                if (!greeted) {
                    reject(new Error('pty daemon closed the connection before hello'))
                    return
                }
                if (this.socket !== socket) return
                const generation = this.daemon?.generation ?? null
                if (this.kept) this.keptFor = generation
                const handedOver = this.kept !== null
                this.socket = null
                this.daemon = null
                this.onConnection?.(false)
                for (const { resolve: answer, timer } of this.pending.values()) {
                    clearTimeout(timer)
                    answer({ t: 'reply', rid: 0, ok: false, error: 'disconnected' })
                }
                this.pending.clear()
                const lost = [...this.ptys.values()]
                for (const p of lost) p.dropped = handedOver || p.dropped === 'updating' ? 'updating' : 'reconnecting'
                this.ptys.clear()
                this.unconfirmed.clear()
                void this.recover(lost, generation, handedOver).finally(() => this.releaseKept('nobody'))
            })
            socket.write(JSON.stringify({ t: 'hello', token, protocol: PTY_DAEMON_PROTOCOL } satisfies ClientMessage) + '\n')
        })
    }

    /**
     * The connection dropped. If the same daemon still answers (same generation), its ptys run on: attach to each again
     * and let its owner lay the new snapshot down. Only a daemon that is gone (nothing listens, or another daemon took
     * the socket) ends them as host loss. Orca tells death from a dropped connection (endpoint/identity/daemon-endpoint-
     * errors.ts) and reattaches (providers/lifecycle/daemon-pty-daemon-recovery.ts) — 04039cd, MIT, Copyright (c) 2026
     * Lovecast Inc., behaviour only. Starting a new daemon in its place is not done here.
     */
    private async recover(lost: DaemonPty[], generation: string | null, handedOver = false): Promise<void> {
        let back = false
        // Another Mac's daemon is behind a network that comes and goes (a closed lid, a train): its ptys run on there, so
        // the pipe is tried again until the daemon itself answers as a different one, refuses, or this client is closed.
        const remote = Boolean(this.options.transport)
        const attempts = handedOver ? HANDOFF_RECOVER_ATTEMPTS : RECOVER_ATTEMPTS
        if (generation !== null && (lost.length > 0 || handedOver)) {
            for (let attempt = 0; (remote || attempt < attempts) && !back && !this.closed; attempt++) {
                if (attempt > 0) {
                    const wait = handedOver ? HANDOFF_RETRY_MS : remote ? Math.min(TRANSPORT_RETRY_MAX_MS, 1_000 * 2 ** Math.min(attempt - 1, 5)) : RECOVER_RETRY_MS * attempt
                    await new Promise((resolve) => setTimeout(resolve, wait))
                }
                if (this.closed) return
                try {
                    await this.connectExisting()
                } catch (e) {
                    const code = (e as NodeJS.ErrnoException)?.code
                    if (code === 'ENOENT' || code === 'ECONNREFUSED' || e instanceof PtyDaemonEndpointError) break
                    // The bridge reached the host and found no daemon there, or one that refuses: the ptys are gone.
                    if (remote && /refused: (no-daemon|token|protocol|daemon-too-old)/.test(String((e as Error)?.message))) break
                    continue
                }
                if (this.daemon?.generation !== generation) break
                back = true
            }
        }
        if (!back) {
            for (const p of lost) p.emitExit({ exitCode: -1, hostLost: true })
            this.onLost?.()
            return
        }
        for (const p of lost) {
            if (p.killed || p.detached) continue
            if (this.ptys.has(p.id)) {
                // Something else took the id meanwhile (this app started it again): the old one is over.
                p.emitExit({ exitCode: -1 })
                continue
            }
            this.ptys.set(p.id, p)
            void this.reattach(p)
        }
    }

    /**
     * Attach again to a pty this client holds, on the current connection: the daemon answers a new snapshot and queues
     * what follows until `attached`. After a keep-tail gap (Orca: «Gaps reset downstream», keep-tail-drop.ts) and after a
     * dropped connection. Another incarnation under the id, or none, means this pty ended. A connection that dropped and
     * came back meanwhile has no subscription yet: the attach is asked again on it before the pty counts as attached.
     */
    async reattach(p: DaemonPty): Promise<void> {
        if (p.reattaching) return
        p.reattaching = true
        p.sizeWhileReattaching = null
        try {
            for (;;) {
                const connection = this.socket
                p.sendUnsentClear()
                const reply = await this.request({ t: 'attach', rid: 0, id: p.id })
                if (this.ptys.get(p.id) !== p) {
                    // Let go of while this attach was on its way: the daemon subscribed this client again — undo it.
                    if (p.detached && reply.ok && reply.attach && this.features.includes('foreign')) {
                        this.send({ t: 'detach', id: p.id, gen: reply.attach.gen })
                    }
                    return
                }
                // Slow is not ended (Orca: only an endpoint that is gone is death): ask our daemon again while it runs.
                if (this.closed) return
                if (this.socket !== connection) continue
                if (!reply.ok && reply.error === 'timeout' && this.hostMayStillRun()) continue
                if (!reply.ok || !reply.attach || reply.attach.gen !== p.gen) {
                    this.forget(p.id, p)
                    p.emitExit({ exitCode: -1 })
                    return
                }
                p.resizedSinceAttach = false
                // After a gap too, though only now: what floods a terminal until it is dropped must still take a ⌃C.
                p.dropped ??= 'reconnecting'
                try {
                    if (p.onReattached) await p.onReattached(this.attachFromDaemon(reply.attach))
                    else p.confirmAttached()
                } finally {
                    // Dropped again meanwhile: the next attach brings the screen.
                    if (this.socket === connection) p.dropped = null
                }
                if (this.closed || this.ptys.get(p.id) !== p) return
                if (this.socket !== connection) continue
                // A size the daemon never confirmed: dropped with the connection, or written into one that was dying.
                const wanted = p.wantedSize
                p.unsentSize = null
                if (wanted && !p.resizedSinceAttach && (wanted.cols !== reply.attach.cols || wanted.rows !== reply.attach.rows)) {
                    p.resize(wanted.cols, wanted.rows)
                }
                return
            }
        } finally {
            p.reattaching = false
        }
    }

    /**
     * The pty a message is about: the one under its id, and only if it is the incarnation the message names (Orca
     * drops an exit whose incarnation is not the pane's). A message without `gen` — the daemon has nothing under that
     * id at all — is about whatever this client holds there.
     */
    private ptyFor(m: { id: string; gen?: string }): DaemonPty | undefined {
        const p = this.ptys.get(m.id)
        if (!p) return undefined
        return m.gen === undefined || p.gen === m.gen ? p : undefined
    }

    private noteBuild(m: Extract<DaemonMessage, { t: 'hello' }>): void {
        this.features = Array.isArray(m.features) ? m.features.filter((f): f is string => typeof f === 'string') : []
        this.daemonVersion = typeof m.appVersion === 'string' ? m.appVersion : null
    }

    private dispatch(m: DaemonMessage): void {
        switch (m.t) {
            // Again on a connection that went on: the daemon changed its code under it.
            case 'hello':
                if (m.ok && m.generation === this.daemon?.generation) this.noteBuild(m)
                return
            case 'reply': {
                const waiting = this.pending.get(m.rid)
                if (!waiting) return
                clearTimeout(waiting.timer)
                this.pending.delete(m.rid)
                waiting.resolve(m)
                return
            }
            case 'output':
                this.ptyFor(m)?.emitData(m.data)
                return
            case 'exit':
                this.ptyFor(m)?.emitExit({ exitCode: m.exitCode, ...(m.signal ? { signal: m.signal } : {}) })
                return
            case 'saved':
                this.ptyFor(m)?.onScreenSaved?.(m.rows)
                return
            case 'size':
                this.ptyFor(m)?.appliedSize(m.cols, m.rows)
                return
            case 'gap': {
                const p = this.ptyFor(m)
                if (!p) return
                p.onGap?.(m.dropped)
                void this.reattach(p)
                return
            }
        }
    }

    /** The daemon writes it; '' when it is not there (yet). */
    private readToken(): string {
        try {
            return fs.readFileSync(this.paths.token, 'utf8').trim()
        } catch {
            return ''
        }
    }

    private readonly respawns = new DaemonRespawnThrottle()

    private startDaemon(): void {
        const admission = this.respawns.admit()
        if (!admission.allowed) throw new DaemonCrashLoopError(admission)
        fs.mkdirSync(this.paths.dir, { recursive: true, mode: 0o700 })
        fs.chmodSync(this.paths.dir, 0o700)
        fs.mkdirSync(path.dirname(this.paths.socket), { recursive: true, mode: 0o700 })
        // mkdir leaves a folder that was there already as it was: look again before a daemon listens in it (G9).
        checkSocketFolder(this.paths.socket)
        const out = fs.openSync(this.paths.log, 'a', 0o600)
        try {
            const child = spawn(this.launch.execPath, [this.launch.entry], {
                // Its own session: the app quitting (or being killed) does not hang up the daemon or its shells.
                detached: true,
                stdio: ['ignore', out, out],
                cwd: this.paths.dir,
                env: {
                    ...process.env,
                    ELECTRON_RUN_AS_NODE: '1',
                    CLIMANAGER_PTY_DAEMON_DIR: this.paths.dir,
                    CLIMANAGER_PTY_DAEMON_SOCKET: this.paths.socket,
                    CLIMANAGER_PTY_DAEMON_APP_VERSION: this.launch.appVersion ?? ''
                }
            })
            child.unref()
        } finally {
            fs.closeSync(out)
        }
    }
}
