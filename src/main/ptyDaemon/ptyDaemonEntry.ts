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
 *
 * Output reaches each client through one queue per (client, pty) — Orca's design (stablyai/orca 04039cd, MIT,
 * Copyright (c) 2026 Lovecast Inc.; transport/stream/daemon-stream-backpressure.ts, sessions/session-producer-pause.ts,
 * transport/stream/daemon-stream-keep-tail-drop.ts — behaviour moved, no code copied): a pty pauses on its own
 * backlog, a stalled one is trimmed to a tail with a `gap` instead of the client being let go, and an exit is the last
 * thing in its queue, so it never overtakes the output before it.
 */
import './surviveHangup'
import net from 'net'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { randomBytes } from 'crypto'
// Bundled by file path, as TerminalMirror does: the packaged app ships only an allowlist of node_modules.
import { Terminal } from '@xterm/headless/lib-headless/xterm-headless.js'
import { SerializeAddon } from '@xterm/addon-serialize/lib/addon-serialize.js'
import { serializeTerminal } from '../../shared/terminalSnapshot'
import { keepDrawing, type TerminalCopy } from '../../shared/terminalCopy'
import { RemoteStateScanner } from '../../shared/remoteSession'
import { checkSocketFolder } from './socketFolder'
import { SCREEN_WIPE_HOLD_MS, ScreenWipeGuard } from '../screenWipeGuard'
import { resizeKeepingBottom } from '../../shared/terminalResize'
import {
    type PtyDaemonExited,
    type PtyDaemonSessionMeta,
    type PtyDaemonRemoteState,
    ClientMessage,
    DaemonMessage,
    PTY_DAEMON_MAX_LINE_BYTES,
    PTY_DAEMON_MAX_HELLO_LINE_BYTES,
    PTY_DAEMON_FEATURES,
    PTY_DAEMON_HANDOFF_FEATURE,
    PTY_DAEMON_PROTOCOL,
    PTY_DAEMON_SCROLLBACK,
    cleanSessionMeta,
    PtyDaemonTerminalInfo,
    isPtySize,
    privateSocketName,
    takeLines
} from './protocol'
import { absentPty, adoptPty, descriptorOf, givePartialCharacter, handoffNative, partialCharacterOf, spawnPty as startPty, type HeldPty } from './heldPty'
import {
    HANDOFF_ENV,
    HANDOFF_STATE_VERSION,
    OpenEscape,
    REHEARSAL_EXIT,
    REHEARSE_ENV,
    descriptorsIn,
    environmentFor,
    isHandoffTarget,
    readClient,
    rehearse,
    removeLeftoverStates,
    stateFile,
    stateProblem,
    removeState,
    takeState,
    targetPrint,
    writeState,
    type HandoffClient,
    type HandoffPty,
    type HandoffState,
    type HandoffTarget
} from './handoff'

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
 * Backpressure per (client, pty), as Orca's daemon (daemon-stream-backpressure.ts:7-15): output queued for one client on
 * one pty past HIGH pauses that pty until the queue is under LOW. A flooding pty never pauses its quiet sibling, and an
 * attach that is not confirmed yet queues the same way.
 */
const SESSION_HIGH_WATER_BYTES = 200 * 1024
const SESSION_LOW_WATER_BYTES = 32 * 1024
/** Bytes a client's socket may hold before queued output waits: the queues, not the socket, are where it is measured. */
const SOCKET_HIGH_WATER_BYTES = 64 * 1024
/** One output message at most this long, so one pty's queue does not take the socket from the others for long. */
const SEND_CHUNK_BYTES = 64 * 1024
/**
 * A pty a client has kept paused this long, without taking anything from its queue for PROGRESS_MS, goes keep-tail
 * (Orca session-producer-pause.ts:21-23, keep-tail-drop.ts:11-40): its oldest queued output is dropped down to
 * KEEP_TAIL_BYTES, the client learns how much with a `gap`, and the pty reads again. The client stays connected and
 * nothing ends — before Orca's design the daemon let the whole client go, ending every session it had (R6).
 */
const STALL_MS = testClock('CLIMANAGER_PTY_DAEMON_STALL_MS') || 60_000
/**
 * A connection that has not said hello by then is closed: a same-user process that opens connections and stays silent
 * would otherwise hold a descriptor each for good. Orca has no such deadline; the app's client says hello at once.
 */
const HELLO_DEADLINE_MS = testClock('CLIMANAGER_PTY_DAEMON_HELLO_MS') || 10_000
const PROGRESS_MS = Math.min(10_000, STALL_MS)
const KEEP_TAIL_BYTES = 128 * 1024
/** Output the mirror has not parsed yet: past HIGH the pty pauses, below LOW it reads again. */
const MIRROR_HIGH_WATER_BYTES = 8 * 1024 * 1024
const MIRROR_LOW_WATER_BYTES = 1024 * 1024

const dir = process.env.CLIMANAGER_PTY_DAEMON_DIR ?? ''
const socketPath = process.env.CLIMANAGER_PTY_DAEMON_SOCKET ?? ''
const appVersion = process.env.CLIMANAGER_PTY_DAEMON_APP_VERSION ?? ''
/** Kept across a handoff: a client that finds the same one attaches to its ptys again. */
let generation = randomBytes(8).toString('hex')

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
    pty: HeldPty
    mirror: Terminal
    copy: TerminalCopy
    openEscape: OpenEscape
    serializer: SerializeAddon
    guard: ScreenWipeGuard
    guardTimer: NodeJS.Timeout | null
    cols: number
    rows: number
    exited: PtyDaemonExited | null
    /** Attached clients, each with its queue for this pty. */
    clients: Map<net.Socket, Delivery>
    /** The window title the program set (OSC 0/2) — not part of the serialized history, so carried beside it. */
    title: string | null
    /** Output written to the mirror and not parsed yet. */
    mirrorPending: number
    /** A remote launcher's markers (QA-07): read as they pass, the last kept for the attach answer. */
    remoteScanner: RemoteStateScanner
    remote: PtyDaemonRemoteState | null
    /** Why reading the pty is paused: clients behind on output, and/or the mirror. */
    pausedFor: Set<net.Socket | 'mirror'>
    /** A client was sent its exit — once it has ended and no client is left, nothing needs it. */
    exitHeard: boolean
    /** Its mirror is disposed and it is out of `hosted`. */
    gone: boolean
    /** Where it came from (feature `meta`); `from` marks another Mac's pty. */
    meta: PtyDaemonSessionMeta | undefined
    /**
     * Another Mac's pty (decision 0024): a size this Mac's app asked for while a client on another Mac is attached — the
     * other Mac's size wins while it is there, and this one is applied when the last of them leaves.
     */
    heldSize: { cols: number; rows: number } | null
    /** After a handoff the apps that were attached are on their way back: until then nothing is decided without them. */
    expectedBack: { until: number; local: boolean; remote: boolean } | null
}

/** Every chunk: a marker can be cut across two reads (the scanner keeps the start). */
function noteRemoteMarkers(h: Hosted, data: string): void {
    for (const marker of h.remoteScanner.feedMarkers(data)) {
        if (marker.state === 'fresh') continue
        const everConnected = Boolean(h.remote?.everConnected) || marker.state === 'connected'
        h.remote = { state: marker.state, everConnected, at: Date.now(), ...(marker.retryIn !== undefined ? { retryIn: marker.retryIn } : {}) }
    }
}

/** A queued item: output, or the guard's «a wiped screen went to the scrollback» (kept in order with the output). */
type Queued = { data: string } | { saved: number } | { cols: number; rows: number }

/** What one client is owed by one pty (Orca's per-session backlog). */
interface Delivery {
    items: Queued[]
    /** Output bytes in `items`. */
    bytes: number
    /** False while an attach waits for `attached`: nothing is sent, the queue holds (rendering invariant 6). */
    confirmed: boolean
    /** Sent once `items` is empty — the exit never overtakes the output before it. */
    exit: { exitCode: number; signal?: number } | null
    /** This queue keeps the pty paused (past HIGH). */
    pausing: boolean
    pausedSince: number | null
    /** When output was last taken from this queue onto the socket. */
    lastTaken: number
    /** Stalled: the queue is trimmed to a tail instead of pausing the pty, until the client drains it. */
    keepTail: boolean
    /** Output dropped since the client was last sent anything from this queue: the next send starts with a `gap`. */
    dropped: number
}

const hosted = new Map<string, Hosted>()
/**
 * Exited ptys no client heard end of, oldest first: kept (with the screen) for the app that comes back, at most
 * MAX_TOMBSTONES. Orca keeps a tombstone per ended session too (terminal-host-tombstones.ts — 04039cd, MIT, Copyright
 * (c) 2026 Lovecast Inc.), but only its id; ours keeps the last screen, a mirror of 2.5–8 MB, so far fewer.
 */
const tombstones: Hosted[] = []
const MAX_TOMBSTONES = 8
/** Every client that said hello, with the ptys it has a queue on — also ptys that are gone but still owe it something. */
const clients = new Map<net.Socket, Set<Hosted>>()
/** Clients the bridge brought in from another Mac (hello `peer: 'remote'`, decision 0024). */
const remoteClients = new Set<net.Socket>()

/** An app on another Mac watches this pty now. */
function remoteAttached(h: Hosted): boolean {
    if (h.expectedBack?.remote) return true
    for (const c of h.clients.keys()) if (remoteClients.has(c)) return true
    return false
}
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

function newDelivery(confirmed: boolean): Delivery {
    return { items: [], bytes: 0, confirmed, exit: null, pausing: false, pausedSince: null, lastTaken: Date.now(), keepTail: false, dropped: 0 }
}

function subscribe(h: Hosted, client: net.Socket, d: Delivery): void {
    const at = tombstones.indexOf(h)
    if (at >= 0) tombstones.splice(at, 1)
    const previous = h.clients.get(client)
    if (previous?.pausing) resumeFor(h, client)
    h.clients.set(client, d)
    clients.get(client)?.add(h)
}

/** The client owes nothing more on this pty (its exit went out, it killed it, or it left). */
function unsubscribe(h: Hosted, client: net.Socket): void {
    const d = h.clients.get(client)
    if (d?.pausing) resumeFor(h, client)
    h.clients.delete(client)
    clients.get(client)?.delete(h)
    if (remoteClients.has(client)) applyHeldSize(h)
    settleExited(h)
}

/** The other Mac left: the size this Mac asked for meanwhile applies now. */
function applyHeldSize(h: Hosted): void {
    if (!h.heldSize || h.exited || h.gone || remoteAttached(h)) return
    const size = h.heldSize
    h.heldSize = null
    applyResize(h, size.cols, size.rows)
    for (const c of h.clients.keys()) send(c, { t: 'size', id: h.id, gen: h.gen, cols: h.cols, rows: h.rows })
}

/**
 * An exited pty with no client left: gone if one heard its exit, otherwise a tombstone (the screen and the exit wait
 * for the next app). The oldest tombstones past MAX_TOMBSTONES go.
 */
function settleExited(h: Hosted): void {
    if (!h.exited || h.gone || h.clients.size > 0) return
    if (h.expectedBack?.local || h.expectedBack?.remote) return
    if (h.exitHeard) return reap(h)
    if (tombstones.includes(h)) return
    tombstones.push(h)
    while (tombstones.length > MAX_TOMBSTONES) reap(tombstones[0])
}

function reap(h: Hosted): void {
    const at = tombstones.indexOf(h)
    if (at >= 0) tombstones.splice(at, 1)
    if (h.gone) return
    h.gone = true
    if (h.guardTimer) clearTimeout(h.guardTimer)
    h.mirror.dispose()
    if (hosted.get(h.id) === h) hosted.delete(h.id)
}

function enqueue(h: Hosted, client: net.Socket, d: Delivery, item: Queued): void {
    d.items.push(item)
    if ('data' in item) d.bytes += item.data.length
    if (d.keepTail) trimToTail(d)
    else if (d.bytes > SESSION_HIGH_WATER_BYTES && !d.pausing) {
        d.pausing = true
        d.pausedSince = Date.now()
        pauseFor(h, client)
    }
    if (d.confirmed) flush(client)
}

/** Keep-tail: drop the oldest queued output down to KEEP_TAIL_BYTES and count it for the `gap`. */
function trimToTail(d: Delivery): void {
    while (d.bytes > KEEP_TAIL_BYTES && d.items.length > 0) {
        const first = d.items[0]
        if (!('data' in first)) {
            d.items.shift()
            continue
        }
        let over = d.bytes - KEEP_TAIL_BYTES
        if (first.data.length <= over) {
            d.items.shift()
            d.bytes -= first.data.length
            d.dropped += Buffer.byteLength(first.data)
        } else {
            // Never between the two halves of a surrogate pair: a lone half reaches the app as U+FFFD (Orca aligns the
            // cut — transport/stream/daemon-stream-data-split.ts, 04039cd, MIT).
            const code = first.data.charCodeAt(over)
            if (code >= 0xdc00 && code <= 0xdfff) over++
            d.dropped += Buffer.byteLength(first.data.slice(0, over))
            first.data = first.data.slice(over)
            d.bytes -= over
        }
    }
}

/** Moves queued output onto the client's socket, a chunk per pty in turn, while the socket has room. */
function flush(client: net.Socket): void {
    const hostsOf = clients.get(client)
    if (!hostsOf || client.destroyed) return
    let moved = true
    while (moved && client.writableLength < SOCKET_HIGH_WATER_BYTES) {
        moved = false
        for (const h of [...hostsOf]) {
            const d = h.clients.get(client)
            if (!d || !d.confirmed) continue
            if (takeOne(h, client, d)) moved = true
            if (client.writableLength >= SOCKET_HIGH_WATER_BYTES) break
        }
    }
}

function takeOne(h: Hosted, client: net.Socket, d: Delivery): boolean {
    if (d.items.length > 0) {
        if (d.dropped > 0) {
            send(client, { t: 'gap', id: h.id, gen: h.gen, dropped: d.dropped })
            d.dropped = 0
        }
        const first = d.items[0]
        if ('saved' in first) {
            d.items.shift()
            send(client, { t: 'saved', id: h.id, gen: h.gen, rows: first.saved })
        } else if ('cols' in first) {
            d.items.shift()
            send(client, { t: 'size', id: h.id, gen: h.gen, cols: first.cols, rows: first.rows })
        } else {
            let data = ''
            while (d.items.length > 0 && 'data' in d.items[0] && data.length < SEND_CHUNK_BYTES) data += (d.items.shift() as { data: string }).data
            d.bytes -= data.length
            send(client, { t: 'output', id: h.id, gen: h.gen, data })
        }
        d.lastTaken = Date.now()
        if (d.bytes <= SESSION_LOW_WATER_BYTES) {
            // Drained: the pty reads again, and a stalled queue leaves keep-tail (Orca: a release keeps keep-tail until
            // the stalled backlog drains, then pauses normally).
            if (d.pausing) {
                d.pausing = false
                resumeFor(h, client)
            }
            d.pausedSince = null
            d.keepTail = false
        }
        return true
    }
    if (d.exit) {
        const { exitCode, signal } = d.exit
        d.exit = null
        send(client, { t: 'exit', id: h.id, gen: h.gen, exitCode, ...(signal ? { signal } : {}) })
        const heard = (): void => {
            if (h.clients.get(client) !== d) return
            // Another Mac hearing this Mac's own pty end does not drop it: this Mac's app has not heard it.
            if (!remoteClients.has(client) || h.meta?.from) h.exitHeard = true
            unsubscribe(h, client)
        }
        // Still in this process: a client that is not reading has not been told, and a handoff must carry the exit.
        if (client.writableLength > 0) client.write('', (e) => e ?? heard())
        else heard()
        return true
    }
    return false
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
        h.openEscape.parsed(h.mirror, data)
        if (h.mirrorPending < MIRROR_LOW_WATER_BYTES) resumeFor(h, 'mirror')
    })
    if (h.mirrorPending > MIRROR_HIGH_WATER_BYTES) pauseFor(h, 'mirror')
    for (const [client, d] of h.clients) enqueue(h, client, d, { data })
}

function info(h: Hosted): PtyDaemonTerminalInfo {
    return { id: h.id, gen: h.gen, pid: h.pty.pid, cols: h.cols, rows: h.rows, exited: h.exited, ...(h.meta ? { meta: h.meta } : {}) }
}

/** Resize a pty and, once the output before it is parsed, its mirror (rendering invariant 7). False when it could not. */
function applyResize(h: Hosted, cols: number, rows: number): boolean {
    // Before the program can answer: its next wipe is the repaint for this size.
    h.guard.resized(rows)
    try {
        h.pty.resize(cols, rows)
    } catch (e) {
        if (!/EBADF|ESRCH/.test(String(e))) log(`resize ${h.id} failed: ${String(e)}`)
        return false
    }
    h.cols = cols
    h.rows = rows
    // After the output that came before it is parsed: xterm parses writes later (in slices, yielding under load),
    // and a resize applied now laid that old-size output into the new size — under CPU load T411 flap-width lost
    // 0–2 more markers at the scrollback cap, a different number each run. Same function as the app's mirror and
    // the renderer (rendering invariant 7).
    h.mirror.write('', () => {
        if (hosted.get(h.id) !== h) return
        if (h.mirror.cols !== cols || h.mirror.rows !== rows) resizeKeepingBottom(h.mirror as any, cols, rows)
    })
    return true
}

function newMirror(cols: number, rows: number): { terminal: Terminal; copy: TerminalCopy; serializer: SerializeAddon } {
    const terminal = new Terminal({
        cols,
        rows,
        scrollback: PTY_DAEMON_SCROLLBACK,
        // As the app's mirror and the renderer: a full clear moves the screen into scrollback.
        scrollOnEraseInDisplay: true,
        allowProposedApi: true
    })
    const serializer = new SerializeAddon()
    terminal.loadAddon(serializer as any)
    return { terminal, copy: keepDrawing(terminal), serializer }
}

function releaseHeld(h: Hosted): void {
    h.guardTimer = null
    const held = h.guard.release()
    if (held && hosted.get(h.id) === h) deliver(h, held)
}

/** What the program prints and how it ends, from its pty to the mirror and the clients. */
function wire(h: Hosted): void {
    h.mirror.onTitleChange((title) => {
        h.title = title
    })
    h.pty.onData((data) => {
        // A killed pty's last words (it may answer the hangup) belong to nobody: a new pty may already carry this id
        // and its clients, and the mirror is disposed (second review #2).
        if (hosted.get(h.id) !== h) return
        noteRemoteMarkers(h, data)
        if (h.guardTimer) {
            clearTimeout(h.guardTimer)
            h.guardTimer = null
        }
        const saved = h.guard.decisions.saved
        const output = h.guard.push(data)
        if (output) deliver(h, output)
        if (h.guard.decisions.saved > saved) {
            for (const [c, d] of h.clients) enqueue(h, c, d, { saved: h.rows })
        }
        if (h.guard.holding) h.guardTimer = setTimeout(() => releaseHeld(h), SCREEN_WIPE_HOLD_MS)
    })
    h.pty.onExit(({ exitCode, signal }) => {
        if (h.guardTimer) clearTimeout(h.guardTimer)
        releaseHeld(h)
        h.exited = { exitCode, ...(signal ? { signal } : {}), exitedAt: Date.now() }
        ending.delete(h)
        log(`exit ${h.id} pid ${h.pty.pid} code ${exitCode}${signal ? ` signal ${signal}` : ''}`)
        // Every client on it learns it ended — also after a kill (dispose already forgot it; S1) — as the last thing in
        // its queue, so after all the output before it, and for an attach not confirmed yet only once it is (second
        // review #9). The exit names this incarnation: a client already on a new pty under the id drops it (#2).
        for (const [c, d] of [...h.clients]) {
            d.exit = h.exited
            if (d.confirmed) flush(c)
        }
        settleExited(h)
    })
}

function spawnPty(client: net.Socket, m: Extract<ClientMessage, { t: 'spawn' }>): number {
    const existing = hosted.get(m.id)
    if (existing && !existing.exited) throw new Error(`terminal ${m.id} is already running`)
    if (existing) dispose(existing)
    const mirror = newMirror(m.cols, m.rows)
    // History the app laid into its own mirror before this pty starts (a previous run's saved scrollback):
    // the daemon's copy starts the same, so a later attach gets it back.
    if (m.history) mirror.terminal.write(m.history)
    const p = startPty(m.file, m.args, { cols: m.cols, rows: m.rows, cwd: m.cwd, env: m.env })
    const h: Hosted = {
        id: m.id,
        gen: isGen(m.gen) ? m.gen : randomBytes(8).toString('hex'),
        pty: p,
        mirror: mirror.terminal,
        copy: mirror.copy,
        serializer: mirror.serializer,
        openEscape: new OpenEscape(),
        guard: new ScreenWipeGuard(m.rows),
        guardTimer: null,
        cols: m.cols,
        rows: m.rows,
        exited: null,
        // The client that spawns it listens from the first byte.
        clients: new Map([[client, newDelivery(true)]]),
        title: null,
        remoteScanner: new RemoteStateScanner(),
        remote: null,
        mirrorPending: 0,
        pausedFor: new Set(),
        exitHeard: false,
        gone: false,
        meta: cleanSessionMeta(m.meta),
        heldSize: null,
        expectedBack: null
    }
    wire(h)
    hosted.set(m.id, h)
    clients.get(client)?.add(h)
    log(`spawn ${m.id} pid ${p.pid} ${m.cols}x${m.rows}${h.meta?.from ? ` from ${h.meta.from}` : ''}`)
    return p.pid
}

/** Ptys sent SIGHUP and not exited yet: a shell may ignore it, and shutdown waits for them. */
const ending = new Set<Hosted>()
/** Shutdown: how long ptys get to end on SIGHUP, then how long after a SIGKILL to their process group. */
const SHUTDOWN_GRACE_MS = 1_000
const SHUTDOWN_KILL_WAIT_MS = 2_000

async function allEnded(ms: number): Promise<boolean> {
    const until = Date.now() + ms
    while (ending.size > 0 && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 50))
    return ending.size === 0
}

/**
 * Every pty ended: SIGHUP (dispose), then SIGKILL to the process group of any that outlives the grace — as Orca's
 * disposal and shutdown deadline (terminal-host-disposal.ts:72-98, daemon-shutdown-deadline.ts:19-24; 04039cd, MIT).
 */
/** Ends every pty — or, with `keep`, every pty but those it names (another Mac's, for `keepForeign`). */
async function endAll(keep?: (h: Hosted) => boolean): Promise<boolean> {
    for (const h of [...hosted.values()]) if (!keep?.(h)) dispose(h)
    if (await allEnded(SHUTDOWN_GRACE_MS)) return true
    for (const h of ending) {
        log(`shutdown: ${h.id} pid ${h.pty.pid} outlived SIGHUP; SIGKILL to its group`)
        try {
            process.kill(-h.pty.pid, 'SIGKILL')
        } catch {
            try {
                process.kill(h.pty.pid, 'SIGKILL')
            } catch { /* gone */ }
        }
    }
    return allEnded(SHUTDOWN_KILL_WAIT_MS)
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
        ending.add(h)
        try {
            h.pty.kill()
        } catch (e) {
            log(`kill ${h.id} failed: ${String(e)}`)
        }
    }
    reap(h)
    // The queues stay: what this pty still owes a client (its last output, its exit) goes out as usual — also to an
    // attach that confirms after another client killed or respawned the id (third review #2).
}

/**
 * A client on another Mac (decision 0024) reads and types into every pty here — another Mac's, and this Mac's own
 * (slice 3b, the person 2026-12-15: anyone who can ssh in as this user could already type into a shell). It may end,
 * resize or clear only another Mac's ptys, never this Mac's own, nor take an own pty's id, nor end the daemon: ending a
 * session of this Mac is this Mac's to do. Its spawns are always another Mac's (`from` set).
 */
function allowedForRemote(client: net.Socket, m: ClientMessage): boolean {
    if (!remoteClients.has(client)) return true
    if (m.t === 'shutdown') {
        log('another Mac asked to shut the daemon down: refused')
        send(client, { t: 'reply', rid: m.rid, ok: false, error: 'not_allowed' })
        return false
    }
    if (m.t === 'handoff-check' || m.t === 'handoff') {
        send(client, { t: 'reply', rid: m.rid, ok: false, error: 'not_allowed' })
        return false
    }
    if (m.t === 'list' || m.t === 'hello') return true
    const h = hosted.get(m.id)
    if (!h || h.meta?.from) return true
    switch (m.t) {
        case 'input':
        case 'attached':
        case 'detach':
            return true
        case 'attach':
            if (!h.exited) return true
            // An ended pty of this Mac is its last screen, kept for this Mac's app; hearing its exit would drop it.
            send(client, { t: 'reply', rid: m.rid, ok: false, error: 'unknown_terminal' })
            return false
        case 'spawn':
            log(`another Mac's spawn of ${m.id} refused: the id of a session of this Mac`)
            send(client, { t: 'reply', rid: m.rid, ok: false, error: 'not_allowed' })
            return false
        case 'resize':
            log(`another Mac's resize on ${m.id} refused: a session of this Mac`)
            // The size it has: the other Mac's view learns it, and the pty is not read as ended (an `exit` would be).
            send(client, { t: 'size', id: h.id, gen: h.gen, cols: h.cols, rows: h.rows })
            return false
        default:
            log(`another Mac's ${m.t} on ${m.id} refused: a session of this Mac`)
            return false
    }
}

function listFor(client: net.Socket): PtyDaemonTerminalInfo[] {
    if (!remoteClients.has(client)) return [...hosted.values()].map(info)
    return [...hosted.values()].map((h) => (h.meta?.from ? info(h) : { ...info(h), hostOwn: true as const }))
}

function handle(client: net.Socket, m: ClientMessage): void {
    if (!allowedForRemote(client, m)) return
    if (m.t === 'spawn' && remoteClients.has(client)) m = { ...m, meta: { ...(cleanSessionMeta(m.meta) ?? {}), from: cleanSessionMeta(m.meta)?.from ?? 'another Mac' } }
    switch (m.t) {
        case 'spawn': {
            if (refusingNew) {
                send(client, { t: 'reply', rid: m.rid, ok: false, error: refusingNew })
                return
            }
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
            send(client, { t: 'reply', rid: m.rid, ok: true, terminals: listFor(client) })
            return
        case 'attach': {
            const h = hosted.get(m.id)
            if (!h) {
                send(client, { t: 'reply', rid: m.rid, ok: false, error: 'unknown_terminal' })
                return
            }
            // This client asks for what runs under the id now: what an earlier incarnation of it still owes this client
            // is not wanted any more (Orca: an attach detaches the earlier one — terminal-host-session-create.ts:68-70).
            for (const other of [...(clients.get(client) ?? [])]) if (other !== h && other.id === h.id) unsubscribe(other, client)
            // A fresh queue, held until `attached`: the snapshot below covers everything before it. One that ended
            // already still sends its exit — after the confirmation, like any other.
            const d = newDelivery(false)
            d.exit = h.exited
            subscribe(h, client, d)
            if (h.expectedBack) h.expectedBack[remoteClients.has(client) ? 'remote' : 'local'] = false
            // Parsed in order: the callback runs after everything written before it and before anything after.
            // A resize that came in while earlier output was still being parsed reaches the mirror in a write callback
            // of its own, queued behind this one: the snapshot would be at the old size while the pty is at the new
            // one (rendering invariant 2). Take it one turn later then, and drop from the queue what that snapshot now
            // holds — exactly what was queued before the later turn was asked for (invariant 6).
            let turns = 0
            const answer = (): void => {
                const damage = h.copy.damage()
                if (hosted.get(h.id) === h && !h.exited && (h.mirror.cols !== h.cols || h.mirror.rows !== h.rows) && turns++ < 3) {
                    const included = d.items.length
                    h.mirror.write('', () => {
                        const dropped = d.items.splice(0, included)
                        d.bytes -= dropped.reduce((n, item) => n + ('data' in item ? item.data.length : 0), 0)
                        if (d.pausing && d.bytes <= SESSION_LOW_WATER_BYTES) {
                            d.pausing = false
                            d.pausedSince = null
                            resumeFor(h, client)
                        }
                        answer()
                    })
                    return
                }
                send(client, {
                    t: 'reply',
                    rid: m.rid,
                    ok: true,
                    attach: {
                        gen: h.gen,
                        pid: h.pty.pid,
                        // An ended pty's screen becomes history under a new shell: without the alternate screen and the
                        // modes, as the app's disk copy (forDisk) and Orca's durable history
                        // (durable-history-replay-emulator.ts:22-23) — a program that ended in the alternate screen
                        // would leave the new shell there, with no scrollback.
                        snapshot: serializeTerminal(h.serializer, h.mirror, {
                            scrollback: PTY_DAEMON_SCROLLBACK,
                            ...(h.exited ? { excludeAltBuffer: true, excludeModes: true } : {})
                        }) + (h.exited ? '' : h.openEscape.text),
                        cols: h.mirror.cols,
                        rows: h.mirror.rows,
                        exited: h.exited,
                        title: h.title,
                        ...(h.remote ? { remote: h.remote } : {}),
                        ...(damage ? { damage } : {})
                    }
                })
            }
            h.mirror.write('', answer)
            return
        }
        case 'attached': {
            // The pty may be gone from the list already (another client killed or respawned the id): its queue for this
            // client is still there and still owes it the output and the exit (third review #2).
            const hostsOf = clients.get(client)
            const h = [...(hostsOf ?? [])].find(
                (x) => x.id === m.id && (m.gen === undefined || x.gen === m.gen) && x.clients.get(client)?.confirmed === false
            )
            const d = h?.clients.get(client)
            if (!h || !d) return
            d.confirmed = true
            flush(client)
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
            const applied = (): void => send(client, { t: 'size', id: h.id, gen: h.gen, cols: h.cols, rows: h.rows })
            if (h.exited || !isPtySize(m.cols, m.rows)) return applied()
            // Another Mac's pty while that Mac watches it: its size wins; this one waits until it leaves (decision 0024).
            if (h.meta?.from && !remoteClients.has(client) && remoteAttached(h)) {
                h.heldSize = { cols: m.cols, rows: m.rows }
                return applied()
            }
            applyResize(h, m.cols, m.rows)
            applied()
            // Another Mac that shows this Mac's own session draws it at the pty's size: it hears the new one in its place
            // in the output, after what was written for the old one.
            if (!h.meta?.from) {
                for (const [c, d] of h.clients) if (c !== client && remoteClients.has(c)) enqueue(h, c, d, { cols: h.cols, rows: h.rows })
            }
            return
        }
        case 'detach': {
            const h = current(m.id, m.gen)
            if (h) unsubscribe(h, client)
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
            unsubscribe(h, client)
            dispose(h)
            return
        }
        case 'handoff-check':
            void checkHandoff(client, m).then(
                (problem) => send(client, problem === null ? { t: 'reply', rid: m.rid, ok: true } : { t: 'reply', rid: m.rid, ok: false, error: problem })
            )
            return
        case 'handoff':
            void handOff(client).then((problem) => send(client, { t: 'reply', rid: m.rid, ok: false, error: problem }))
            return
        case 'shutdown': {
            shuttingDown = true
            log(m.keepForeign ? 'shutdown requested, keeping other Macs\' ptys' : 'shutdown requested')
            const foreign = (h: Hosted): boolean => Boolean(h.meta?.from) && !h.exited
            if (m.keepForeign && [...hosted.values()].some(foreign)) {
                // Another Mac still works in this daemon: end only the host app's own ptys and stay up for the rest.
                void endAll(foreign).then((ended) => {
                    shuttingDown = false
                    send(client, ended ? { t: 'reply', rid: m.rid, ok: true } : { t: 'reply', rid: m.rid, ok: false, error: `still running: ${ending.size}` })
                })
                return
            }
            // Answered once every pty has exited (or the kill deadline passed — `ok: false` then), so an app that quits
            // right after knows its shells are gone. The exit waits for the answer to be written, or a second at most.
            void endAll().then((ended) => {
                const exit = setTimeout(() => process.exit(0), 1_000)
                try {
                    const answer: DaemonMessage = ended
                        ? { t: 'reply', rid: m.rid, ok: true }
                        : { t: 'reply', rid: m.rid, ok: false, error: `still running: ${ending.size}` }
                    client.write(JSON.stringify(answer) + '\n', () => {
                        clearTimeout(exit)
                        process.exit(0)
                    })
                } catch {
                    process.exit(0)
                }
            })
            return
        }
    }
}

/** A line from a client: an object with a string `t`. Anything else is a broken peer. */
function isMessage(value: unknown): value is ClientMessage {
    return typeof value === 'object' && value !== null && typeof (value as { t?: unknown }).t === 'string'
}

function greeting(): DaemonMessage {
    return {
        t: 'hello',
        ok: true,
        protocol: PTY_DAEMON_PROTOCOL,
        pid: process.pid,
        generation,
        ...(appVersion ? { appVersion } : {}),
        features: [...PTY_DAEMON_FEATURES, ...(handoffNative ? [PTY_DAEMON_HANDOFF_FEATURE] : [])]
    }
}

/** What each connection received of a line that has not ended. */
const partialLines = new WeakMap<net.Socket, () => string>()

/** `goesOn`: a connection that was served before a handoff, from where it stood. */
function serve(client: net.Socket, goesOn?: Pick<HandoffClient, 'partialLine' | 'partialCharacter'>): void {
    let buffer = goesOn?.partialLine ?? ''
    // Bytes, as the limit says (S2): a string's length counts UTF-16 units, and 66 MB of Hangul is 22 M of them.
    let bufferBytes = Buffer.byteLength(buffer)
    let authed = goesOn !== undefined
    partialLines.set(client, () => buffer)
    const helloDeadline = setTimeout(() => {
        if (!authed) client.destroy()
    }, HELLO_DEADLINE_MS)
    client.once('close', () => clearTimeout(helloDeadline))
    const drop = (why: string): void => {
        log(`closing a client: ${why}`)
        client.destroy()
    }
    client.setEncoding('utf8')
    if (goesOn) givePartialCharacter(client, Buffer.from(goesOn.partialCharacter, 'base64'))
    client.on('data', (chunk: string) => {
        if (client.destroyed) return
        // No line ends in this chunk: only count it. Scanning and measuring the whole buffer on every chunk made a
        // 66 MB line cost minutes of CPU before the limit was reached (T414 S2).
        // Before hello a line is the hello, a few dozen bytes: a peer without the token is not let grow it (Orca reads
        // the hello within 64 KiB — native orca-terminal-host framing.rs:6).
        const limit = authed ? PTY_DAEMON_MAX_LINE_BYTES : PTY_DAEMON_MAX_HELLO_LINE_BYTES
        if (chunk.indexOf('\n') < 0) {
            bufferBytes += Buffer.byteLength(chunk)
            if (bufferBytes > limit) {
                buffer = ''
                drop('an over-long line')
                return
            }
            buffer += chunk
            return
        }
        // The line this chunk ends is counted before it is handled: the bytes before its newline can take it over
        // the limit too, and it was parsed whole (second review #7).
        if (bufferBytes + Buffer.byteLength(chunk.slice(0, chunk.indexOf('\n'))) > limit) {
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
                const hello = m.t === 'hello' ? m : null
                const ok = hello !== null && hello.token === ownToken && hello.protocol === PTY_DAEMON_PROTOCOL
                send(client, ok ? greeting() : {
                    t: 'hello',
                    ok,
                    protocol: PTY_DAEMON_PROTOCOL,
                    pid: process.pid,
                    generation,
                    error: hello !== null && hello.protocol !== PTY_DAEMON_PROTOCOL ? 'protocol' : 'token'
                })
                if (!ok) {
                    client.end()
                    return
                }
                authed = true
                if (hello?.peer === 'remote') {
                    remoteClients.add(client)
                    log(`another Mac connected (${remoteClients.size} connected)`)
                }
                clients.set(client, new Set())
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
        if (bufferBytes > (authed ? PTY_DAEMON_MAX_LINE_BYTES : PTY_DAEMON_MAX_HELLO_LINE_BYTES)) drop('an over-long line')
    })
    client.on('drain', () => flush(client))
    const forget = (): void => {
        for (const h of [...(clients.get(client) ?? []), ...hosted.values()]) unsubscribe(h, client)
        clients.delete(client)
        if (remoteClients.delete(client)) log(`another Mac disconnected (${remoteClients.size} connected)`)
        idleSince = Date.now()
    }
    client.on('close', forget)
    client.on('error', () => client.destroy())
}

/**
 * This daemon's token (Orca daemon-server.ts:108 — a new one per daemon, written once the socket is ours:
 * daemon-endpoint-lifecycle.ts:77). Clients only read it.
 */
let ownToken = randomBytes(32).toString('hex')
let tokenPublished = false

function publishToken(): void {
    writePrivate(`${dir}/token`, ownToken + '\n')
    tokenPublished = true
}

function tokenFileHolds(): string | null {
    try {
        return fs.readFileSync(`${dir}/token`, 'utf8').trim()
    } catch {
        return null
    }
}

/** Ours only (Orca unlinkOwnedDaemonTokenFile): a daemon that took the socket since keeps its own. */
function unpublishOwned(): void {
    if (!tokenPublished) return
    try {
        if (tokenFileHolds() === ownToken) fs.unlinkSync(`${dir}/token`)
    } catch { /* gone */ }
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
/**
 * Put this daemon's socket at the shared name. An exclusive link first — it never displaces a daemon that serves. A
 * name that is taken is replaced only once proven dead (nothing accepts), still the same entry, and dead again just
 * before: then one rename, so the name is never missing on the way (Orca src/main/daemon/AGENTS.md — «rename, never
 * unlink-then-link»; 04039cd, MIT, Copyright (c) 2026 Lovecast Inc., behaviour only).
 */
/** How often a daemon whose socket could not be made again tries once more. */
const REPUBLISH_RETRY_MS = 10_000

/**
 * Why this daemon takes no new terminal (Orca daemon-terminal-admission.ts:83-85): its socket name is another daemon's
 * now, or it went away and could not be made again. The terminals it has go on either way.
 */
let refusingNew: string | null = null

async function publish(privatePath: string): Promise<'published' | 'taken'> {
    const ours = inode(privatePath)
    for (let attempt = 0; attempt < 5; attempt++) {
        try {
            fs.linkSync(privatePath, socketPath)
            return inode(socketPath) === ours ? 'published' : 'taken'
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
        }
        const seen = inode(socketPath)
        if ((await probe()) !== 'dead') return 'taken'
        if (seen === null || inode(socketPath) !== seen) continue
        if ((await probe()) !== 'dead') return 'taken'
        try {
            fs.renameSync(privatePath, socketPath)
        } catch (e) {
            log(`rename onto ${socketPath} failed: ${String(e)}`)
            return 'taken'
        }
        return inode(socketPath) === ours ? 'published' : 'taken'
    }
    return 'taken'
}

/** Replaced whole (rename), 0600 — a reader never sees half a file. */
function writePrivate(file: string, content: string): void {
    const temp = `${file}.${process.pid}.tmp`
    fs.writeFileSync(temp, content, { mode: 0o600 })
    fs.renameSync(temp, file)
}

/**
 * Listen under a private name. At start a failure ends the daemon (it holds nothing yet); listening again under a name
 * that went away rejects instead — the shells here must not end because a folder was emptied (QA-06).
 */
function listenPrivately(privatePath: string, onFailure: 'exit' | 'reject'): Promise<net.Server> {
    try {
        fs.unlinkSync(privatePath)
    } catch { /* not there */ }
    const server = net.createServer((client) => serve(client))
    const umask = process.umask(0o177)
    return new Promise<net.Server>((resolve, reject) => {
        server.once('error', (e) => {
            process.umask(umask)
            log(`listen failed: ${String(e)}`)
            if (onFailure === 'exit') process.exit(1)
            server.close()
            reject(e)
        })
        server.listen(privatePath, () => {
            process.umask(umask)
            try {
                fs.chmodSync(privatePath, 0o600)
            } catch { /* listen made it 0600 already */ }
            resolve(server)
        })
    })
}

/**
 * The folders this daemon's files live in went away (macOS empties $TMPDIR; a person tidies user data): made again,
 * private — their parents only, never a path above them that is gone too. checkSocketFolder refuses one that is not ours.
 */
function restoreFolders(): void {
    for (const folder of new Set([dir!, path.dirname(socketPath!)])) {
        if (fs.existsSync(folder) || !fs.existsSync(path.dirname(folder))) continue
        try {
            fs.mkdirSync(folder, { mode: 0o700 })
            log(`folder ${folder} was gone; made again`)
        } catch (e) {
            log(`folder ${folder} could not be made again: ${String(e)}`)
        }
    }
    checkSocketFolder(socketPath!)
}

/** Link the private listener to the shared name; the private name goes either way. */
async function publishFrom(privatePath: string): Promise<'published' | 'taken'> {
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
    return outcome
}

/** Apps that were attached come back within this after a handoff; past it they count as gone. */
const EXPECT_BACK_MS = 15_000
/** How long a handoff may take to get everything read out of this process before it is given up. */
const SETTLE_LIMIT_MS = 2_000
/** Of that, how long it waits for clients to take what is already on their sockets. */
const OUTGOING_WAIT_MS = 150
/** Of that, how long it waits for a client that is attaching to a terminal to have it. */
const ATTACHING_WAIT_MS = 300
/** A passed check counts this long. */
const CHECK_VALID_MS = 5 * 60_000

let shuttingDown = false
/** The daemon's listener, and the shared name's file it made: null while the name is not ours. */
let server: net.Server | null = null
let ownedInode: number | null = null
let retiring = false
let republishing = false
let startedAtMs = Math.round(Date.now() - process.uptime() * 1000)

let handoffBusy = false
/** What each connection's last check passed for: another app's check must not decide what this one's handoff starts. */
const checked = new WeakMap<net.Socket, { target: HandoffTarget; print: string; at: number }>()
/** States this daemon could not remove yet: terminal text is in them. */
const statesLeft = new Set<string>()

function discardState(file: string): void {
    const problem = removeState(file)
    if (!problem) statesLeft.delete(file)
    else if (!statesLeft.has(file)) {
        statesLeft.add(file)
        log(problem)
    }
}

/** Why this daemon cannot be handed over just now, whatever the new code is. */
function handoffBlocked(): string | null {
    if (!handoffNative) return 'this build cannot hand over'
    if (shuttingDown) return 'shutting down'
    if (!server || retiring || republishing || refusingNew || inode(socketPath) !== ownedInode) return 'the socket is not this daemon\'s now'
    return null
}

/** What keeps a connection from crossing as it is: nothing of it may be only in this process's memory. */
function unrestOf(client: net.Socket): 'closed' | 'sending' | 'attaching' | null {
    if (descriptorOf(client) === null) return 'closed'
    if (client.writableLength > 0 || client.readableLength > 0) return 'sending'
    let unrest: 'sending' | null = null
    for (const h of clients.get(client) ?? []) {
        const d = h.clients.get(client)
        if (!d) continue
        if (!d.confirmed) return 'attaching'
        if (h.exited || d.exit || d.items.length > 0 || d.dropped > 0 || d.pausing) unrest = 'sending'
    }
    return unrest
}

function saveClient(client: net.Socket, held: Hosted[]): HandoffClient {
    return {
        fd: descriptorOf(client)!,
        remote: remoteClients.has(client),
        partialLine: partialLines.get(client)!(),
        partialCharacter: partialCharacterOf(client).toString('base64'),
        ptys: held.flatMap((h, at) => (h.clients.has(client) ? [at] : []))
    }
}

/** Before anything is read again: what a terminal prints from here on is this connection's too. */
function restoreClient(value: unknown, held: Array<Hosted | null>, ptys: HandoffPty[]): boolean {
    const from = readClient(value, ptys.length)
    if (!from) {
        const fd = (value as { fd?: unknown } | null)?.fd
        log('a connection could not be taken over: it is closed')
        if (Number.isInteger(fd) && (fd as number) > 2) fs.closeSync(fd as number)
        return false
    }
    const client = new net.Socket({ fd: from.fd, readable: true, writable: true })
    serve(client, from)
    clients.set(client, new Set())
    if (from.remote) remoteClients.add(client)
    // What this code can do and which it is; a client from before this message passes over it.
    send(client, greeting())
    for (const at of from.ptys) {
        const h = held[at]
        if (h) subscribe(h, client, newDelivery(true))
        else gone(client, ptys[at].id, ptys[at].gen)
    }
    return true
}

function saveHosted(h: Hosted, live: boolean, crossing: ReadonlySet<net.Socket> = new Set()): HandoffPty {
    const where: Pick<HandoffPty, 'terminal' | 'fd'> =
        !live || h.exited ? { terminal: 'absent', fd: null } : h.pty.terminalClosed ? { terminal: 'closed', fd: null } : { terminal: 'open', fd: h.pty.fd }
    const away = [...h.clients.keys()].filter((c) => !crossing.has(c))
    return {
        id: h.id,
        gen: h.gen,
        pid: h.pty.pid,
        ...where,
        cols: h.cols,
        rows: h.rows,
        history: h.gone ? '' : serializeTerminal(h.serializer, h.mirror, { scrollback: PTY_DAEMON_SCROLLBACK }),
        openEscape: h.openEscape.text,
        damage: h.gone ? null : h.copy.damage(),
        partialCharacter: h.pty.partialCharacter().toString('base64'),
        pendingInput: h.exited ? '' : h.pty.pendingInput().toString('base64'),
        title: h.title,
        remote: h.remote,
        remoteCarry: h.remoteScanner.pending,
        guard: h.guard.state(),
        ...(h.meta ? { meta: h.meta } : {}),
        heldSize: h.heldSize,
        localAway: Boolean(h.expectedBack?.local) || away.some((c) => !remoteClients.has(c)),
        remoteAway: Boolean(h.expectedBack?.remote) || away.some((c) => remoteClients.has(c)),
        exited: h.exited,
        tombstone: tombstones.includes(h),
        ending: ending.has(h)
    }
}

function saveState(ptys: HandoffPty[], clients: HandoffClient[], listener: net.Server, stoppedAt: number): HandoffState {
    return {
        version: HANDOFF_STATE_VERSION,
        protocol: PTY_DAEMON_PROTOCOL,
        generation,
        token: ownToken,
        startedAtMs,
        listenFd: (listener as unknown as { _handle: { fd: number } })._handle.fd,
        stoppedAt,
        ptys,
        clients
    }
}

/** Everything written to the mirror so far is parsed. */
function parsed(mirror: Terminal): Promise<void> {
    return new Promise((resolve) => mirror.write('', resolve))
}

function restoreHosted(from: HandoffPty): Hosted {
    const { terminal, copy, serializer } = newMirror(from.cols, from.rows)
    const pty = from.terminal === 'absent' ? absentPty(from.pid) : adoptPty(from.pid, from.fd, Buffer.from(from.partialCharacter, 'base64'))
    const h: Hosted = {
        id: from.id,
        gen: from.gen,
        pty,
        mirror: terminal,
        copy,
        serializer,
        openEscape: new OpenEscape(from.openEscape),
        guard: new ScreenWipeGuard(from.rows, Date.now, from.guard),
        guardTimer: null,
        cols: from.cols,
        rows: from.rows,
        exited: from.exited,
        clients: new Map(),
        title: from.title,
        remoteScanner: new RemoteStateScanner(from.remoteCarry),
        remote: from.remote,
        mirrorPending: 0,
        pausedFor: new Set(),
        exitHeard: false,
        gone: from.ending,
        meta: from.meta,
        heldSize: from.heldSize,
        expectedBack: from.tombstone || from.ending ? null : { until: Date.now() + EXPECT_BACK_MS, local: from.localAway, remote: from.remoteAway }
    }
    if (from.ending) {
        terminal.dispose()
        ending.add(h)
    } else {
        hosted.set(h.id, h)
        if (from.tombstone) tombstones.push(h)
        terminal.write(from.history + from.openEscape, () => copy.restored(from.damage))
    }
    wire(h)
    const input = Buffer.from(from.pendingInput, 'base64')
    if (input.length > 0) pty.write(input)
    if (h.guard.holding) h.guardTimer = setTimeout(() => releaseHeld(h), SCREEN_WIPE_HOLD_MS)
    return h
}

/** Only the ptys: one that cannot be restored must not take the others with it. */
function restorePtys(state: HandoffState): Array<Hosted | null> {
    handoffNative!.keepExitStatus()
    return state.ptys.map((from) => {
        try {
            return restoreHosted(from)
        } catch (e) {
            log(`${from.id} pid ${from.pid} could not be taken over: ${(e as Error)?.stack ?? String(e)}`)
            return null
        }
    })
}

/** The terminals first: input they had not taken yet goes in before what waits on a connection. Nothing may wait in here. */
function restoreAll(state: HandoffState): { terminals: number; connections: number } {
    handoffNative!.closeOnExec(descriptorsIn(state))
    const held = restorePtys(state)
    let connections = 0
    for (const client of Array.isArray(state.clients) ? state.clients : []) {
        try {
            if (restoreClient(client, held, state.ptys)) connections++
        } catch (e) {
            log(`a connection could not be taken over: ${(e as Error)?.stack ?? String(e)}`)
        }
    }
    return { terminals: held.filter((h) => h !== null).length, connections }
}

class NewBuildChanged extends Error {
    constructor() {
        super('the new build changed after its check')
    }
}

/** Replaces this process with the new build. Returns only when that did not happen, with the errno. */
function become(target: HandoffTarget, variable: string, file: string, state: HandoffState, print?: string): number {
    writeState(file, state)
    // Last thing before the exec: writing out many terminals takes long enough for another update to land.
    if (print !== undefined && targetPrint(target) !== print) throw new NewBuildChanged()
    return handoffNative!.replaceProcess(
        target.execPath,
        [target.execPath, target.entry],
        environmentFor(target, variable, file),
        descriptorsIn(state),
        // Before the new code has its handlers either would end it, and every shell with it (surviveHangup.ts: Node
        // leaves a gap in this).
        [os.constants.signals.SIGHUP, os.constants.signals.SIGUSR1]
    )
}

/** Runs the new code on a copy of what this daemon holds. Null when it could take over. Nothing here stops meanwhile. */
async function checkHandoff(client: net.Socket, m: { execPath: string; entry: string; appVersion: string }): Promise<string | null> {
    const blocked = handoffBlocked()
    if (blocked) return blocked
    if (!isHandoffTarget(m)) return 'not a build to hand over to'
    if (handoffBusy) return 'busy'
    handoffBusy = true
    checked.delete(client)
    const file = stateFile(dir, true)
    try {
        const target: HandoffTarget = { execPath: m.execPath, entry: m.entry, appVersion: m.appVersion }
        const print = targetPrint(target)
        const ptys: HandoffPty[] = []
        for (const h of [...hosted.values()]) {
            // One at a time, so the terminals go on between two of them.
            await parsed(h.mirror)
            if (hosted.get(h.id) === h) ptys.push(saveHosted(h, false))
        }
        writeState(file, saveState(ptys, [], server!, Date.now()))
        const from = Date.now()
        const problem = await rehearse(target, file)
        log(`handoff to ${target.appVersion}: rehearsal ${problem ?? 'passed'} in ${Date.now() - from}ms with ${ptys.length} terminals`)
        if (problem === null) checked.set(client, { target, print, at: Date.now() })
        return problem
    } catch (e) {
        log(`handoff check failed: ${(e as Error)?.stack ?? String(e)}`)
        return `check failed: ${(e as Error)?.message ?? String(e)}`
    } finally {
        handoffBusy = false
        discardState(file)
    }
}

/**
 * Stops reading the ptys and waits until nothing about them is only on its way through this process. When it answers
 * null the caller must exec in the same turn: anything awaited in between can bring new output.
 */
async function settle(limit: number, leaving?: net.Socket): Promise<string | null> {
    const until = Date.now() + limit
    const outgoingUntil = Date.now() + OUTGOING_WAIT_MS
    const attachingUntil = Date.now() + ATTACHING_WAIT_MS
    const waitsFor = (client: net.Socket): boolean => {
        const unrest = client === leaving ? (client.writableLength > 0 ? 'sending' : null) : unrestOf(client)
        return (unrest === 'sending' && Date.now() < outgoingUntil) || (unrest === 'attaching' && Date.now() < attachingUntil)
    }
    for (;;) {
        let busy = false
        for (const h of [...hosted.values(), ...ending]) {
            // Also what an ended one printed last: its record crosses with its last screen.
            if (!h.gone && h.mirrorPending > 0) busy = true
            if (h.exited) continue
            // Its last output is still to be read, and only node-pty knows how it ended.
            if (h.pty.settling) {
                h.pty.thaw()
                busy = true
            } else if (h.pty.freeze()) busy = true
            if (!h.gone && (h.mirror.cols !== h.cols || h.mirror.rows !== h.rows)) busy = true
        }
        if ([...clients.keys()].some(waitsFor)) busy = true
        if (!busy) return null
        if (Date.now() > until) return 'the terminals did not come to rest'
        await Promise.all([...hosted.values()].map((h) => parsed(h.mirror)))
        await new Promise((resolve) => setTimeout(resolve, 1))
    }
}

/** Answers only when the handoff did not happen: why, with everything running as before. */
async function handOff(client: net.Socket): Promise<string> {
    const passed = checked.get(client)
    if (handoffBusy) return 'busy'
    if (!passed || Date.now() - passed.at > CHECK_VALID_MS) return 'not checked'
    handoffBusy = true
    checked.delete(client)
    const file = stateFile(dir, false)
    const stoppedAt = Date.now()
    try {
        const restless = await settle(SETTLE_LIMIT_MS, client)
        if (restless) return restless
        // From here to the exec nothing is waited for, so no connection is read: what comes stays in the kernel for the new code.
        const blocked = handoffBlocked()
        if (blocked) return blocked
        if (targetPrint(passed.target) !== passed.print) throw new NewBuildChanged()
        const held = [...hosted.values(), ...ending]
        // The one that asked learns from its connection's end that it happened.
        const crossing = new Set([...clients.keys()].filter((c) => c !== client && unrestOf(c) === null))
        const ptys = held.map((h) => saveHosted(h, true, crossing))
        const connections = [...crossing].map((c) => saveClient(c, held))
        log(`handoff to ${passed.target.appVersion}: ${ptys.length} terminals and ${connections.length} of ${clients.size - 1} connections, stopped for ${Date.now() - stoppedAt}ms so far`)
        const errno = become(passed.target, HANDOFF_ENV, file, saveState(ptys, connections, server!, stoppedAt), passed.print)
        return `the new build could not be started (errno ${errno})`
    } catch (e) {
        if (e instanceof NewBuildChanged) return e.message
        log(`handoff failed: ${(e as Error)?.stack ?? String(e)}`)
        return `handoff failed: ${(e as Error)?.message ?? String(e)}`
    } finally {
        for (const h of [...hosted.values(), ...ending]) h.pty.thaw()
        handoffBusy = false
        discardState(file)
        log(`handoff did not happen; reading again after ${Date.now() - stoppedAt}ms`)
    }
}

const REHEARSAL_ID = 'handoff-rehearsal'
const REHEARSAL_EXIT_CODE = 42
const REHEARSAL_STEP_MS = 10_000

/**
 * The new code, on trial beside the daemon that runs: it restores a copy of the daemon's state, opens a shell, a listener
 * and a connection of its own, execs itself by the same steps as a handoff, and must find all three working on the other
 * side.
 */
async function rehearseHere(file: string): Promise<void> {
    process.on('uncaughtException', (e) => {
        log(`rehearsal: ${e?.stack ?? String(e)}`)
        process.exit(REHEARSAL_EXIT.failed)
    })
    const state = takeState(file, removeState)
    const problem = stateProblem(state, PTY_DAEMON_PROTOCOL)
    if (problem || !handoffNative) {
        log(`rehearsal: ${problem ?? 'no native calls to hand over with'}`)
        process.exit(REHEARSAL_EXIT.notUnderstood)
    }
    generation = state.generation
    ownToken = state.token
    startedAtMs = state.startedAtMs
    const restored = restoreAll(state)
    if (restored.terminals !== state.ptys.length) throw new Error('not every terminal could be restored')
    if (restored.connections !== state.clients.length) throw new Error('not every connection could be restored')
    await Promise.all([...hosted.values()].map((h) => parsed(h.mirror)))
    for (const from of state.ptys) {
        const h = hosted.get(from.id)
        if (!h && !from.ending) throw new Error(`${from.id} is missing`)
        if (h && from.history && !serializeTerminal(h.serializer, h.mirror, { scrollback: PTY_DAEMON_SCROLLBACK })) throw new Error(`${from.id} lost its history`)
    }
    if (state.rehearsal) return finishRehearsal(state, state.rehearsal)

    const socket = path.join(path.dirname(socketPath), privateSocketName(process.pid, path.basename(socketPath)))
    const listener = await listenPrivately(socket, 'reject')
    const nobody = new net.Socket()
    spawnPty(nobody, {
        t: 'spawn',
        rid: 0,
        id: REHEARSAL_ID,
        file: '/bin/sh',
        args: ['-c', `while read x; do [ "$x" = end ] && exit ${REHEARSAL_EXIT_CODE}; echo "heard $x"; done`],
        cwd: '/',
        cols: 80,
        rows: 24,
        env: { PATH: '/usr/bin:/bin' }
    })
    hosted.get(REHEARSAL_ID)!.clients.clear()
    const peer = net.connect(socket)
    const problemThere = await talkToRehearsal(peer, 'before', { hello: true, end: false })
    if (problemThere) throw new Error(problemThere)
    const restless = await settle(SETTLE_LIMIT_MS)
    if (restless) throw new Error(restless)
    const held = [...hosted.values()]
    const connections = [...clients.keys()].filter((c) => unrestOf(c) === null).map((c) => saveClient(c, held))
    const peerFd = descriptorOf(peer)
    if (connections.length !== 1 || peerFd === null) throw new Error('its own connection was not at rest')
    const ptys = held.map((h) => saveHosted(h, h.id === REHEARSAL_ID))
    const again = { ...saveState(ptys, connections, listener, Date.now()), rehearsal: { socket, peerFd } }
    const target = { execPath: process.execPath, entry: process.argv[1], appVersion }
    throw new Error(`exec: errno ${become(target, REHEARSE_ENV, file, again)}`)
}

/** Says `word` to the rehearsal's shell over `socket` and waits for its answer; what went wrong, or ''. */
function talkToRehearsal(socket: net.Socket, word: string, { hello, end }: { hello: boolean; end: boolean }): Promise<string> {
    return new Promise((resolve) => {
        let text = ''
        let buffer = ''
        let ended = false
        const say = (m: ClientMessage): void => {
            socket.write(JSON.stringify(m) + '\n')
        }
        const done = (why: string): void => {
            clearTimeout(timer)
            socket.removeAllListeners('data')
            resolve(why)
        }
        const timer = setTimeout(() => done(`no answer to «${word}»; saw ${JSON.stringify(text.slice(-200))}`), REHEARSAL_STEP_MS)
        socket.on('error', (e) => done(String(e)))
        socket.setEncoding('utf8')
        socket.on('data', (chunk) => {
            buffer = takeLines(buffer + chunk, (line) => {
                const m = JSON.parse(line) as DaemonMessage
                if (m.t === 'hello') {
                    if (!m.ok) return done(`hello refused: ${m.error}`)
                    // One that crossed is attached already, and must be without asking.
                    if (hello) say({ t: 'attach', rid: 1, id: REHEARSAL_ID })
                } else if (m.t === 'reply') {
                    if (!m.ok) return done(m.error)
                    say({ t: 'attached', id: REHEARSAL_ID })
                    say({ t: 'input', id: REHEARSAL_ID, data: `${word}\r` })
                } else if (m.t === 'output') {
                    text += m.data
                    if (!text.includes(`heard ${word}`) || ended) return
                    if (!end) return done('')
                    ended = true
                    say({ t: 'input', id: REHEARSAL_ID, data: 'end\r' })
                } else if (m.t === 'exit') done(m.exitCode === REHEARSAL_EXIT_CODE && ended ? '' : `ended with ${m.exitCode}`)
            })
        })
        if (hello) say({ t: 'hello', token: ownToken, protocol: PTY_DAEMON_PROTOCOL })
        else say({ t: 'input', id: REHEARSAL_ID, data: `${word}\r` })
    })
}

async function finishRehearsal(state: HandoffState, { socket, peerFd }: NonNullable<HandoffState['rehearsal']>): Promise<void> {
    await listenOn(state.listenFd)
    const kept = await talkToRehearsal(new net.Socket({ fd: peerFd, readable: true, writable: true }), 'kept', { hello: false, end: false })
    if (kept) throw new Error(`the connection did not come across: ${kept}`)
    const seen = await talkToRehearsal(net.connect(socket), 'hello', { hello: true, end: true })
    fs.rmSync(socket, { force: true })
    if (seen) throw new Error(`the shell did not come across: ${seen}`)
    process.exit(REHEARSAL_EXIT.passed)
}

/** The listener that was there before the exec: connections made meanwhile wait in it. */
function listenOn(fd: number): Promise<net.Server> {
    const taken = net.createServer((client) => serve(client))
    return new Promise((resolve, reject) => {
        taken.once('error', reject)
        taken.listen({ fd }, () => {
            taken.removeListener('error', reject)
            taken.on('error', (e) => log(`listener: ${String(e)}`))
            resolve(taken)
        })
    })
}

/** The daemon goes on in this code: same process, same ptys, same address. */
async function takeOver(file: string): Promise<void> {
    const state = takeState(file, discardState)
    const problem = stateProblem(state, PTY_DAEMON_PROTOCOL)
    if (problem) log(`taking over anyway: ${problem}`)
    generation = state.generation
    ownToken = state.token
    startedAtMs = state.startedAtMs
    tokenPublished = true
    const restored = restoreAll(state)
    try {
        server = await listenOn(state.listenFd)
        ownedInode = inode(socketPath)
    } catch (e) {
        // The name is there and nobody answers on it: gone, it is listened under again.
        log(`the listener could not be taken over: ${String(e)}`)
        const left = removeState(socketPath)
        if (left) log(left)
    }
    log(`took over as ${appVersion || 'unknown version'}: ${restored.terminals} of ${state.ptys.length} terminals and ${restored.connections} connections, stopped for ${Date.now() - state.stoppedAt}ms`)
}

/** After EXPECT_BACK_MS the apps that did not come back count as gone. */
function stopExpecting(): void {
    for (const h of [...hosted.values()]) {
        if (!h.expectedBack || Date.now() < h.expectedBack.until) continue
        h.expectedBack = null
        applyHeldSize(h)
        settleExited(h)
    }
}

/** Listen and take the shared name, as the daemon that starts here. */
async function startListening(privatePath: string): Promise<void> {
    try {
        checkSocketFolder(socketPath)
        fs.mkdirSync(path.dirname(socketPath), { recursive: true, mode: 0o700 })
        checkSocketFolder(socketPath)
    } catch (e) {
        log(String(e))
        process.exit(3)
    }
    if ((await probe()) !== 'dead' && inode(socketPath) !== null) {
        log('another daemon serves this socket (or it cannot be told); exiting')
        process.exit(0)
    }
    removeLeftoverStates(dir)
    try {
        fs.unlinkSync(privatePath)
    } catch { /* not there */ }
    server = await listenPrivately(privatePath, 'exit')
    const outcome = await publishFrom(privatePath)
    if (outcome === 'taken') {
        log('another daemon took this socket first; exiting')
        server.close()
        process.exit(0)
    }
    ownedInode = inode(socketPath)
}

async function main(): Promise<void> {
    const handoffFile = process.env[HANDOFF_ENV]
    const rehearsalFile = process.env[REHEARSE_ENV]
    delete process.env[HANDOFF_ENV]
    delete process.env[REHEARSE_ENV]
    if (!dir || !socketPath) {
        log('CLIMANAGER_PTY_DAEMON_DIR / _SOCKET not set')
        process.exit(2)
    }
    if (rehearsalFile) {
        await rehearseHere(rehearsalFile).catch((e) => {
            log(`rehearsal failed: ${(e as Error)?.stack ?? String(e)}`)
            process.exit(REHEARSAL_EXIT.failed)
        })
        return
    }
    // A terminal's session must not end because the app's session (or its login window) went away.
    process.on('SIGHUP', () => log('SIGHUP ignored'))
    // An app that finds this daemon running but its socket name gone asks it to listen again now, not on its next
    // one-second look (QA-02 race). Until the watcher exists it does nothing — never the default «terminate».
    let relistenNow: () => void = () => undefined
    process.on('SIGUSR1', () => relistenNow())
    process.on('SIGTERM', () => {
        log('SIGTERM: ending every terminal')
        for (const h of [...hosted.values()]) dispose(h)
        process.exit(0)
    })
    // One bad message must not end every session this process holds.
    process.on('uncaughtException', (e) => log(`uncaught: ${e?.stack ?? String(e)}`))
    // Next to the shared name (link() stays on one file system) and no longer than it: macOS caps a socket path at 103 bytes.
    const privatePath = path.join(path.dirname(socketPath), privateSocketName(process.pid, path.basename(socketPath)))
    if (handoffFile) {
        await takeOver(handoffFile).catch((e) => {
            // Without the state there is no telling whose descriptor is whose: the app starts a daemon that works.
            log(`could not take over: ${(e as Error)?.stack ?? String(e)}`)
            process.exit(1)
        })
    } else {
        handoffNative?.keepExitStatus()
        await startListening(privatePath)
    }
    /**
     * The name went away (a cleaner, a person tidying the folder, macOS emptying $TMPDIR): nothing else puts it back,
     * and the shells here would be out of every app's reach — so listen again under it. A name another daemon now
     * holds is Orca's «ownership lost» (daemon-endpoint-ownership.ts:212-226): retire once the terminals end.
     */
    let republishFailedAt = 0
    relistenNow = () => {
        log('asked to listen again now')
        republishFailedAt = 0
        void watchSocket()
    }
    const watchSocket = async (): Promise<void> => {
        if (retiring || republishing) return
        // Once it failed, try again now and then — not every second into the log.
        if (republishFailedAt !== 0 && Date.now() - republishFailedAt < REPUBLISH_RETRY_MS) return
        const now = inode(socketPath)
        if (now !== null && now === ownedInode) return
        if (now !== null) {
            retiring = true
            refusingNew = 'another terminal host serves this socket now'
            log('another daemon holds the socket now; ending once the terminals here end')
            return
        }
        republishing = true
        try {
            restoreFolders()
            const next = await listenPrivately(privatePath, 'reject')
            if ((await publishFrom(privatePath)) === 'published') {
                server?.close()
                server = next
                ownedInode = inode(socketPath)
                republishFailedAt = 0
                refusingNew = null
                log('socket was gone; listening under it again')
            } else {
                next.close()
                retiring = true
                refusingNew = 'another terminal host serves this socket now'
                log('socket was gone and another daemon took it; ending once the terminals here end')
            }
        } catch (e) {
            // Never an exit (Orca daemon-server-lifecycle.ts:47-52): the terminals here go on; only new ones are refused.
            republishFailedAt = Date.now()
            refusingNew = 'the terminal host lost its socket'
            log(`could not listen again (the terminals here go on): ${String(e)}`)
        } finally {
            republishing = false
        }
    }
    // The identity first: a client that reads daemon.pid (Orca's pid and generation) checks it before taking a live
    // pid for this daemon (a recycled pid, another protocol's daemon).
    const writeIdentity = (): void => {
        writePrivate(`${dir}/daemon.identity`, JSON.stringify({ pid: process.pid, protocol: PTY_DAEMON_PROTOCOL, startedAtMs, relisten: 'SIGUSR1', ...(appVersion ? { appVersion } : {}) }) + '\n')
        writePrivate(`${dir}/daemon.pid`, `${process.pid}\n${generation}\n`)
    }
    // Whose code runs is all that changed in it, and the terminals must be served either way.
    let identityStale = false
    try {
        writeIdentity()
    } catch (e) {
        if (!handoffFile) throw e
        identityStale = true
        log(`daemon.identity still names the version before: ${String(e)}`)
    }
    if (!handoffFile) publishToken()
    process.on('exit', unpublishOwned)
    log(`listening ${socketPath} pid ${process.pid} protocol ${PTY_DAEMON_PROTOCOL} generation ${generation}`)
    setInterval(() => {
        // A pty a client has kept paused for STALL_MS, taking nothing from its queue for PROGRESS_MS, goes keep-tail:
        // it reads again and the client is sent a tail and a gap when it reads. Nothing is closed and nothing ends.
        const now = Date.now()
        for (const [client, hostsOf] of clients) {
            for (const h of hostsOf) {
                const d = h.clients.get(client)
                if (!d || !d.pausing || d.pausedSince === null) continue
                if (now - d.pausedSince < STALL_MS || now - d.lastTaken < PROGRESS_MS) continue
                log(`client stalled on ${h.id} for ${now - d.pausedSince}ms; keeping a tail`)
                d.keepTail = true
                trimToTail(d)
                d.pausing = false
                d.pausedSince = null
                resumeFor(h, client)
            }
        }
        // An exited pty does not keep the daemon up (G11): with no app to tell, its exit has no one to reach, and the
        // next app starts that session anew as it would without the daemon.
        // Deleted by hand while this daemon serves: put back, or no app could reach its terminals again.
        const pidGone = !fs.existsSync(`${dir}/daemon.pid`)
        if ((pidGone || identityStale) && !retiring) {
            try {
                restoreFolders()
                writeIdentity()
                identityStale = false
            } catch (e) {
                if (pidGone) log(`daemon.pid could not be written again: ${String(e)}`)
            }
        }
        if (!handoffBusy) for (const file of [...statesLeft]) discardState(file)
        if (tokenFileHolds() === null) {
            try {
                publishToken()
            } catch (e) {
                log(`token could not be written again: ${String(e)}`)
            }
        }
        void watchSocket()
        stopExpecting()
        if (retiring && ![...hosted.values()].some((h) => !h.exited)) {
            log('retired: the socket is another daemon\'s and no terminal runs here; exiting')
            process.exit(0)
        }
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
