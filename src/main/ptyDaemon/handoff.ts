import fs from 'fs'
import path from 'path'
import { spawn } from 'child_process'
import type { Terminal } from '@xterm/headless'
import type { CopyDamage } from '../../shared/terminalCopy'
import type { ScreenWipeGuardState } from '../screenWipeGuard'
import type { PtyDaemonExited, PtyDaemonRemoteState, PtyDaemonSessionMeta } from './protocol'

/**
 * Handing this daemon's ptys to newer code (decision 0023, stage 2): the process execs the new build in place, so the
 * shells keep their parent and their terminals. What only memory held crosses in a private file.
 */

/** Bump when a field changes meaning or a new one is needed to restore: code that does not know the number refuses. */
export const HANDOFF_STATE_VERSION = 1

export const HANDOFF_ENV = 'CLIMANAGER_PTY_DAEMON_HANDOFF'
export const REHEARSE_ENV = 'CLIMANAGER_PTY_DAEMON_REHEARSE'

export interface HandoffPty {
    id: string
    gen: string
    pid: number
    /**
     * `open`: `fd` is its terminal. `closed`: the program runs on with its terminal closed. `absent`: nothing of it is
     * here — it ended, or this is a rehearsal's copy.
     */
    terminal: 'open' | 'closed' | 'absent'
    fd: number | null
    cols: number
    rows: number
    history: string
    /** Output already in `history`'s terminal as the start of an escape sequence whose rest has not come. */
    openEscape: string
    /** What `history` may have wrong (terminalCopy): an app that attaches later has to know. */
    damage: CopyDamage | null
    /** Base64: bytes read and not yet a character, and input the program has not taken. */
    partialCharacter: string
    pendingInput: string
    title: string | null
    remote: PtyDaemonRemoteState | null
    remoteCarry: string
    guard: ScreenWipeGuardState
    meta?: PtyDaemonSessionMeta
    heldSize: { cols: number; rows: number } | null
    /** An app was attached whose connection does not cross, one on this Mac: the program's end waits for it to come back. */
    localAway: boolean
    /** Or one on another Mac: its size stands meanwhile too. */
    remoteAway: boolean
    exited: PtyDaemonExited | null
    /** Exited with no app left to hear it, before the handoff. */
    tombstone: boolean
    /** Told to end and still running: no app lists it, but it is this process's child. */
    ending: boolean
}

/** A connection that goes on: whoever is on it notices nothing but the pause. What it sent meanwhile waits in the kernel. */
export interface HandoffClient {
    fd: number
    /** From another Mac: it may do less. */
    remote: boolean
    /** Received, and its line has not ended. */
    partialLine: string
    /** Base64. */
    partialCharacter: string
    /** The terminals it is attached to, by their place in `HandoffState.ptys`. */
    ptys: number[]
}

/** What stays open across the exec. */
export function descriptorsIn(state: HandoffState): number[] {
    const clients = Array.isArray(state.clients) ? state.clients : []
    const all = [state.listenFd, ...state.ptys.map((p) => p.fd), ...clients.map((c) => c?.fd), state.rehearsal?.peerFd]
    return all.filter((fd): fd is number => Number.isInteger(fd))
}

/** Null for one that is not whole: what it may do or see would be a guess. */
export function readClient(value: unknown, ptys: number): HandoffClient | null {
    const c = value as Partial<HandoffClient> | null
    if (!c || !Number.isInteger(c.fd) || c.fd! < 0 || typeof c.remote !== 'boolean') return null
    if (typeof c.partialLine !== 'string' || typeof c.partialCharacter !== 'string') return null
    if (!Array.isArray(c.ptys) || !c.ptys.every((at) => Number.isInteger(at) && at >= 0 && at < ptys)) return null
    return c as HandoffClient
}

export interface HandoffState {
    version: number
    protocol: number
    generation: string
    token: string
    startedAtMs: number
    listenFd: number
    /** Epoch ms when output stopped being read. */
    stoppedAt: number
    ptys: HandoffPty[]
    clients: HandoffClient[]
    /** The rehearsal's own listener, for it to call itself on, and its end of the connection that crosses with it. */
    rehearsal?: { socket: string; peerFd: number }
}

const STATE_FILE = /^handoff-(\d+)(-rehearsal)?\.json$/

export function stateFile(dir: string, rehearsal: boolean): string {
    return path.join(dir, `handoff-${process.pid}${rehearsal ? '-rehearsal' : ''}.json`)
}

/** Terminal text and the token are in it: private, and never left behind. */
export function writeState(file: string, state: HandoffState): void {
    const text = JSON.stringify(state)
    fs.rmSync(file, { force: true })
    fs.writeFileSync(file, text, { mode: 0o600, flag: 'wx' })
    if (fs.readFileSync(file, 'utf8') !== text) throw new Error('the state did not reach the disk whole')
}

/** Why the file is still there, or null. Never throws: every shell may hang on what comes after it. */
export function removeState(file: string): string | null {
    try {
        fs.rmSync(file, { force: true })
        return null
    } catch (e) {
        return `${path.basename(file)} could not be removed: ${String(e)}`
    }
}

/** `remove` must not throw. A state that cannot be read is removed too. */
export function takeState(file: string, remove: (file: string) => void): HandoffState {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8')) as HandoffState
    } finally {
        remove(file)
    }
}

function running(pid: number): boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch (e) {
        return (e as NodeJS.ErrnoException).code === 'EPERM'
    }
}

/** States of daemons that are gone. One that runs may be between its exec and reading its own (another protocol's). */
export function removeLeftoverStates(dir: string): void {
    let names: string[] = []
    try {
        names = fs.readdirSync(dir)
    } catch { /* no folder, nothing left in it */ }
    for (const name of names) {
        const pid = STATE_FILE.exec(name)?.[1]
        if (pid && !running(Number(pid))) removeState(path.join(dir, name))
    }
}

export function stateProblem(state: HandoffState, protocol: number): string | null {
    if (state.version !== HANDOFF_STATE_VERSION) return `state version ${state.version}, this code reads ${HANDOFF_STATE_VERSION}`
    if (state.protocol !== protocol) return `protocol ${state.protocol}, this code speaks ${protocol}`
    return null
}

export interface HandoffTarget {
    execPath: string
    entry: string
    appVersion: string
}

export function isHandoffTarget(value: { execPath?: unknown; entry?: unknown; appVersion?: unknown }): value is HandoffTarget {
    return (
        typeof value.execPath === 'string' && path.isAbsolute(value.execPath) &&
        typeof value.entry === 'string' && path.isAbsolute(value.entry) &&
        typeof value.appVersion === 'string' && /^[\w.+-]{1,40}$/.test(value.appVersion)
    )
}

function filePrint(file: string): string {
    // Electron answers for a path inside an .asar from the archive it opened first, which an update has since replaced.
    const inside = file.indexOf('.asar/')
    const electron = process as { noAsar?: boolean }
    const before = electron.noAsar
    electron.noAsar = true
    try {
        const s = fs.statSync(inside >= 0 ? file.slice(0, inside + '.asar'.length) : file)
        return [s.dev, s.ino, s.size, s.mtimeMs].join(':')
    } finally {
        electron.noAsar = before
    }
}

/** The very files a rehearsal ran: another update between it and the handoff makes this differ. */
export function targetPrint(target: HandoffTarget): string {
    return `${filePrint(target.execPath)} ${filePrint(target.entry)}`
}

/** The first run of a freshly installed bundle waits for macOS to check it. */
const REHEARSAL_LIMIT_MS = 30_000

/**
 * Passing is not 0: code from before the handoff knows nothing of a rehearsal, finds a daemon on the socket and ends
 * with 0 — and would do the same in the daemon's place.
 */
export const REHEARSAL_EXIT = { passed: 86, notUnderstood: 4, failed: 6 } as const

/** Runs the new code on a copy of the state; null when it did everything a handoff needs, or why not. */
export function rehearse(target: HandoffTarget, file: string): Promise<string | null> {
    return new Promise((resolve) => {
        const child = spawn(target.execPath, [target.entry], {
            stdio: ['ignore', 'inherit', 'inherit'],
            env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', [REHEARSE_ENV]: file }
        })
        const timer = setTimeout(() => {
            child.kill('SIGKILL')
            resolve(`the new code did not finish its rehearsal in ${REHEARSAL_LIMIT_MS / 1000}s`)
        }, REHEARSAL_LIMIT_MS)
        child.once('error', (e) => {
            clearTimeout(timer)
            resolve(`the new code could not be started: ${(e as NodeJS.ErrnoException).code ?? String(e)}`)
        })
        child.once('exit', (code, signal) => {
            clearTimeout(timer)
            if (code === REHEARSAL_EXIT.passed) resolve(null)
            else if (code === REHEARSAL_EXIT.notUnderstood) resolve('the new code does not read this state')
            else resolve(`the new code failed its rehearsal (${signal ?? `exit ${code}`})`)
        })
    })
}

export function environmentFor(target: HandoffTarget, variable: string, file: string): string[] {
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', CLIMANAGER_PTY_DAEMON_APP_VERSION: target.appVersion, [variable]: file }
    return Object.entries(env).map(([key, value]) => `${key}=${value}`)
}

/** ESC, and the C1 controls that open a sequence without it: DCS, SOS, CSI, OSC, PM, APC. */
const SEQUENCE_STARTS = ['\x1b', '\x90', '\x98', '\x9b', '\x9d', '\x9e', '\x9f']

/** A string sequence (DCS, OSC, APC…) may never be closed: everything a program prints after it would be kept. */
export const OPEN_ESCAPE_MAX = 64 * 1024

/** Its opener alone leaves another terminal in the same place: it too takes what follows, up to the end, for the string. */
function openerOf(sequence: string): string {
    return sequence.slice(0, sequence[0] === '\x1b' ? 2 : 1)
}

/**
 * Follows a terminal's output for a sequence that a read cut in half. The terminal has taken its start and shows nothing
 * for it; the rest alone, given to another terminal, would be printed as text.
 */
export class OpenEscape {
    constructor(private open = '') {}

    /** Call once `data` is parsed. */
    parsed(terminal: Terminal, data: string): void {
        // xterm.js keeps the parser private; 0 is its ground state (@xterm/headless 6.0 ParserState.GROUND).
        const state = (terminal as unknown as { _core?: { _inputHandler?: { _parser?: { currentState?: number } } } })._core?._inputHandler?._parser?.currentState
        if (!state) {
            this.open = ''
            return
        }
        const start = Math.max(...SEQUENCE_STARTS.map((c) => data.lastIndexOf(c)))
        const open = start >= 0 ? data.slice(start) : this.open + data
        this.open = open.length > OPEN_ESCAPE_MAX ? openerOf(open) : open
    }

    get text(): string {
        return this.open
    }
}
