/**
 * The terminal daemon (decision 0023) — a separate process that owns the outer end of every pty the app opens while
 * Settings › Terminal «Keep sessions across restarts» is on, so quitting or updating the app does not hang up the
 * shells. Started by PtyDaemonClient as the app's own executable with ELECTRON_RUN_AS_NODE=1, detached into its own
 * session; plain Node here, no Electron APIs.
 *
 * It keeps, per pty, what the app needs to attach again later:
 * - a headless xterm with the same options as the app's mirror (TerminalMirror), for the history snapshot;
 * - the screen-wipe guard (rendering invariant 8). The guard must sit in front of every reader of the pty's output,
 *   and output that arrives while no app is attached is read only here — so the daemon runs it, and the app does not
 *   run a second one on these ptys.
 *
 * Attach keeps the order of rendering invariant 6: output is held for the attaching client, the mirror is serialized
 * inside a write callback (so it holds exactly the output before the hold), and the held output goes out when the
 * client says it drew the snapshot.
 */
import net from 'net'
import fs from 'fs'
import path from 'path'
import { randomBytes } from 'crypto'
// Bundled by file path, as TerminalMirror does: the packaged app ships only an allowlist of node_modules.
import { Terminal } from '@xterm/headless/lib-headless/xterm-headless.js'
import { SerializeAddon } from '@xterm/addon-serialize/lib/addon-serialize.js'
import { SCREEN_WIPE_HOLD_MS, ScreenWipeGuard } from '../screenWipeGuard'
import { resizeKeepingBottom } from '../../shared/terminalResize'
import {
    ClientMessage,
    DaemonMessage,
    PTY_DAEMON_MAX_LINE_BYTES,
    PTY_DAEMON_PROTOCOL,
    PTY_DAEMON_SCROLLBACK,
    PtyDaemonTerminalInfo,
    isPtySize,
    privateSocketName,
    takeLines
} from './protocol'
// eslint-disable-next-line @typescript-eslint/no-var-requires
const pty = require('node-pty')

/**
 * A clock the tests shorten. Read only in test mode (the app's CLIMANGER_TEST_USERDATA, which the daemon inherits): a
 * value left in a user's environment would otherwise cut their sessions off or end the daemon early.
 */
function testClock(name: string): number {
    return process.env.CLIMANGER_TEST_USERDATA ? Number(process.env[name]) || 0 : 0
}

/** With no pty and no app connected for this long, nothing can use this daemon: it exits. */
const IDLE_EXIT_MS = testClock('CLIMANAGER_PTY_DAEMON_IDLE_MS') || 10_000
const IDLE_CHECK_MS = Math.min(1_000, testClock('CLIMANAGER_PTY_DAEMON_STALL_MS') || 1_000)
/**
 * Backpressure (cross review R6, Orca daemon-stream-backpressure): output waiting for one client above this pauses
 * the ptys sending to it until it drains — a pty is never read faster than its slowest reader takes it, so the daemon
 * does not hold the difference. Output held for an attach that is not confirmed yet counts the same.
 */
const CLIENT_HIGH_WATER_BYTES = 4 * 1024 * 1024
/** A client that has kept a pty paused (or an attach unconfirmed) this long is let go, so the others move again. */
const CLIENT_STALL_MS = testClock('CLIMANAGER_PTY_DAEMON_STALL_MS') || 60_000
/** Output the mirror has not parsed yet: past HIGH the pty pauses, below LOW it reads again. */
const MIRROR_HIGH_WATER_BYTES = 8 * 1024 * 1024
const MIRROR_LOW_WATER_BYTES = 1024 * 1024

const dir = process.env.CLIMANAGER_PTY_DAEMON_DIR ?? ''
const socketPath = process.env.CLIMANAGER_PTY_DAEMON_SOCKET ?? ''
const generation = randomBytes(8).toString('hex')

function log(message: string): void {
    // stdout goes to daemon.log (PtyDaemonClient opens it); a closed log must not take the daemon down.
    try {
        process.stdout.write(`[${new Date().toISOString()}] ${message}\n`)
    } catch { /* nothing to report to */ }
}

interface Hosted {
    id: string
    /** This spawn's incarnation (protocol 2): on every message about it, so it is never mistaken for a later one. */
    gen: string
    pty: any
    mirror: Terminal
    serializer: SerializeAddon
    guard: ScreenWipeGuard
    guardTimer: NodeJS.Timeout | null
    cols: number
    rows: number
    exited: { exitCode: number; signal?: number } | null
    /** Attached clients: null = live, an array = output held until the client confirms its snapshot. */
    clients: Map<net.Socket, string[] | null>
    /** The window title the program set (OSC 0/2) — not part of the serialized history, so carried beside it. */
    title: string | null
    /** Output written to the mirror and not parsed yet. */
    mirrorPending: number
    /** Why reading the pty is paused: clients behind on output, and/or the mirror. */
    pausedFor: Set<net.Socket | 'mirror'>
}

/** Per client: bytes held for unconfirmed attaches, and since when it has kept something waiting. */
interface ClientState {
    held: number
    stalledSince: number | null
}

const hosted = new Map<string, Hosted>()
const clients = new Map<net.Socket, ClientState>()
let idleSince = Date.now()

function send(client: net.Socket, message: DaemonMessage): void {
    if (client.destroyed) return
    try {
        client.write(JSON.stringify(message) + '\n')
    } catch (e) {
        log(`send failed: ${String(e)}`)
    }
}

function pauseFor(h: Hosted, reason: net.Socket | 'mirror'): void {
    if (h.exited || h.pausedFor.has(reason)) return
    if (h.pausedFor.size === 0) {
        try {
            h.pty.pause()
        } catch { /* already gone */ }
    }
    h.pausedFor.add(reason)
}

function resumeFor(h: Hosted, reason: net.Socket | 'mirror'): void {
    if (!h.pausedFor.delete(reason) || h.pausedFor.size > 0 || h.exited) return
    try {
        h.pty.resume()
    } catch { /* already gone */ }
}

function clientBehind(client: net.Socket): boolean {
    return client.writableLength + (clients.get(client)?.held ?? 0) > CLIENT_HIGH_WATER_BYTES
}

function noteBehind(client: net.Socket, h: Hosted): void {
    const state = clients.get(client)
    if (state && state.stalledSince === null) state.stalledSince = Date.now()
    pauseFor(h, client)
}

/** The client caught up: every pty it held back reads again (unless something else still holds it). */
function caughtUp(client: net.Socket): void {
    if (clientBehind(client)) return
    const state = clients.get(client)
    // An attach it has not confirmed keeps its clock running: a drain from its other ptys' output reset it on every
    // burst, and the unconfirmed attach held its pty's output for good (second review #5).
    const holding = [...hosted.values()].some((h) => Array.isArray(h.clients.get(client)))
    if (state && !holding) state.stalledSince = null
    for (const h of hosted.values()) resumeFor(h, client)
}

/**
 * A message for a pty this daemon does not have (G12): the client learns it ended, as it would from the pty's own
 * exit, instead of typing into nothing. An exited pty already sent its exit; `kill` of an unknown id needs no answer.
 */
function gone(client: net.Socket, id: string, gen?: string): void {
    send(client, { t: 'exit', id, ...(gen ? { gen } : {}), exitCode: -1 })
}

/** A client-chosen incarnation: a short plain token (it is echoed on every message about the pty). */
function isGen(value: unknown): value is string {
    return typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value)
}

/** The pty under `id`, if it is the incarnation the message names (or the message names none). */
function current(id: string, gen?: string): Hosted | undefined {
    const h = hosted.get(id)
    return h && (gen === undefined || h.gen === gen) ? h : undefined
}

function deliver(h: Hosted, data: string): void {
    // The mirror first: an attach serializes it in a write callback and must see this output before the hold.
    // Counted until parsed, so a program that writes faster than the parser cannot grow it without bound (R6).
    h.mirrorPending += data.length
    h.mirror.write(data, () => {
        h.mirrorPending -= data.length
        if (h.mirrorPending < MIRROR_LOW_WATER_BYTES) resumeFor(h, 'mirror')
    })
    if (h.mirrorPending > MIRROR_HIGH_WATER_BYTES) pauseFor(h, 'mirror')
    for (const [client, held] of h.clients) {
        if (held) {
            held.push(data)
            const state = clients.get(client)
            if (state) state.held += data.length
        } else {
            send(client, { t: 'output', id: h.id, gen: h.gen, data })
        }
        if (clientBehind(client)) noteBehind(client, h)
    }
}

function info(h: Hosted): PtyDaemonTerminalInfo {
    return { id: h.id, gen: h.gen, pid: h.pty.pid, cols: h.cols, rows: h.rows, exited: h.exited }
}

function spawnPty(client: net.Socket, m: Extract<ClientMessage, { t: 'spawn' }>): number {
    const existing = hosted.get(m.id)
    if (existing && !existing.exited) throw new Error(`terminal ${m.id} is already running`)
    if (existing) dispose(existing)
    const mirror = new Terminal({
        cols: m.cols,
        rows: m.rows,
        scrollback: PTY_DAEMON_SCROLLBACK,
        // As the app's mirror and the renderer: a full clear moves the screen into scrollback.
        scrollOnEraseInDisplay: true,
        allowProposedApi: true
    })
    const serializer = new SerializeAddon()
    mirror.loadAddon(serializer as any)
    // History the app laid into its own mirror before this pty starts (a previous run's saved scrollback):
    // the daemon's copy starts the same, so a later attach gets it back.
    if (m.history) mirror.write(m.history)
    const p = pty.spawn(m.file, m.args, { name: 'xterm-256color', cols: m.cols, rows: m.rows, cwd: m.cwd, encoding: 'utf8', env: m.env })
    const h: Hosted = {
        id: m.id,
        gen: isGen(m.gen) ? m.gen : randomBytes(8).toString('hex'),
        pty: p,
        mirror,
        serializer,
        guard: new ScreenWipeGuard(m.rows),
        guardTimer: null,
        cols: m.cols,
        rows: m.rows,
        exited: null,
        // The client that spawns it listens from the first byte.
        clients: new Map([[client, null]]),
        title: null,
        mirrorPending: 0,
        pausedFor: new Set()
    }
    mirror.onTitleChange((title) => {
        h.title = title
    })
    const releaseHeld = (): void => {
        h.guardTimer = null
        const held = h.guard.release()
        if (held && hosted.get(h.id) === h) deliver(h, held)
    }
    p.onData((data: string) => {
        // A killed pty's last words (it may answer the hangup) belong to nobody: a new pty may already carry this id
        // and its clients, and the mirror is disposed (second review #2).
        if (hosted.get(h.id) !== h) return
        if (h.guardTimer) {
            clearTimeout(h.guardTimer)
            h.guardTimer = null
        }
        const saved = h.guard.decisions.saved
        const output = h.guard.push(data)
        if (output) deliver(h, output)
        if (h.guard.decisions.saved > saved) {
            for (const c of h.clients.keys()) send(c, { t: 'saved', id: h.id, gen: h.gen, rows: h.rows })
        }
        if (h.guard.holding) h.guardTimer = setTimeout(releaseHeld, SCREEN_WIPE_HOLD_MS)
    })
    p.onExit(({ exitCode, signal }: { exitCode: number; signal?: number }) => {
        if (h.guardTimer) clearTimeout(h.guardTimer)
        releaseHeld()
        h.exited = { exitCode, ...(signal ? { signal } : {}) }
        log(`exit ${h.id} pid ${p.pid} code ${exitCode}${signal ? ` signal ${signal}` : ''}`)
        // Also after a kill (dispose already forgot it): every other client attached to it learns it ended (S1).
        // Not a client already on a new pty under the same id (kill, then spawn again): the exit names only the id, so
        // it would end the new one there (second review #2).
        const successor = hosted.get(h.id)
        for (const [c, held] of h.clients) {
            if (successor && successor !== h && successor.clients.has(c)) continue
            // An attach still holding this pty's last output gets the exit after it, when it confirms (second review #9).
            if (held) continue
            send(c, { t: 'exit', id: h.id, gen: h.gen, exitCode, ...(signal ? { signal } : {}) })
        }
    })
    hosted.set(m.id, h)
    log(`spawn ${m.id} pid ${p.pid} ${m.cols}x${m.rows}`)
    return p.pid
}

function dispose(h: Hosted): void {
    if (h.guardTimer) clearTimeout(h.guardTimer)
    // A paused pty would not report its exit (its output side is not read): read it again before it is killed.
    if (h.pausedFor.size > 0 && !h.exited) {
        h.pausedFor.clear()
        try {
            h.pty.resume()
        } catch { /* already gone */ }
    }
    if (!h.exited) {
        try {
            h.pty.kill()
        } catch (e) {
            log(`kill ${h.id} failed: ${String(e)}`)
        }
    }
    h.mirror.dispose()
    if (hosted.get(h.id) === h) hosted.delete(h.id)
    // Output held for an unconfirmed attach to this pty no longer counts against that client (second review #1): left
    // counted, it kept the client «behind» for good, paused its other ptys and had it cut off as stalled. The entry
    // stays (null) so the client still learns of the exit (S1).
    for (const [client, held] of h.clients) {
        if (!held) continue
        h.clients.set(client, null)
        const state = clients.get(client)
        if (state) state.held -= held.reduce((n, d) => n + d.length, 0)
        // It had already ended, and the exit waited for this attach's confirmation — which now finds no pty. The held
        // output and the exit go now; the client keeps them until it confirms (third review #2).
        if (h.exited) {
            if (held.length > 0) send(client, { t: 'output', id: h.id, gen: h.gen, data: held.join('') })
            send(client, { t: 'exit', id: h.id, gen: h.gen, exitCode: h.exited.exitCode, ...(h.exited.signal ? { signal: h.exited.signal } : {}) })
        }
        caughtUp(client)
    }
}

function handle(client: net.Socket, m: ClientMessage): void {
    switch (m.t) {
        case 'spawn': {
            if (!isPtySize(m.cols, m.rows)) {
                send(client, { t: 'reply', rid: m.rid, ok: false, error: `bad size ${String(m.cols)}x${String(m.rows)}` })
                return
            }
            try {
                send(client, { t: 'reply', rid: m.rid, ok: true, pid: spawnPty(client, m) })
            } catch (e) {
                send(client, { t: 'reply', rid: m.rid, ok: false, error: String((e as Error)?.message ?? e) })
            }
            return
        }
        case 'list':
            send(client, { t: 'reply', rid: m.rid, ok: true, terminals: [...hosted.values()].map(info) })
            return
        case 'attach': {
            const h = hosted.get(m.id)
            if (!h) {
                send(client, { t: 'reply', rid: m.rid, ok: false, error: 'unknown_terminal' })
                return
            }
            const previous = h.clients.get(client)
            const state = clients.get(client)
            if (previous && state) state.held -= previous.reduce((n, d) => n + d.length, 0)
            h.clients.set(client, [])
            // Parsed in order: the callback runs after everything written before it and before anything after.
            h.mirror.write('', () => {
                send(client, {
                    t: 'reply',
                    rid: m.rid,
                    ok: true,
                    attach: {
                        gen: h.gen,
                        pid: h.pty.pid,
                        snapshot: h.serializer.serialize({ scrollback: PTY_DAEMON_SCROLLBACK }),
                        cols: h.mirror.cols,
                        rows: h.mirror.rows,
                        exited: h.exited,
                        title: h.title
                    }
                })
            })
            return
        }
        case 'attached': {
            const h = hosted.get(m.id)
            const held = h?.clients.get(client)
            if (!h || !held) return
            h.clients.set(client, null)
            const state = clients.get(client)
            if (state) state.held -= held.reduce((n, d) => n + d.length, 0)
            if (held.length > 0) send(client, { t: 'output', id: h.id, gen: h.gen, data: held.join('') })
            // It ended while this client's output was held: the exit follows that output (second review #9).
            if (h.exited) send(client, { t: 'exit', id: h.id, gen: h.gen, exitCode: h.exited.exitCode, ...(h.exited.signal ? { signal: h.exited.signal } : {}) })
            if (clientBehind(client)) noteBehind(client, h)
            else caughtUp(client)
            return
        }
        case 'input': {
            const h = current(m.id, m.gen)
            if (!h) return gone(client, m.id, m.gen)
            if (h.exited) return
            h.guard.input(m.data)
            try {
                h.pty.write(m.data)
            } catch (e) {
                log(`write ${m.id} failed: ${String(e)}`)
            }
            return
        }
        case 'resize': {
            const h = current(m.id, m.gen)
            if (!h) return gone(client, m.id, m.gen)
            if (h.exited || !isPtySize(m.cols, m.rows)) return
            // Before the program can answer: its next wipe is the repaint for this size.
            h.guard.resized(m.rows)
            try {
                h.pty.resize(m.cols, m.rows)
            } catch (e) {
                if (!/EBADF|ESRCH/.test(String(e))) log(`resize ${m.id} failed: ${String(e)}`)
                return
            }
            h.cols = m.cols
            h.rows = m.rows
            // After the output that came before it is parsed: xterm parses writes later (in slices, yielding under load),
            // and a resize applied now laid that old-size output into the new size — under CPU load T376 flap-width lost
            // 0–2 more markers at the scrollback cap, a different number each run. Same function as the app's mirror and
            // the renderer (rendering invariant 7).
            h.mirror.write('', () => {
                if (hosted.get(h.id) !== h) return
                if (h.mirror.cols !== m.cols || h.mirror.rows !== m.rows) resizeKeepingBottom(h.mirror as any, m.cols, m.rows)
            })
            return
        }
        case 'clear': {
            const h = current(m.id, m.gen)
            if (!h) return gone(client, m.id, m.gen)
            h.mirror.clear()
            return
        }
        case 'kill': {
            // A kill for an incarnation that is gone does not end the one that took its id (Orca fenced termination).
            const h = current(m.id, m.gen)
            if (!h) return
            // The client that ends it has already forgotten it, and may spawn the same id next: the exit, sent once
            // the pty is gone, would reach that new pty in its table before the spawn's reply (third review #3).
            const held = h.clients.get(client)
            h.clients.delete(client)
            const state = clients.get(client)
            if (held && state) state.held -= held.reduce((n, d) => n + d.length, 0)
            dispose(h)
            if (held) caughtUp(client)
            return
        }
        case 'shutdown':
            log('shutdown requested')
            for (const h of [...hosted.values()]) dispose(h)
            process.exit(0)
    }
}

/** A line from a client: an object with a string `t`. Anything else is a broken peer. */
function isMessage(value: unknown): value is ClientMessage {
    return typeof value === 'object' && value !== null && typeof (value as { t?: unknown }).t === 'string'
}

function serve(client: net.Socket): void {
    let buffer = ''
    // Bytes, as the limit says (S2): a string's length counts UTF-16 units, and 66 MB of Hangul is 22 M of them.
    let bufferBytes = 0
    let authed = false
    const drop = (why: string): void => {
        log(`closing a client: ${why}`)
        client.destroy()
    }
    client.setEncoding('utf8')
    client.on('data', (chunk: string) => {
        if (client.destroyed) return
        // No line ends in this chunk: only count it. Scanning and measuring the whole buffer on every chunk made a
        // 66 MB line cost minutes of CPU before the limit was reached (T379 S2).
        if (chunk.indexOf('\n') < 0) {
            bufferBytes += Buffer.byteLength(chunk)
            if (bufferBytes > PTY_DAEMON_MAX_LINE_BYTES) {
                buffer = ''
                drop('an over-long line')
                return
            }
            buffer += chunk
            return
        }
        // The line this chunk ends is counted before it is handled: the bytes before its newline can take it over
        // the limit too, and it was parsed whole (second review #7).
        if (bufferBytes + Buffer.byteLength(chunk.slice(0, chunk.indexOf('\n'))) > PTY_DAEMON_MAX_LINE_BYTES) {
            buffer = ''
            drop('an over-long line')
            return
        }
        buffer += chunk
        buffer = takeLines(buffer, (line) => {
            // A line after the one that closed the connection is not handled.
            if (client.destroyed) return
            let m: unknown
            try {
                m = JSON.parse(line)
            } catch {
                m = undefined
            }
            if (!isMessage(m)) {
                drop('a line that is not a message')
                return
            }
            if (!authed) {
                const token = readToken()
                const hello = m.t === 'hello' ? m : null
                const ok = hello !== null && token !== null && hello.token === token && hello.protocol === PTY_DAEMON_PROTOCOL
                send(client, {
                    t: 'hello',
                    ok,
                    protocol: PTY_DAEMON_PROTOCOL,
                    pid: process.pid,
                    generation,
                    ...(ok ? {} : { error: hello !== null && hello.protocol !== PTY_DAEMON_PROTOCOL ? 'protocol' : 'token' })
                })
                if (!ok) {
                    client.end()
                    return
                }
                authed = true
                clients.set(client, { held: 0, stalledSince: null })
                return
            }
            // One message that trips the handler must not end the others' sessions, nor be handled again with the
            // next read (an exception here would leave `buffer` unassigned).
            try {
                handle(client, m)
            } catch (e) {
                log(`message ${m.t} failed: ${(e as Error)?.stack ?? String(e)}`)
            }
        })
        bufferBytes = buffer.length === 0 ? 0 : Buffer.byteLength(buffer)
        if (bufferBytes > PTY_DAEMON_MAX_LINE_BYTES) drop('an over-long line')
    })
    client.on('drain', () => caughtUp(client))
    const forget = (): void => {
        clients.delete(client)
        for (const h of hosted.values()) {
            h.clients.delete(client)
            resumeFor(h, client)
        }
        idleSince = Date.now()
    }
    client.on('close', forget)
    client.on('error', () => client.destroy())
}

function readToken(): string | null {
    try {
        return fs.readFileSync(`${dir}/token`, 'utf8').trim() || null
    } catch {
        return null
    }
}

type Endpoint = 'live' | 'dead' | 'unknown'

/**
 * Who is on the socket path. Only a refused or missing endpoint counts as dead: a timeout or any other error cannot
 * tell (it may be a daemon serving every terminal), and «unknown» is never replaced.
 */
function probe(): Promise<Endpoint> {
    return new Promise((resolve) => {
        const socket = net.connect(socketPath)
        let settled = false
        const done = (answer: Endpoint): void => {
            if (settled) return
            settled = true
            socket.destroy()
            resolve(answer)
        }
        socket.once('connect', () => done('live'))
        socket.once('error', (e: NodeJS.ErrnoException) => done(e.code === 'ECONNREFUSED' || e.code === 'ENOENT' ? 'dead' : 'unknown'))
        setTimeout(() => done('unknown'), 2000)
    })
}

function inode(file: string): number | null {
    try {
        return fs.lstatSync(file).ino
    } catch {
        return null
    }
}

/**
 * Publish the socket only if nobody else owns the path (cross review R5; Orca endpoint.rs does the same): the server
 * listens on a private name, which is hard-linked to the shared name — link() fails when the name exists, so two
 * daemons started together cannot both take it, and one never unlinks the other's live socket. A dead leftover is
 * removed only while it is still the very file that was probed dead.
 */
async function publish(privatePath: string): Promise<'published' | 'taken'> {
    for (let attempt = 0; attempt < 5; attempt++) {
        try {
            fs.linkSync(privatePath, socketPath)
            return inode(socketPath) === inode(privatePath) ? 'published' : 'taken'
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
        }
        const seen = inode(socketPath)
        const state = await probe()
        if (state !== 'dead') return 'taken'
        if (seen !== null && inode(socketPath) === seen) {
            try {
                fs.unlinkSync(socketPath)
            } catch { /* someone else removed it */ }
        }
    }
    return 'taken'
}

async function main(): Promise<void> {
    if (!dir || !socketPath) {
        log('CLIMANAGER_PTY_DAEMON_DIR / _SOCKET not set')
        process.exit(2)
    }
    if ((await probe()) !== 'dead' && inode(socketPath) !== null) {
        log('another daemon serves this socket (or it cannot be told); exiting')
        process.exit(0)
    }
    // A terminal's session must not end because the app's session (or its login window) went away.
    process.on('SIGHUP', () => log('SIGHUP ignored'))
    process.on('SIGTERM', () => {
        log('SIGTERM: ending every terminal')
        for (const h of [...hosted.values()]) dispose(h)
        process.exit(0)
    })
    // One bad message must not end every session this process holds.
    process.on('uncaughtException', (e) => log(`uncaught: ${e?.stack ?? String(e)}`))
    // Next to the shared name (link() stays on one file system) and no longer than it: macOS caps a socket path at 103 bytes.
    const privatePath = path.join(path.dirname(socketPath), privateSocketName(process.pid, path.basename(socketPath)))
    try {
        fs.unlinkSync(privatePath)
    } catch { /* not there */ }
    const server = net.createServer(serve)
    server.on('error', (e) => {
        log(`listen failed: ${String(e)}`)
        process.exit(1)
    })
    const umask = process.umask(0o177)
    await new Promise<void>((resolve) => server.listen(privatePath, () => resolve()))
    process.umask(umask)
    try {
        fs.chmodSync(privatePath, 0o600)
    } catch { /* listen made it 0600 already */ }
    let outcome: 'published' | 'taken'
    try {
        outcome = await publish(privatePath)
    } catch (e) {
        log(`publish failed: ${String(e)}`)
        outcome = 'taken'
    }
    try {
        fs.unlinkSync(privatePath)
    } catch { /* gone */ }
    if (outcome === 'taken') {
        log('another daemon took this socket first; exiting')
        server.close()
        process.exit(0)
    }
    fs.writeFileSync(`${dir}/daemon.pid`, `${process.pid}\n${generation}\n`, { mode: 0o600 })
    log(`listening ${socketPath} pid ${process.pid} protocol ${PTY_DAEMON_PROTOCOL} generation ${generation}`)
    setInterval(() => {
        // A client that kept a pty paused, or an attach unconfirmed, for CLIENT_STALL_MS is let go (R6).
        const now = Date.now()
        for (const [client, state] of clients) {
            const holding = [...hosted.values()].some((h) => Array.isArray(h.clients.get(client)))
            if (holding && state.stalledSince === null) state.stalledSince = now
            if (!holding && !clientBehind(client)) state.stalledSince = null
            if (state.stalledSince !== null && now - state.stalledSince >= CLIENT_STALL_MS) {
                log(`client stalled for ${now - state.stalledSince}ms; closing it`)
                client.destroy()
            }
        }
        // An exited pty does not keep the daemon up (G11): with no app to tell, its exit has no one to reach, and the
        // next app starts that session anew as it would without the daemon.
        if (clients.size > 0 || [...hosted.values()].some((h) => !h.exited)) {
            idleSince = Date.now()
            return
        }
        if (Date.now() - idleSince >= IDLE_EXIT_MS) {
            log('idle: no terminals and no app; exiting')
            process.exit(0)
        }
    }, IDLE_CHECK_MS).unref()
}

void main()
