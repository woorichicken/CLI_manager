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
    takeLines
} from './protocol'
// eslint-disable-next-line @typescript-eslint/no-var-requires
const pty = require('node-pty')

/** With no pty and no app connected for this long, nothing can use this daemon: it exits. */
const IDLE_EXIT_MS = Number(process.env.CLIMANAGER_PTY_DAEMON_IDLE_MS) || 10_000
const IDLE_CHECK_MS = 1_000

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
}

const hosted = new Map<string, Hosted>()
const clients = new Set<net.Socket>()
let idleSince = Date.now()

function send(client: net.Socket, message: DaemonMessage): void {
    if (client.destroyed) return
    try {
        client.write(JSON.stringify(message) + '\n')
    } catch (e) {
        log(`send failed: ${String(e)}`)
    }
}

function deliver(h: Hosted, data: string): void {
    h.mirror.write(data)
    for (const [client, held] of h.clients) {
        if (held) held.push(data)
        else send(client, { t: 'output', id: h.id, data })
    }
}

function info(h: Hosted): PtyDaemonTerminalInfo {
    return { id: h.id, pid: h.pty.pid, cols: h.cols, rows: h.rows, exited: h.exited }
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
        pty: p,
        mirror,
        serializer,
        guard: new ScreenWipeGuard(m.rows),
        guardTimer: null,
        cols: m.cols,
        rows: m.rows,
        exited: null,
        // The client that spawns it listens from the first byte.
        clients: new Map([[client, null]])
    }
    const releaseHeld = (): void => {
        h.guardTimer = null
        const held = h.guard.release()
        if (held && hosted.get(h.id) === h) deliver(h, held)
    }
    p.onData((data: string) => {
        if (h.guardTimer) {
            clearTimeout(h.guardTimer)
            h.guardTimer = null
        }
        const saved = h.guard.decisions.saved
        const output = h.guard.push(data)
        if (output) deliver(h, output)
        if (h.guard.decisions.saved > saved) {
            for (const c of h.clients.keys()) send(c, { t: 'saved', id: h.id, rows: h.rows })
        }
        if (h.guard.holding) h.guardTimer = setTimeout(releaseHeld, SCREEN_WIPE_HOLD_MS)
    })
    p.onExit(({ exitCode, signal }: { exitCode: number; signal?: number }) => {
        if (h.guardTimer) clearTimeout(h.guardTimer)
        releaseHeld()
        h.exited = { exitCode, ...(signal ? { signal } : {}) }
        log(`exit ${h.id} pid ${p.pid} code ${exitCode}${signal ? ` signal ${signal}` : ''}`)
        if (hosted.get(h.id) !== h) return
        for (const c of h.clients.keys()) send(c, { t: 'exit', id: h.id, exitCode, ...(signal ? { signal } : {}) })
    })
    hosted.set(m.id, h)
    log(`spawn ${m.id} pid ${p.pid} ${m.cols}x${m.rows}`)
    return p.pid
}

function dispose(h: Hosted): void {
    if (h.guardTimer) clearTimeout(h.guardTimer)
    if (!h.exited) {
        try {
            h.pty.kill()
        } catch (e) {
            log(`kill ${h.id} failed: ${String(e)}`)
        }
    }
    h.mirror.dispose()
    if (hosted.get(h.id) === h) hosted.delete(h.id)
}

function handle(client: net.Socket, m: ClientMessage): void {
    switch (m.t) {
        case 'spawn': {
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
            h.clients.set(client, [])
            // Parsed in order: the callback runs after everything written before it and before anything after.
            h.mirror.write('', () => {
                send(client, {
                    t: 'reply',
                    rid: m.rid,
                    ok: true,
                    attach: {
                        pid: h.pty.pid,
                        snapshot: h.serializer.serialize({ scrollback: PTY_DAEMON_SCROLLBACK }),
                        cols: h.mirror.cols,
                        rows: h.mirror.rows,
                        exited: h.exited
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
            if (held.length > 0) send(client, { t: 'output', id: h.id, data: held.join('') })
            return
        }
        case 'input': {
            const h = hosted.get(m.id)
            if (!h || h.exited) return
            h.guard.input(m.data)
            try {
                h.pty.write(m.data)
            } catch (e) {
                log(`write ${m.id} failed: ${String(e)}`)
            }
            return
        }
        case 'resize': {
            const h = hosted.get(m.id)
            if (!h || h.exited) return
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
            // Same as the app's mirror and the renderer (rendering invariant 7).
            if (h.mirror.cols !== m.cols || h.mirror.rows !== m.rows) resizeKeepingBottom(h.mirror as any, m.cols, m.rows)
            return
        }
        case 'clear':
            hosted.get(m.id)?.mirror.clear()
            return
        case 'kill': {
            const h = hosted.get(m.id)
            if (h) dispose(h)
            return
        }
        case 'shutdown':
            log('shutdown requested')
            for (const h of [...hosted.values()]) dispose(h)
            process.exit(0)
    }
}

function serve(client: net.Socket): void {
    let buffer = ''
    let authed = false
    client.setEncoding('utf8')
    client.on('data', (chunk: string) => {
        buffer += chunk
        if (buffer.length > PTY_DAEMON_MAX_LINE_BYTES) {
            log('client sent an over-long line; closing it')
            client.destroy()
            return
        }
        buffer = takeLines(buffer, (line) => {
            let m: ClientMessage
            try {
                m = JSON.parse(line)
            } catch {
                return
            }
            if (!authed) {
                const token = readToken()
                const ok = m.t === 'hello' && token !== null && m.token === token && m.protocol === PTY_DAEMON_PROTOCOL
                send(client, {
                    t: 'hello',
                    ok,
                    protocol: PTY_DAEMON_PROTOCOL,
                    pid: process.pid,
                    generation,
                    ...(ok ? {} : { error: m.t === 'hello' && m.protocol !== PTY_DAEMON_PROTOCOL ? 'protocol' : 'token' })
                })
                if (!ok) {
                    client.end()
                    return
                }
                authed = true
                clients.add(client)
                return
            }
            handle(client, m)
        })
    })
    const forget = (): void => {
        clients.delete(client)
        for (const h of hosted.values()) h.clients.delete(client)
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

/** Another daemon already answers on this socket: leave it be. Only `connected` counts as occupied. */
function occupied(): Promise<boolean> {
    return new Promise((resolve) => {
        const probe = net.connect(socketPath)
        const done = (answer: boolean): void => {
            probe.destroy()
            resolve(answer)
        }
        probe.once('connect', () => done(true))
        probe.once('error', () => done(false))
        setTimeout(() => done(true), 2000) // cannot tell: never treat as dead (it may be serving every terminal)
    })
}

async function main(): Promise<void> {
    if (!dir || !socketPath) {
        log('CLIMANAGER_PTY_DAEMON_DIR / _SOCKET not set')
        process.exit(2)
    }
    if (await occupied()) {
        log('another daemon serves this socket; exiting')
        process.exit(0)
    }
    try {
        fs.unlinkSync(socketPath)
    } catch { /* not there */ }
    // A terminal's session must not end because the app's session (or its login window) went away.
    process.on('SIGHUP', () => log('SIGHUP ignored'))
    process.on('SIGTERM', () => {
        log('SIGTERM: ending every terminal')
        for (const h of [...hosted.values()]) dispose(h)
        process.exit(0)
    })
    // One bad message must not end every session this process holds.
    process.on('uncaughtException', (e) => log(`uncaught: ${e?.stack ?? String(e)}`))
    const server = net.createServer(serve)
    const umask = process.umask(0o177)
    server.listen(socketPath, () => {
        process.umask(umask)
        try {
            fs.chmodSync(socketPath, 0o600)
        } catch { /* listen made it 0600 already */ }
        fs.writeFileSync(`${dir}/daemon.pid`, `${process.pid}\n${generation}\n`, { mode: 0o600 })
        log(`listening ${socketPath} pid ${process.pid} protocol ${PTY_DAEMON_PROTOCOL} generation ${generation}`)
    })
    server.on('error', (e) => {
        log(`listen failed: ${String(e)}`)
        process.exit(1)
    })
    setInterval(() => {
        if (clients.size > 0 || hosted.size > 0) {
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
