import { ipcMain, BrowserWindow } from 'electron'
import { EventEmitter } from 'events'
import { randomUUID } from 'crypto'
import os from 'os'
import { execFile, execSync } from 'child_process'
import { existsSync } from 'fs'
import { AGENT_STARTS_WITHIN_MS, CLISessionTracker, type EnteredStart } from './CLISessionTracker'
import { type ForegroundReader, foregroundReaderOf, hasCompany, isShellInput, multiplexerInFront, runWithin, SHELL_NAMES, terminalReader, type TerminalReader } from './shellPrompt'
import { type AgentProcess, readAgentProcesses, heldCodexRollouts, readCodexRolloutMeta, classifyAgentProcess, selectForegroundAgentProcess } from './CodexSessionLocator'
import type { AgentConversationFront, ConversationAgent } from '../shared/conversation'
import { runningClaude } from './ClaudeSessionSync'
import { basename, join } from 'path'
import { SESSION_ID_ENV, type HostSize, TerminalAttachResult } from '../shared/types'
import { SCREEN_WIPE_HOLD_MS, ScreenWipeGuard } from './screenWipeGuard'
import type { DaemonPty, DaemonPtyExit, PtyDaemonClient } from './ptyDaemon/PtyDaemonClient'
import type { PtyDaemonRemoteState, PtyDaemonSessionMeta, PtyDaemonTerminalInfo } from './ptyDaemon/protocol'
import { hostRefusalOf, remoteDaemonRefusal, remoteDaemonRefusalLine } from './ptyDaemon/remoteTransport'
import type { HostRefusal } from '../shared/hostCatalog'
import { remoteDaemonAccountShell, type RemoteClaudeAccount } from '../shared/remoteSession'
import { localClaudeAccountShell } from '../shared/localClaudeAccount'
import type { CopyDamage } from '../shared/terminalCopy'
const pty = require('node-pty')

// Default shell based on platform
const DEFAULT_SHELL = os.platform() === 'win32' ? 'powershell.exe' : 'zsh'

// Standard shell paths to try as fallback
const FALLBACK_SHELLS = os.platform() === 'win32'
    ? ['powershell.exe', 'cmd.exe']
    : ['/bin/zsh', '/bin/bash', '/bin/sh']

// ANSI escape sequence regex for stripping colors/formatting
// Covers: CSI sequences, OSC sequences, DCS/PM/APC sequences, single-char escapes, carriage returns
// Also handles terminal mode sequences like ?2026l, ?2026h
const ANSI_REGEX = /\x1b\[[0-9;?]*[a-zA-Z]|\x1b\][^\x07]*\x07|\x1b[PX^_].*?\x1b\\|\x1b\(B|\x1b[=>]|\x1b.|\r|\x07/g

// Output batching: coalesce rapid pty chunks before sending over IPC.
// CLI TUIs emit many tiny chunks per frame; with several terminals running,
// per-chunk IPC sends flood the renderer event loop. 4ms is imperceptible
// for interactive echo but merges a whole TUI frame into one message.
const OUTPUT_FLUSH_MS = 4
type InputSource = 'direct' | 'startup' | 'control'
/** A shell that has just been given a line still looks as if it read one: its editor is on until it takes that line. */
const LINE_TAKEN_MS = 250
/** An Enter waits this long at most for what is in front to be known: `ps` that does not end would hold Ctrl+C too. Shorter than `SUBMIT_CONFIRM_MS`, after which the Control API presses Enter again. */
const ASK_FRONT_MS = 1_500
/** Looks for a Codex typed ahead: soon at first, then as rarely as its conversation is looked for, and as long. */
const CODEX_LOOK_MS = { first: 250, longest: 10_000, until: 15 * 60_000 }
/** Words that must not reach a shell wait this long for the answer: without one they are refused or typed unseen. */
const REFUSAL_WAITS_MS = 2_000
/** `ps` gives a start time in whole seconds. */
const PS_SECOND_MS = 1_000
const CLAUDE_IN_FRONT_MAX_AGE_MS = 1_500

/** What is typed while a line that would start an agent waits to hear whether a shell reads it. Written in this order. */
interface HeldInput {
    pty: { pid: number; write(data: string): void }
    writes: Array<{ data: string; start?: EnteredStart }>
}
/** xterm sends focus through onData like a key (Claude Code turns ?1004 on). Other reports share bytes with keys: a cursor position is also Shift+F3. */
const FOCUS_REPORTS = new Set(['\x1b[I', '\x1b[O'])
/** One SGR report of the pointer moving with no button held (35, plus Shift 4, Alt 8, Ctrl 16): Codex 0.178.0 turns ?1003 on. No key sends these bytes. */
const POINTER_MOVE_REPORT = /^\x1b\[<(?:35|39|43|47|51|55|59|63);\d+;\d+M$/
const POINTER_MOVE_OLD_SHAPES = /^\x1b\[(?:M[CGKOSW[_][\s\S]{2}|(?:67|71|75|79|83|87|91|95);\d+;\d+M)$/u
/** Any report of the mouse, in the encodings xterm sends: SGR, its default, and urxvt's. No key sends these bytes. */
const MOUSE = /\x1b\[(?:<\d+;\d+;\d+[Mm]|M[^]{3}|\d+;\d+;\d+M)/
const MOUSE_REPORT = new RegExp('^' + MOUSE.source + '$')
const MOUSE_CODES = /\x1b\[(?:<(\d+);\d+;\d+[Mm]|M([^])[^]{2}|(\d+);\d+;\d+M)/g
/** A press or a release. The button code has 32 set for motion and 64 for the wheel; the two older encodings add 32 to it. */
const hasMouseButton = (data: string): boolean => [...data.matchAll(MOUSE_CODES)].some(([, sgr, byte, urxvt]) =>
    !((sgr ? Number(sgr) : (byte ? byte.charCodeAt(0) : Number(urxvt)) - 32) & 96))
/** How long a daemon that is there but silent is waited for at startup before the sessions start without it. */
/** A host this slow to answer is said to the person waiting on its session, with a way out (followup8 #2). */
const HOST_WAIT_NOTICE_MS = 1_500
/** A session started anew right after the app ended a daemon that would not listen again (QA-02 race). */
const HOST_REPLACED_LINE = '\x1b[2m[The terminal host was not answering and was restarted — the shell that ran here before ended.]\x1b[0m\r\n'
/** How long after such a replacement a session's first start is told so. */
const HOST_REPLACED_NOTICE_MS = 60_000
const FRESH_IN_APP_LINE =
    '\x1b[2m[Started in the app — the terminal host did not answer; the shell it held here ends when it does. This shell will not survive an update.]\x1b[0m\r\n'
/** Between tries at a daemon that is there but did not answer. */
const DAEMON_RETRY_MS = 1_000
/** ⌘Q waits this long for the terminal host to say what it runs, then asks with what the app knows. */
const HOST_ANSWERS_AT_QUIT_MS = 1_000
const OUTPUT_FLUSH_BYTES = 256 * 1024

/**
 * How long output is held for a view that is drawing its snapshot. A view that
 * dies before confirming must not freeze the terminal for every other window.
 */
const ATTACH_HOLD_TIMEOUT_MS = 3000

/** The size a pty starts at when nothing better is known. */
const PTY_DEFAULT_COLS = 80
const PTY_DEFAULT_ROWS = 30
/**
 * Bounds for a pty size coming from a renderer. Every view now measures its own
 * box — hidden ones too — and a box caught mid-layout, or a bad message, must not
 * reach node-pty as a fraction, zero, or a size nobody can draw.
 */
export const PTY_MIN_COLS = 2
export const PTY_MIN_ROWS = 1
export const PTY_MAX_COLS = 1000
export const PTY_MAX_ROWS = 500

/** Whole cells within the bounds above; anything that is not a number gets the default size. */
export function clampPtySize(cols: unknown, rows: unknown): { cols: number; rows: number } {
    const fit = (value: unknown, min: number, max: number, fallback: number): number =>
        typeof value === 'number' && Number.isFinite(value)
            ? Math.min(max, Math.max(min, Math.floor(value)))
            : fallback
    return {
        cols: fit(cols, PTY_MIN_COLS, PTY_MAX_COLS, PTY_DEFAULT_COLS),
        rows: fit(rows, PTY_MIN_ROWS, PTY_MAX_ROWS, PTY_DEFAULT_ROWS)
    }
}

/**
 * Terminal history kept outside the renderer, so a view that attaches late —
 * a reopened window, a reloaded renderer, the grid window — can redraw it.
 */
export interface TerminalHistoryProvider {
    /**
     * Before a new pty spawns: lay down history kept from a previous run. `lastScreen` is what the terminal daemon kept
     * of a pty that ended while no app was there — newer than the disk copy, so it takes its place.
     */
    prepare(id: string, cols: number, rows: number, lastScreen?: { data: string; cols: number; rows: number; exitedAt?: number }): Promise<void>
    /** Everything printed so far, as escape sequences that redraw it, with the size to replay them at. */
    snapshot(id: string): Promise<{ data: string; cols: number; rows: number; damage?: CopyDamage } | null>
    /** The user cleared the terminal (Cmd+K). */
    clear(id: string): void
    /**
     * A pty the terminal daemon kept from the previous app run (decision 0023) is taken over: lay its history,
     * serialized by the daemon, into a fresh mirror before its held output is released.
     */
    adopt?(id: string, snapshot: { data: string; cols: number; rows: number; title?: string | null; damage?: CopyDamage }): Promise<void>
}

/**
 * Lifecycle events for observers that need a pty without owning it (the
 * Control API's screen mirror). Emitted after the existing rendering work, so
 * a slow listener can never delay terminal output reaching the renderer.
 */
export interface TerminalEvents {
    created: (id: string, cols: number, rows: number) => void
    /** A window opens a session that has no terminal yet: it types the start command once the new shell is there. */
    askedByView: (id: string) => void
    /** The other Mac started nothing for this session; `startFailure` says why. */
    startFailed: (id: string) => void
    directInput: (id: string) => void
    restoreInputFinished: (id: string) => void
    /** The app typed the command that starts or resumes the session's agent. Before `restoreInputFinished`. */
    startCommandTyped: (id: string, command?: string) => void
    output: (id: string, data: string) => void
    /** `afterOutput`: another Mac's size, in its place in the output — it holds from what follows. */
    resized: (id: string, cols: number, rows: number, afterOutput?: boolean) => void
    exited: (id: string, exit: TerminalExit) => void
    /** Another pty than the last one attaches under this id: input and rights on that one are not on this one. */
    replaced: (id: string) => void
    /** A pty the terminal daemon kept from an earlier app run was taken over (decision 0023). */
    adopted: (id: string, remote: PtyDaemonRemoteState | null) => void
    /** A view attached; `existed` when the pty was already running (reload, reopened window, remount). */
    attached: (id: string, existed: boolean) => void
    /** A view never confirmed drawing its snapshot, so held output went out without it. */
    attachTimedOut: (id: string) => void
    /** The user cleared the terminal (Cmd+K). */
    cleared: (id: string) => void
    /** The program wiped the whole screen row by row; the screen went into the scrollback first (invariant 8). */
    screenSaved: (id: string, rows: number) => void
    /** The daemon dropped this many bytes of a pty's output the app did not take in time (keep-tail). */
    outputGap: (id: string, dropped: number) => void
}

/** Why a pty is gone: the program ended by itself, or the app closed it. */
/** Written into a daemon pty's screen when the daemon is lost, so the stop has a reason on screen. */
const KEYS_REFUSED_LINE = '\r\n\x1b[2m[Not sent — the terminal host is not answering. Type again once it is back.]\x1b[0m\r\n'
const HOST_LOST_LINE = '\r\n\x1b[2m[Terminal host stopped — this shell ended. Press Enter to start a new shell here.]\x1b[0m\r\n'
/** The session is that Mac's own: Enter here reconnects to it and starts nothing. */
const hostOwnShellLostLine = (host: string): string =>
    `\r\n\x1b[2m[Terminal host on ${host.replace(/[\u0000-\u001f\u007f]/g, '')} stopped — this shell ended. Start it again there, then press Enter here to reconnect.]\x1b[0m\r\n`
const FOREIGN_GONE_LINE = '\r\n\x1b[2m[This session is no longer running in CLI Manager here — the other Mac ended it.]\x1b[0m\r\n'
const remoteLostTrackLine = (host: string): string =>
    `\r\n\x1b[2m[Lost track of this session on ${host.replace(/[\u0000-\u001f\u007f]/g, '')}. Press Enter to reconnect — it is not started again while it still runs there.]\x1b[0m\r\n`
/** A remote pty read as ended without its exit code is checked on its host once in this window, then left to Enter. */
const REMOTE_RECHECK_WINDOW_MS = 30_000
const hostSessionGoneLine = (host: string): string =>
    `\r\n\x1b[2m[This session is no longer running on ${host.replace(/[\u0000-\u001f\u007f]/g, '')} — it was ended there.]\x1b[0m\r\n`

/** Where a remote session in another Mac's terminal daemon runs (decision 0024). */
export interface RemoteDaemonRoute {
    /** The ssh destination (`remote.host`). */
    target: string
    /** Folder on the host; unset = its home folder. */
    cwd?: string
    /** What the host's app shows it as. */
    meta: PtyDaemonSessionMeta
    /** The session's Claude account (decision 0021): only the name crosses; the host's pty reads the token. */
    claudeAccount?: RemoteClaudeAccount
    /**
     * The host's own session (0024 slice 3b): this Mac only attaches to it — never starts one in its place — and closing
     * or quitting lets go of it. Its size is the host's: this Mac's view does not resize it.
     */
    attachOnly?: true
}

/** The terminal variables a remote spawn carries — the bridge keeps only these and the session id. */
function remoteSpawnEnv(id: string): Record<string, string> {
    return {
        TERM: 'xterm-256color',
        COLORTERM: 'truecolor',
        LANG: process.env.LANG || 'en_US.UTF-8',
        [SESSION_ID_ENV]: id
    }
}

function hostUnavailableLine(e: unknown): string {
    const reason = (e instanceof Error ? e.message : String(e)).replace(/[\r\n\x1b]/g, ' ').slice(0, 160)
    return `\x1b[2m[Keep Sessions Across Restarts: the terminal host is unavailable (${reason}) — this session runs in the app and will not survive an update.]\x1b[0m\r\n`
}

export type TerminalExit =
    | { by: 'program'; exitCode: number; signal?: number }
    /** The terminal daemon that held this pty is gone (crashed or killed): the program did not end by itself. */
    | { by: 'host'; exitCode: number }
    | { by: 'app' }

export declare interface TerminalEventBus {
    on<E extends keyof TerminalEvents>(event: E, listener: TerminalEvents[E]): this
    off<E extends keyof TerminalEvents>(event: E, listener: TerminalEvents[E]): this
    emit<E extends keyof TerminalEvents>(event: E, ...args: Parameters<TerminalEvents[E]>): boolean
}

export class TerminalEventBus extends EventEmitter {}

/** Output for the views, and where in it the size another Mac gives the session starts (null: their own box again). */
type ViewItem = string | { hostSize: HostSize | null }

interface PendingOutput {
    /** Output, and between it the sizes another Mac gave the pty: a view draws each line at the size it was written for. */
    chunks: ViewItem[]
    bytes: number
    timer: NodeJS.Timeout | null
}

/** Enter, ⌃C, ⌃D or ⌃U: nothing typed before it still waits on the terminal's line. */
const ENDS_THE_LINE = /[\r\n\x03\x04\x15]$/
/**
 * What xterm itself writes to a program that asked: focus, device attributes, status, cursor position and mode reports,
 * window reports, and OSC and DCS answers. Everything else a view sends was typed or pasted.
 */
const CSI_ANSWER = /\x1b\[(?:[IO]|[?>=]?[\d;]*(?:[cnRt]|\$y))/
const TERMINAL_ANSWER = new RegExp('^(?:' + CSI_ANSWER.source + '|' + /\x1b[\]P]/.source + ')')
const STRING_ANSWER = /\x1b[\]P][^\x07\x1b]*(?:\x07|\x1b\\)/
const NOTICE_REPORTS = new RegExp('^(?:' + [CSI_ANSWER, STRING_ANSWER, MOUSE].map(r => r.source).join('|') + ')+$')
/** Where things stood when a quit was asked for. `host`: the terminal host this app was connected to. */
export interface QuitWatch {
    since: number
    host: number | null
}

/** A bridge refusal: the host answered, without a terminal daemon this Mac can list. */
const BRIDGE_ANSWERED = /pty daemon refused: (no-daemon|daemon-too-old|protocol|no-app|token)/

export class TerminalManager {
    private terminals: Map<string, any> = new Map()
    private frontLook = { at: -Infinity, rows: Promise.resolve<AgentProcess[] | null>(null) }
    private processes = { at: 0, rows: Promise.resolve<AgentProcess[] | null>(null) }
    // Output buffer for terminal preview (stores last N lines per terminal)
    private outputBuffers: Map<string, string[]> = new Map()
    private readonly PREVIEW_BUFFER_LINES = 10
    private cliTracker: CLISessionTracker | null = null
    private readonly heldInput = new Map<string, HeldInput>()
    private readonly lineWrittenAt = new Map<string, number>()
    private readonly codexTypedAhead = new Map<string, symbol>()
    private pendingOutput: Map<string, PendingOutput> = new Map()
    private sizes: Map<string, { cols: number; rows: number }> = new Map()
    /** ptys whose program has exited — they stay in `terminals` (the view keeps showing them) but their fd is closed. */
    private exitedPtys: WeakSet<object> = new WeakSet()
    private readonly exitedScreens = new WeakMap<object, string>()
    /** The pty last attached under each id (a daemon pty by its incarnation). Only another one attaching changes it. */
    private readonly attachedPtys = new Map<string, unknown>()
    private history: TerminalHistoryProvider | null = null
    /** Ptys being spawned, so a second view asking at the same time waits instead of spawning again. */
    private spawning: Map<string, Promise<void>> = new Map()
    /** Views still drawing a snapshot, per terminal. Output waits while any are open. */
    private holds: Map<string, Map<number, NodeJS.Timeout>> = new Map()
    private releaseWaiters: Map<string, Array<() => void>> = new Map()
    private nextAttachToken = 1
    /**
     * Views outside Electron (the phone page, through PhoneServer): they get the same flushed
     * output the windows get, in the same order, and never resize the pty.
     */
    private remoteSinks: Map<string, Set<(data: string) => void>> = new Map()
    /**
     * In front of every reader of a pty's output: keeps a screen the program wipes row by row in the
     * scrollback (rendering invariant 8). One per pty — a recreated pty with the same id gets a new one.
     */
    private wipeGuards: Map<string, { guard: ScreenWipeGuard; timer: NodeJS.Timeout | null }> = new Map()

    readonly events = new TerminalEventBus()

    /**
     * The terminal daemon (decision 0023). Null: every pty lives in this process, as before. `spawnNew` says where a
     * new pty goes; ptys the daemon kept from an earlier run are taken over whatever it says (they are running).
     */
    private daemon: PtyDaemonClient | null = null
    private daemonSpawnsNew = false
    /**
     * Settings › Remote hosts «Sessions from other Macs» (decision 0024): another Mac opens sessions in this Mac's
     * daemon through ssh, so the daemon runs while this app does and keeps its connection — whatever the switch says.
     */
    private daemonHostsOthers = false
    /** Sessions in another Mac's daemon (decision 0024): which host, and its client (one per host). */
    private remoteRoute: ((id: string) => RemoteDaemonRoute | null) | null = null
    private remoteClientFactory: ((target: string) => PtyDaemonClient) | null = null
    private readonly remoteDaemons = new Map<string, PtyDaemonClient>()
    private readonly remotePtys = new Map<string, string>()
    /** Remote sessions that did not start (a refusal): Enter tries again; nothing runs on this Mac for them. */
    private readonly remoteFailed = new Map<string, string>()
    /** Another Mac's sessions this app shows from its own daemon — never ended by this app's quit. */
    private readonly foreignPtys = new Set<string>()
    /** Another Mac's own sessions this app shows from that Mac's daemon (0024 slice 3b): let go of, never ended. */
    private readonly attachOnlyPtys = new Set<string>()
    /** This Mac's own sessions at another Mac's size, and that Mac's name (decision 0024). */
    private readonly lentSizes = new Map<string, string>()
    private readonly hostSizeWords = new Map<string, number>()
    /** What this app's own daemon ptys carry (feature `meta`): a name, and the session that opened it. */
    private localMeta: ((id: string) => PtyDaemonSessionMeta | undefined) | null = null
    /** Sessions another Mac opened in this Mac's daemon (decision 0024): shown here from the daemon, never started here. */
    private foreignRoute: ((id: string) => boolean) | null = null
    private localClaudeAccount: ((id: string) => string | null) | null = null
    /** A remote daemon's connection changed — for the host mark and the 409 on input (index.ts). `newShell`: this app just started it. */
    onRemoteConnection?: (id: string, connected: boolean, newShell?: boolean) => void
    private readonly typed = new Map<string, number>()
    private readonly directInput = new Set<string>()
    private readonly lineOpen = new Set<string>()
    /** Enter started a new shell on the other Mac in a session whose shell that Mac's terminal host took down. */
    onRemoteRestarted?: (id: string) => void
    /** Ids of ptys the daemon held when this run started, asked once — each is adopted by the first view that opens it. */
    /** Ptys the daemon kept from an earlier run: id → incarnation (a kill names it — the id may be reused since). */
    private adoptable: Promise<Map<string, string>> | null = null
    /** The last screen of a daemon pty found ended at takeover, for the history of the shell that starts in its place. */
    private lastScreens: Map<string, { data: string; cols: number; rows: number; exitedAt?: number }> = new Map()
    /**
     * Input for a pty that is still starting, sent once it runs, here or in the daemon: from the Enter that starts a
     * shell in the place of a lost one (the view is there already, and its history is laid down first), else while the
     * daemon is asked (the first one also waits for the daemon process, ~0.5s). Gone with the start it was typed for.
     */
    private daemonStartInput: Map<string, Array<{ data: string; source: InputSource | 'raw' }>> = new Map()
    /**
     * Sessions closed while their pty was still starting (cross review R9): the start, when it lands, ends that pty
     * instead of registering it. A daemon pty would otherwise outlive the app with no session to show it.
     * The value is the pty the session had been attached to (`attachedPtys`), undefined when to none.
     */
    private cancelledStarts = new Map<string, unknown>()
    /** performance.now() of the last input to each session that the Control API did not write. */
    private personTypedAt = new Map<string, number>()
    private noticeInputAt = new Map<string, number>()
    private mouseButtonAt = new Map<string, number>()
    private escapeAt = new Map<string, number>()
    /** Sessions told that their keys were refused during this disconnection — told once, until it is back. */
    private keysRefusedTold = new Set<string>()
    /** The host's terminals were ended on purpose (Settings, switch off — QA-05): each exit reads as a host loss. */
    private readonly endedWithHost = new WeakSet<object>()
    /** Sessions whose shell went with the terminal host: Enter there starts a new one (QA-03). */
    private hostLost = new Set<string>()
    /** Where each session opened — a new shell after host loss starts there again. */
    private openedIn = new Map<string, { cwd: string; shell?: string }>()

    /**
     * Optional hook called for every raw PTY output chunk, after buffering and
     * batching logic. Used by LoopManager to detect loop iterations without
     * altering existing terminal rendering behavior. No-op when undefined.
     */
    public onOutput?: (id: string, data: string) => void
    /** Startup restore must not append to input typed while its command was being prepared. */
    public beforeRestoredInput?: (id: string) => boolean

    constructor(
        cliTracker?: CLISessionTracker,
        private readonly reader: (shellPid: number) => Promise<TerminalReader> = terminalReader,
        private readonly inMultiplexer: (shellPid: number) => Promise<boolean> = multiplexerInFront
    ) {
        this.cliTracker = cliTracker ?? null
        this.setupIpc()
    }

    /**
     * Strip ANSI escape sequences from text
     */
    private stripAnsi(text: string): string {
        return text.replace(ANSI_REGEX, '')
    }

    /**
     * Clean line by removing trailing separators
     */
    private cleanLine(line: string): string {
        // Remove trailing box drawing characters and separators
        return line.replace(/[─━─—_=]+\s*$/, '').trim()
    }

    /**
     * Check if a line is meaningful content (not just decorators/separators)
     */
    private isMeaningfulLine(line: string): boolean {
        const trimmed = line.trim()
        if (!trimmed) return false

        // Skip lines that are just separators (underscores, dashes, equals, dots)
        if (/^[_\-=─━·.•─—]+$/.test(trimmed)) return false

        // Skip lines containing mostly separators (more than 5 consecutive)
        if (/[─━_\-=]{5,}/.test(trimmed)) return false

        // Skip lines that are just whitespace or box drawing characters
        if (/^[\s│┃|├┤└┘┌┐╭╮╯╰▮█▯░▒▓]+$/.test(trimmed)) return false

        // Skip terminal mode artifacts
        if (/^\?[\d]+[lh]$/.test(trimmed)) return false

        // Skip prompt-only lines (>, $, %, #, etc.)
        if (/^[>$%#›»❯➜→]\s*$/.test(trimmed)) return false

        // Skip Claude Code / AI tool status bar messages (anywhere in line)
        if (/bypass\s*permissions/i.test(trimmed)) return false
        if (/shift\+tab\s*(to\s*)?cycle/i.test(trimmed)) return false
        if (/MCP\s*server/i.test(trimmed)) return false
        if (/\/mcp\s+(for\s+)?info/i.test(trimmed)) return false
        if (/\/chrome\s+(for\s+)?info/i.test(trimmed)) return false
        if (/enabled\s*·\s*\//i.test(trimmed)) return false
        if (/for\s+info\s*$/i.test(trimmed)) return false

        // Skip Claude Code splash/header info
        if (/Claude\s*Code\s*v[\d.]+/i.test(trimmed)) return false
        if (/Opus\s*[\d.]+\s*·/i.test(trimmed)) return false
        if (/Sonnet\s*[\d.]+\s*·/i.test(trimmed)) return false
        if (/Claude\s*(Max|Pro|Free)/i.test(trimmed)) return false
        if (/^\*\s*[▮█▯░▒▓\s]+\*/.test(trimmed)) return false

        // Skip fragment lines (likely partial UI elements)
        if (/^cycle\)?$/i.test(trimmed)) return false
        if (/^\d+\s*$/.test(trimmed)) return false  // Just numbers

        // Skip very short lines (likely UI artifacts)
        if (trimmed.length < 4) return false

        return true
    }

    /**
     * Append data to terminal's preview buffer
     * Maintains a rolling buffer of the last N lines
     */
    private appendToBuffer(id: string, data: string): void {
        let buffer = this.outputBuffers.get(id) || []

        // Strip ANSI codes and split by newlines
        const cleanData = this.stripAnsi(data)
        const lines = cleanData.split('\n')

        // Append new lines to buffer
        for (let i = 0; i < lines.length; i++) {
            let line = lines[i]

            // If first segment and buffer has content, append to last line
            if (i === 0 && buffer.length > 0 && !data.startsWith('\n')) {
                buffer[buffer.length - 1] += line
            } else if (this.isMeaningfulLine(line)) {
                // Clean the line (remove trailing separators)
                const cleanedLine = this.cleanLine(line)
                if (!cleanedLine || cleanedLine.length < 4) continue

                // Skip duplicate lines (check against recent lines, not just last)
                const isDuplicate = buffer.slice(-5).some(
                    existing => existing === cleanedLine ||
                    existing.includes(cleanedLine) ||
                    cleanedLine.includes(existing)
                )
                if (!isDuplicate) {
                    buffer.push(cleanedLine)
                }
            }
        }

        // Keep only last N lines
        if (buffer.length > this.PREVIEW_BUFFER_LINES) {
            buffer = buffer.slice(-this.PREVIEW_BUFFER_LINES)
        }

        this.outputBuffers.set(id, buffer)
    }

    /**
     * Get preview lines for a terminal
     */
    getPreview(id: string, lineCount: number = 5): string[] {
        const buffer = this.outputBuffers.get(id) || []
        return buffer.slice(-lineCount)
    }

    /**
     * Clear buffer when terminal is killed
     */
    private clearBuffer(id: string): void {
        this.outputBuffers.delete(id)
    }

    /**
     * Resolve and validate shell path
     * - If absolute path: check file exists
     * - If relative: use which command to find
     * - Fallback to default shells if not found
     */
    private resolveShell(requestedShell?: string): string {
        // If no shell requested, use default
        if (!requestedShell) {
            return DEFAULT_SHELL
        }

        // Absolute path - check if exists
        if (requestedShell.startsWith('/')) {
            if (existsSync(requestedShell)) {
                return requestedShell
            }
            console.warn(`Shell not found at ${requestedShell}, trying fallbacks...`)
        } else {
            // Relative path - try to resolve with which
            try {
                const resolvedPath = execSync(`which ${requestedShell}`, { encoding: 'utf-8' }).trim()
                if (resolvedPath && existsSync(resolvedPath)) {
                    return resolvedPath
                }
            } catch {
                console.warn(`Shell '${requestedShell}' not found in PATH, trying fallbacks...`)
            }
        }

        // Try fallback shells
        for (const fallback of FALLBACK_SHELLS) {
            if (fallback.startsWith('/')) {
                if (existsSync(fallback)) {
                    console.log(`Using fallback shell: ${fallback}`)
                    return fallback
                }
            } else {
                try {
                    const resolved = execSync(`which ${fallback}`, { encoding: 'utf-8' }).trim()
                    if (resolved && existsSync(resolved)) {
                        console.log(`Using fallback shell: ${resolved}`)
                        return resolved
                    }
                } catch {
                    // Continue to next fallback
                }
            }
        }

        // Last resort: return default
        console.warn(`No valid shell found, using default: ${DEFAULT_SHELL}`)
        return DEFAULT_SHELL
    }

    setHistoryProvider(history: TerminalHistoryProvider): void {
        this.history = history
    }

    /** Wire the terminal daemon in (decision 0023). Asks it once, now, which ptys it kept from an earlier run. */
    setPtyDaemon(daemon: PtyDaemonClient, options: { spawnNew: boolean }): void {
        this.daemon = daemon
        this.daemonSpawnsNew = options.spawnNew
        this.adoptable = this.readAdoptable(daemon)
        // Start the daemon while the window loads: the first terminal would otherwise wait for it (~0.5s), and
        // a Control API call in that gap finds no pty yet.
        if (options.spawnNew || this.daemonHostsOthers) void this.adoptable.then(() => daemon.ensure()).catch((e) => console.warn('[TerminalManager] pty daemon did not start:', e))
        else void this.adoptable.then(() => this.releaseIdleDaemon())
    }

    /** Remote sessions that run in another Mac's daemon: `route` says which, `client` makes one per host. */
    setRemoteDaemons(options: { route: (id: string) => RemoteDaemonRoute | null; client: (target: string) => PtyDaemonClient }): void {
        this.remoteRoute = options.route
        this.remoteClientFactory = options.client
    }

    /** Names this app's daemon ptys carry, so another Mac listing the daemon can show them (0024 slice 3b). */
    setLocalSessionMeta(meta: (id: string) => PtyDaemonSessionMeta | undefined): void {
        this.localMeta = meta
    }

    /** Sessions shown from this Mac's daemon that another Mac opened there (decision 0024). */
    setForeignSessions(isForeign: (id: string) => boolean): void {
        this.foreignRoute = isForeign
    }

    setLocalClaudeAccount(accountFor: (id: string) => string | null): void {
        this.localClaudeAccount = accountFor
    }

    /**
     * Another Mac's session in this Mac's daemon: take it over from the daemon, or say it is gone — never a shell here.
     * Closing it here lets go (detach); its size is the other Mac's while that Mac watches (the daemon holds this one's).
     */
    private async openForeignPty(id: string): Promise<boolean> {
        const daemon = this.daemon
        let taken: Awaited<ReturnType<PtyDaemonClient['attach']>> = null
        try {
            taken = daemon ? await daemon.attach(id) : null
        } catch (e) {
            console.warn(`[TerminalManager] another Mac's session ${id} could not be taken over:`, e)
        }
        if (!taken || taken.attach.exited) {
            taken?.pty.confirmAttached()
            if (taken) daemon?.detach(taken.pty)
            this.deliverOutput(id, FOREIGN_GONE_LINE)
            return false
        }
        await this.history?.adopt?.(id, { data: taken.attach.snapshot, cols: taken.attach.cols, rows: taken.attach.rows, title: taken.attach.title ?? null, damage: taken.attach.damage }).catch(() => undefined)
        if (this.cancelledStarts.has(id)) {
            daemon!.detach(taken.pty)
            return true
        }
        this.foreignPtys.add(id)
        this.registerPty(id, taken.pty, taken.attach.cols, taken.attach.rows, false)
        taken.pty.confirmAttached()
        this.events.emit('restoreInputFinished', id)
        return true
    }

    /** The remote daemon session has its pty (it started or was taken over). */
    remoteDaemonStarted(id: string): boolean {
        return this.remotePtys.has(id) && this.terminals.has(id)
    }

    /** A session whose pty is in another Mac's daemon, or one that should be and did not start. */
    isRemoteDaemonSession(id: string): boolean {
        return this.remotePtys.has(id) || this.remoteFailed.has(id)
    }

    private remoteClient(target: string): PtyDaemonClient {
        let client = this.remoteDaemons.get(target)
        if (!client) {
            client = this.remoteClientFactory!(target)
            const made = client
            made.onConnection = (connected) => {
                for (const [id, host] of this.remotePtys) if (!connected && host === target && this.isAlive(id)) this.onRemoteConnection?.(id, false)
            }
            made.onHeardAgain = () => {
                for (const [id, host] of this.remotePtys) if (host === target && this.keysRefusedTold.has(id)) void made.reattach(this.terminals.get(id) as DaemonPty)
            }
            this.remoteDaemons.set(target, made)
        }
        return client
    }

    /**
     * A remote session in the host's daemon (decision 0024): take over the pty if the host runs it (a restart, another
     * view), else start one there. Never a pty on this Mac — a refusal is a line in the terminal and Enter tries again.
     */
    private async openRemotePty(id: string, route: RemoteDaemonRoute, cols: number, rows: number): Promise<boolean> {
        this.remoteFailed.delete(id)
        const client = this.remoteClient(route.target)
        try {
            const taken = await client.attach(id)
            if (taken && !taken.attach.exited) {
                await this.history?.adopt?.(id, { data: taken.attach.snapshot, cols: taken.attach.cols, rows: taken.attach.rows, title: taken.attach.title ?? null, damage: taken.attach.damage }).catch(() => undefined)
                if (this.cancelledStarts.has(id)) {
                    if (route.attachOnly) client.detach(taken.pty)
                    else this.endCancelled(id, taken.pty, client)
                    return true
                }
                this.remotePtys.set(id, route.target)
                if (route.attachOnly) this.attachOnlyPtys.add(id)
                this.registerPty(id, taken.pty, taken.attach.cols, taken.attach.rows, false)
                if (route.attachOnly) this.tellHostSize(id)
                taken.pty.confirmAttached()
                this.onRemoteConnection?.(id, true)
                this.events.emit('restoreInputFinished', id)
                return true
            }
            if (route.attachOnly) {
                // The host's own session: nothing is started in its place, here or there.
                if (taken) {
                    taken.pty.confirmAttached()
                    client.detach(taken.pty)
                }
                this.remoteStartFailed(id, `the session no longer runs on ${route.target}`)
                this.deliverOutput(id, hostSessionGoneLine(route.target))
                return false
            }
            if (taken?.attach.exited) {
                this.lastScreens.set(id, { data: taken.attach.snapshot, cols: taken.attach.cols, rows: taken.attach.rows })
                taken.pty.confirmAttached()
            }
            const lastScreen = this.lastScreens.get(id)
            this.lastScreens.delete(id)
            await this.history?.prepare(id, cols, rows, lastScreen).catch(() => undefined)
            const shell = remoteDaemonAccountShell(route.claudeAccount) ?? { file: '', args: [] }
            const remotePty = await client.spawn({ id, ...shell, cwd: route.cwd ?? '~', cols, rows, env: remoteSpawnEnv(id), meta: route.meta })
            if (this.cancelledStarts.has(id) || this.terminals.has(id)) {
                remotePty.kill()
                return false
            }
            this.remotePtys.set(id, route.target)
            this.registerPty(id, remotePty, cols, rows, false)
            this.onRemoteConnection?.(id, true, true)
            return false
        } catch (e) {
            console.warn(`[TerminalManager] remote daemon session ${id} on ${route.target} did not start:`, e)
            this.deliverOutput(id, remoteDaemonRefusalLine(e, route.target))
            this.onRemoteConnection?.(id, false)
            this.remoteStartFailed(id, remoteDaemonRefusal(e, route.target))
            return false
        }
    }

    private remoteStartFailed(id: string, why: string): void {
        this.remoteFailed.set(id, why)
        this.events.emit('startFailed', id)
    }

    /** Why the other Mac started nothing for this session, or null. */
    startFailure(id: string): string | null {
        return this.terminals.has(id) ? null : this.remoteFailed.get(id) ?? null
    }

    private remoteRechecked = new Map<string, number>()

    /**
     * A remote pty this client stopped following without the host's exit code (exit -1: it no longer knows the pty, or
     * an answer did not come): ask the host. Still running there → take it over again, the session never reads as
     * ended. Gone or no answer → a line, and Enter reconnects (an attach first — a live pty is never started twice).
     */
    private async recheckRemote(id: string, lost: unknown): Promise<void> {
        const target = this.remotePtys.get(id)
        const last = this.remoteRechecked.get(id) ?? 0
        const recheck = target !== undefined && Date.now() - last > REMOTE_RECHECK_WINDOW_MS
        if (recheck) this.remoteRechecked.set(id, Date.now())
        // From here keys are not sent to the old pty: Enter reconnects (an attach first), the rest is not sent.
        this.hostLost.add(id)
        const listed = recheck ? await this.remoteClient(target).list().catch(() => null) : null
        if (this.terminals.get(id) !== lost || !this.hostLost.has(id)) return
        if (listed?.some((t) => t.id === id && !t.exited) && this.remoteRoute?.(id)) {
            await this.restartAfterHostLoss(id)
            // An open view still shows the frame from before: draw it again from the mirror the attach refilled.
            if (this.remotePtys.has(id)) {
                this.redrawViews(id)
            }
            return
        }
        this.deliverOutput(id, remoteLostTrackLine(target ?? 'the host'))
        this.events.emit('exited', id, { by: 'host', exitCode: -1 })
    }

    /** The session leaves this Mac's list and runs on where it runs (its Mac was taken out of the group): what ends it here only lets go. */
    letGoOfRemote(id: string): void {
        if (this.remotePtys.has(id)) this.attachOnlyPtys.add(id)
    }

    /** Nothing here is asked of that host any more: its pipe closes instead of trying again. */
    leaveHost(target: string): void {
        this.remoteDaemons.get(target)?.disconnect()
    }

    /**
     * The session was ended on purpose (decision 0024): its pty on the host ends too — also when no view of this run took
     * it over yet (it ran on from an earlier run). Never waits on the network for the caller. Once one was attached here,
     * only that one: the id may be another shell's by the time the host answers.
     * One that is attached here is ended at once, written to the open pipe; for any other this settles when the host was
     * asked and the end was sent, or it could not be.
     */
    endRemoteSession(id: string): Promise<void> {
        if (this.terminals.has(id) || this.spawning.has(id)) {
            this.killTerminal(id)
            return Promise.resolve()
        }
        this.remoteFailed.delete(id)
        const route = this.remoteRoute?.(id)
        if (!route || route.attachOnly) return Promise.resolve()
        const client = this.remoteClient(route.target)
        const closed = this.attachedPtys.get(id)
        return client
            .list()
            .then((listed) => {
                const held = listed?.find((t) => t.id === id)
                if (held && (closed === undefined || held.gen === closed)) return client.killDetached(id, held.gen)
                return undefined
            })
            .catch((e) => console.warn(`[TerminalManager] could not end remote session ${id} on ${route.target}:`, e))
    }

    /**
     * A host's daemon's ptys, read through that host's one client (0024 slice 3b). Throws when it does not answer; null when
     * its daemon is from before the `host-sessions` feature (it does not list the host's own ptys to another Mac).
     */
    async listRemoteDaemon(target: string): Promise<PtyDaemonTerminalInfo[] | null> {
        if (!this.remoteClientFactory) return null
        const client = this.remoteClient(target)
        const asOf = new Map(this.hostSizeWords)
        const listed = await client.list()
        for (const row of listed ?? []) this.healHostSize(row, target, asOf.get(row.id) ?? 0)
        // the bridge answered for the host and refused (no daemon, too old, no app): the host is there, it cannot list
        if (listed === null && BRIDGE_ANSWERED.test(client.lastListError ?? '')) return null
        if (listed === null) throw new Error(`the terminal daemon on ${target} did not answer`)
        return client.features.includes('host-sessions') ? listed : null
    }

    /** Why the last `listRemoteDaemon` gave null: the host answered and does not give its own sessions. */
    remoteDaemonRefusal(target: string): HostRefusal | null {
        if (!this.remoteClientFactory) return null
        const client = this.remoteClient(target)
        // it lets sessions in and does not list its own: a daemon from before `host-sessions`
        return client.lastListError === null ? 'daemon-too-old' : hostRefusalOf(client.lastListError)
    }

    /** An older daemon says nothing when its own Mac resizes a session shown here: its list does, at the next look. */
    private healHostSize(row: PtyDaemonTerminalInfo, target: string, told: number): void {
        const size = this.sizes.get(row.id)
        if (!size || !this.attachOnlyPtys.has(row.id) || this.remotePtys.get(row.id) !== target) return
        if (row.exited || (size.cols === row.cols && size.rows === row.rows) || this.hostSizesTold(row.id) !== told) return
        void this.redrawFromHost(row.id)
    }

    /** Settings › Remote hosts «Sessions from other Macs»: on, the daemon is started now and kept connected. */
    setDaemonHostsOthers(on: boolean): void {
        this.daemonHostsOthers = on
        if (on) void this.daemon?.ensure().catch((e) => console.warn('[TerminalManager] pty daemon did not start:', e))
        else this.releaseIdleDaemon()
    }

    /**
     * What the daemon kept from an earlier run. A daemon that is there but silent is asked again — read as «nothing»,
     * every session it holds would start a second shell — for up to ADOPT_WAIT_MS; after that the sessions start
     * (Orca knows its owners from its own records; we only have the daemon's answer).
     */
    private async readAdoptable(daemon: PtyDaemonClient): Promise<Map<string, string>> {
        // No deadline (followup8 #2): read as «nothing», every session it holds would start a second shell. A session
        // whose person does not want to wait starts one in the app instead (startFresh).
        for (;;) {
            const answer = await daemon.listForTakeover().catch(() => null)
            if (answer !== 'silent') {
                // Another Mac's ptys (decision 0024) are not this app's sessions: they are not taken over by a view.
                const kept = new Map((answer ?? []).filter((t) => !t.meta?.from).map((t) => [t.id, t.gen]))
                // Given up for a new shell in an app (QA-09) — in this run or one gone before the host answered.
                for (const id of daemon.abandonedIds()) {
                    const gen = kept.get(id)
                    if (gen !== undefined && kept.delete(id)) daemon.killDetached(id, gen)
                    daemon.clearAbandoned(id)
                }
                return kept
            }
            await new Promise((resolve) => setTimeout(resolve, DAEMON_RETRY_MS))
        }
    }

    /** Sessions waiting on a silent host whose person chose a new shell here, and how to wake their wait. */
    private freshAsked = new Map<string, () => void>()

    private freshAsk(id: string): Promise<'fresh'> {
        return new Promise((resolve) => {
            const before = this.freshAsked.get(id)
            this.freshAsked.set(id, () => {
                before?.()
                resolve('fresh')
            })
        })
    }

    /**
     * «Start a new shell» on a session that waits on a silent terminal host (followup8 #2): only that session starts a
     * shell, in the app. The host's shell for it is given up (QA-09): ended once the host answers — otherwise it would
     * run on out of reach, and the next launch would go back to it and lose what was done in the new one.
     */
    startFresh(id: string): void {
        const wake = this.freshAsked.get(id)
        this.freshAsked.delete(id)
        this.startedFresh.add(id)
        this.daemon?.markAbandoned(id)
        wake?.()
    }

    /** End the host's shell a session gave up once the host answers — never one this app started for it since. */
    private async endAbandoned(id: string): Promise<void> {
        const daemon = this.daemon
        if (!daemon) return
        for (;;) {
            if (!daemon.abandonedIds().has(id)) return
            const answer = await daemon.listForTakeover().catch(() => null)
            if (answer === 'silent') {
                await new Promise((resolve) => setTimeout(resolve, DAEMON_RETRY_MS))
                continue
            }
            const mine = this.terminals.get(id) as Partial<DaemonPty> | undefined
            const held = answer?.find((t) => t.id === id && !(mine?.owner === 'daemon' && mine.gen === t.gen))
            if (held) daemon.killDetached(id, held.gen)
            daemon.clearAbandoned(id)
            return
        }
    }

    private startedFresh = new Set<string>()
    /** When words for a terminal last went nowhere: its terminal host was not connected. */
    private readonly wordsDroppedAt = new Map<string, number>()
    /** The app is going: a session asked for now gets its shell, and its start command, at the next start. */
    startsNoMore = false
    private toldHostReplaced = new Set<string>()

    /** Tell the windows a session waits on the host (true) or no longer does (false). */
    private sayHostWaiting(id: string, waiting: boolean): void {
        for (const win of BrowserWindow.getAllWindows()) {
            if (!win.isDestroyed()) win.webContents.send(`terminal-host-waiting-${id}`, waiting)
        }
    }

    /** `work` while the host is silent; after HOST_WAIT_NOTICE_MS the windows show the wait and the way out. */
    private async waitingOnHost<T>(id: string, work: Promise<T>): Promise<T | 'fresh'> {
        if (this.startedFresh.has(id)) return 'fresh'
        let said = false
        const timer = setTimeout(() => {
            said = true
            this.sayHostWaiting(id, true)
        }, HOST_WAIT_NOTICE_MS)
        // Said again while it lasts: a window opened (or reloaded) during the wait learns it too.
        const repeat = setInterval(() => {
            if (said) this.sayHostWaiting(id, true)
        }, DAEMON_RETRY_MS)
        try {
            return await Promise.race([work, this.freshAsk(id)])
        } finally {
            clearTimeout(timer)
            clearInterval(repeat)
            this.freshAsked.delete(id)
            if (said) this.sayHostWaiting(id, false)
        }
    }

    /** Settings › Terminal changed: only ptys opened from now on follow it — a running pty stays where it is. */
    setDaemonSpawnsNew(spawnNew: boolean): void {
        this.daemonSpawnsNew = spawnNew
        if (spawnNew) void this.daemon?.ensure().catch((e) => console.warn('[TerminalManager] pty daemon did not start:', e))
        else this.releaseIdleDaemon()
    }

    /**
     * With the switch off, a connection to a daemon that runs nothing for this app is let go, so the daemon ends by
     * itself (QA-08 — Orca: a daemon with no sessions and no client is idle, daemon-server.ts:256-266). Kept while
     * sessions it holds wait to be taken over, or while one of its terminals is open here.
     */
    private releaseIdleDaemon(): void {
        const daemon = this.daemon
        if (!daemon || this.daemonSpawnsNew || this.daemonHostsOthers || !this.adoptable) return
        void this.adoptable.then((ids) => {
            if (this.daemon !== daemon || this.daemonSpawnsNew || this.daemonHostsOthers || ids.size > 0 || this.spawning.size > 0) return
            for (const p of this.terminals.values()) if ((p as { owner?: string }).owner === 'daemon') return
            daemon.disconnect()
        })
    }

    /** Where a terminal's pty lives — for the event log and the Control API's session details. */
    ptyOwner(id: string): 'app' | 'daemon' | null {
        const p = this.terminals.get(id)
        if (!p) return null
        return (p as Partial<DaemonPty>).owner === 'daemon' ? 'daemon' : 'app'
    }

    private setupIpc() {
        ipcMain.handle('terminal-create', (_, id: string, cwd: string, cols: number, rows: number, shell?: string) => {
            const size = clampPtySize(cols, rows)
            return this.attachView(id, cwd, size.cols, size.rows, shell)
        })

        // The view drew its snapshot and listens for output now.
        ipcMain.on('terminal-attached', (_, id: string, token: number) => {
            this.releaseHold(id, token)
        })

        ipcMain.on('terminal-input', (_, id: string, data: string, mode?: boolean | 'startup') => {
            // A restored conversation is already identified. Observing the projected input as
            // a new manual resume would overwrite the original remembered options.
            if (mode !== true && mode !== 'startup') {
                this.writeInput(id, data, 'direct')
                return
            }
            try {
                if (mode === true && this.beforeRestoredInput?.(id) === false) return
                if (mode === true) this.writeToTerminal(id, data)
                else this.writeInput(id, data, 'startup')
                this.events.emit('startCommandTyped', id, data)
            } finally { this.events.emit('restoreInputFinished', id) }
        })

        ipcMain.handle('terminal-resize', (_, id: string, requestedCols: number, requestedRows: number) => {
            // Another Mac's own session keeps that Mac's size (its daemon refuses this one): the mirror stays at the pty's.
            if (this.attachOnlyPtys.has(id) || this.lentSizes.has(id)) return
            const { cols, rows } = clampPtySize(requestedCols, requestedRows)
            this.resizePty(id, cols, rows)
        })

        ipcMain.handle('terminal-kill', (_, id: string) => {
            this.killTerminal(id)
        })

        // Check if terminal has running child processes
        ipcMain.handle('terminal-has-running-process', (_, id: string): boolean => {
            return this.hasRunningProcess(id)
        })

        // Get terminal preview (last N lines)
        ipcMain.handle('terminal-get-preview', (_, id: string, lineCount: number = 5): string[] => {
            return this.getPreview(id, lineCount)
        })

        // Clear terminal buffer (Cmd+K) - broadcasts clear event to all windows
        ipcMain.on('terminal-clear', (_, id: string) => {
            this.history?.clear(id)
            ;(this.terminals.get(id) as Partial<DaemonPty> | undefined)?.clearHistory?.()
            this.events.emit('cleared', id)
            // Broadcast clear event to all windows (renderer will call xterm.clear())
            const channel = `terminal-clear-${id}`
            BrowserWindow.getAllWindows().forEach(win => {
                win.webContents.send(channel)
            })
        })
    }

    private resizePty(id: string, cols: number, rows: number): boolean {
        const ptyProcess = this.terminals.get(id)
        // An exited program's pty fd is closed: resizing it throws EBADF into the renderer every time the
        // ended session is shown or the window resized (qa-1203 346e0c05). There is nothing left to resize.
        if (!ptyProcess || this.exitedPtys.has(ptyProcess)) return false
        // Before the program can answer: its next wipe is the repaint for this size.
        this.wipeGuards.get(id)?.guard.resized(rows)
        try {
            ptyProcess.resize(cols, rows)
        } catch (error) {
            // The program can exit between the check above and the ioctl — same closed fd. Anything else is
            // unexpected: say so instead of hiding it.
            if (!/EBADF|ESRCH/.test(String(error))) console.warn(`[terminal-resize] ${id}: ${String(error)}`)
            return false
        }
        this.sizes.set(id, { cols, rows })
        this.events.emit('resized', id, cols, rows)
        return true
    }

    /** Another Mac's app asked for this size on a session of this Mac: null when no program of this Mac runs in it. */
    lendSize(id: string, cols: number, rows: number, mac: string): { cols: number; rows: number; changed: boolean } | null {
        const ptyProcess = this.terminals.get(id)
        const size = this.sizes.get(id)
        if (!ptyProcess || !size || this.exitedPtys.has(ptyProcess) || this.hostLost.has(id) || this.remotePtys.has(id) || this.foreignPtys.has(id)) return null
        const wanted = clampPtySize(cols, rows)
        const changed = size.cols !== wanted.cols || size.rows !== wanted.rows
        if (changed && !this.resizePty(id, wanted.cols, wanted.rows)) return null
        this.lentSizes.set(id, mac)
        this.tellHostSize(id)
        return { ...wanted, changed }
    }

    /** The views here fit their own box again; the one on screen then sends its size, once. */
    takeBackSize(id: string): void {
        if (this.lentSizes.delete(id)) this.tellHostSize(id)
    }

    sizeLender(id: string): string | null {
        return this.lentSizes.get(id) ?? null
    }

    isHostOwned(id: string): boolean {
        return this.attachOnlyPtys.has(id)
    }

    /** How often that Mac's daemon said a size for this session; compared, never read. */
    hostSizesTold(id: string): number {
        return this.hostSizeWords.get(id) ?? 0
    }

    /** Open views draw this terminal again from the history, once the output queued for them has gone. */
    redrawViews(id: string): void {
        this.flushOutput(id)
        for (const win of BrowserWindow.getAllWindows()) {
            if (!win.isDestroyed()) win.webContents.send(`terminal-redraw-${id}`)
        }
    }

    /** Draw another Mac's session again from its daemon's copy, at the size it has there. */
    async redrawFromHost(id: string): Promise<void> {
        const target = this.remotePtys.get(id)
        const ptyProcess = this.terminals.get(id)
        if (target && ptyProcess && this.attachOnlyPtys.has(id)) await this.remoteClient(target).reattach(ptyProcess as DaemonPty)
    }

    hadDirectInput(id: string): boolean {
        return this.directInput.has(id)
    }

    /**
     * Keyboard input as if the user typed it. Goes through the CLI session
     * tracker exactly like renderer keystrokes, so input from the Control API
     * gets the same `--session-id` injection a human would.
     * Returns false when the terminal does not exist (yet).
     */
    writeInput(id: string, data: string, source: InputSource = 'direct'): boolean {
        // Never kept for a terminal that is to come: the Control API waits, and looks which one it is before it writes.
        if (source === 'control' && (!this.terminals.has(id) || this.hostLost.has(id))) return false
        if (this.remoteFailed.has(id) && !this.terminals.has(id)) {
            if (/[\r\n]/.test(data) && !this.spawning.has(id)) {
                this.hostLost.add(id)
                void this.restartAfterHostLoss(id)
            }
            return true
        }
        if (this.hostLost.has(id)) {
            if (/[\r\n]/.test(data)) void this.restartAfterHostLoss(id)
            return true
        }
        const ptyProcess = this.terminals.get(id)
        if (!ptyProcess) return this.queueDaemonStartInput(id, data, source)
        const isTyped = Boolean(data) && !TERMINAL_ANSWER.test(data) && !FOCUS_REPORTS.has(data) && !POINTER_MOVE_REPORT.test(data)
        const isTypedInSilence = isTyped && source === 'direct' && this.hostAnswersNothing(id) && !POINTER_MOVE_OLD_SHAPES.test(data)
        if (isTypedInSilence || this.refusesKeys(id, ptyProcess)) {
            if (isTyped) this.wordsDroppedAt.set(id, performance.now())
            if (isTypedInSilence) this.sayKeysRefused(id)
            return false
        }
        if (source !== 'control' && !FOCUS_REPORTS.has(data) && !POINTER_MOVE_REPORT.test(data)) {
            const now = performance.now()
            this.personTypedAt.set(id, now)
            if (hasMouseButton(data)) this.mouseButtonAt.set(id, now)
            if (data && !NOTICE_REPORTS.test(data)) {
                this.noticeInputAt.set(id, now)
                if (source === 'direct') this.directInput.add(id)
            }
        }
        this.wipeGuards.get(id)?.guard.input(data)
        if (data === '\x1b') this.escapeAt.set(id, performance.now())
        if (source === 'control' || !TERMINAL_ANSWER.test(data)) this.typed.set(id, (this.typed.get(id) ?? 0) + 1)
        if (isTyped) {
            if (ENDS_THE_LINE.test(data)) this.lineOpen.delete(id)
            else this.lineOpen.add(id)
        }

        let start: EnteredStart | undefined
        if (this.cliTracker) {
            if (source === 'direct' && data === '\x1b') this.events.emit('directInput', id)
            this.cliTracker.processInput(
                id,
                data,
                (entered) => { start = entered },
                source === 'direct' && data !== '\x1b' ? () => this.events.emit('directInput', id) : undefined
            )
        } else if (source === 'direct' && data) {
            this.events.emit('directInput', id)
        }

        if (this.hold(id, ptyProcess, data, start)) return true
        this.writePty(id, ptyProcess, data)
        return true
    }

    /** The daemon's connection is down: its client is already reconnecting, and the redraw once it is back clears the line said here. */
    private refusesKeys(id: string, ptyProcess: unknown): boolean {
        if ((ptyProcess as { owner?: string }).owner !== 'daemon' || (ptyProcess as DaemonPty).writable) return false
        this.sayKeysRefused(id)
        return true
    }

    /** The connection its terminal is on, whatever another one to that Mac brings back. */
    hostAnswersNothing(id: string): boolean {
        const host = this.remotePtys.get(id)
        return host !== undefined && this.remoteDaemons.get(host)?.leavesUnanswered === true
    }

    /** Whether what was just written to a session in another Mac's daemon got there; null for one that is not in such a daemon. */
    arrivedAtHost(id: string): Promise<boolean> | null {
        return this.remoteDaemons.get(this.remotePtys.get(id) ?? '')?.arrived() ?? null
    }

    private sayKeysRefused(id: string): void {
        if (this.keysRefusedTold.has(id)) return
        this.keysRefusedTold.add(id)
        this.deliverOutput(id, KEYS_REFUSED_LINE)
    }

    private writePty(id: string, ptyProcess: HeldInput['pty'], data: string): void {
        if (/[\r\n]/.test(data)) this.lineWrittenAt.set(id, performance.now())
        ptyProcess.write(data)
    }

    /** Whether `data` waits: for the answer about its own line, or behind one that does. */
    private hold(id: string, ptyProcess: HeldInput['pty'], data: string, start?: EnteredStart): boolean {
        const held = this.heldInput.get(id)
        if (held?.pty === ptyProcess) {
            held.writes.push({ data, start })
            return true
        }
        // Which program reads a line on another Mac is not known here; its Claude is found in that Mac's registry.
        if (!start || this.remotePtys.has(id)) return false
        const waiting: HeldInput = { pty: ptyProcess, writes: [{ data, start }] }
        this.heldInput.set(id, waiting)
        void this.writeHeld(id, waiting)
        return true
    }

    private async writeHeld(id: string, held: HeldInput): Promise<void> {
        const { pty, writes } = held
        try {
            while (writes.length > 0) {
                const { data, start } = writes[0]
                const submit = start ? await this.submitterOf(id, pty, start) : null
                if (this.heldInput.get(id) !== held || this.terminals.get(id) !== pty) break
                if (this.refusesKeys(id, pty)) {
                    this.wordsDroppedAt.set(id, performance.now())
                    break
                }
                writes.shift()
                try {
                    if (submit) submit(data)
                    else this.writePty(id, pty, data)
                } catch (e) {
                    // The line is in; what is kept of it was not saved (a full disk). The rest still goes in.
                    console.warn(`[TerminalManager] a typed line of ${id} was not noted:`, e)
                }
            }
        } finally {
            if (this.heldInput.get(id) === held) this.heldInput.delete(id)
        }
    }

    /** What reads the line, `program` when that is not known in time. */
    private async inFront(shellPid: number, shellMayBeReady: boolean, askMultiplexer: boolean): Promise<TerminalReader | 'multiplexer'> {
        const ask = async (): Promise<TerminalReader | 'multiplexer'> => {
            const reader = shellMayBeReady ? await this.reader(shellPid) : 'program'
            return reader === 'program' && askMultiplexer && await this.inMultiplexer(shellPid) ? 'multiplexer' : reader
        }
        let timer: NodeJS.Timeout | undefined
        const tooLate = new Promise<'program'>((resolve) => { timer = setTimeout(resolve, ASK_FRONT_MS, 'program') })
        return Promise.race([ask().catch(() => 'program' as const), tooLate]).finally(() => clearTimeout(timer))
    }

    /** How the Enter of a line that would start an agent goes in, by what reads it. */
    private async submitterOf(id: string, pty: HeldInput['pty'], start: EnteredStart): Promise<(enter: string) => void> {
        const tracker = this.cliTracker!
        const again = (enter: string): void => tracker.submitToShell(id, start.typed, enter, (typed) => this.writePty(id, pty, typed))
        const sinceLine = performance.now() - (this.lineWrittenAt.get(id) ?? -Infinity)
        const reader = await this.inFront(pty.pid, sinceLine >= LINE_TAKEN_MS, tracker.mayTypeAgain(start))
        if (reader === 'program' || reader === 'multiplexer') {
            // A conversation inside tmux or screen is found in no other way.
            if (reader === 'multiplexer') return again
            return (enter) => {
                this.writePty(id, pty, enter)
                tracker.noteClaudeLine(id, start, false)
                this.awaitCodexTypedAhead(id, pty, start)
            }
        }
        this.codexTypedAhead.delete(id)
        if (reader === 'prompt' && !start.gap) return again
        return (enter) => {
            this.writePty(id, pty, enter)
            // A busy shell may be starting an agent from the line before, and these be words for that one.
            tracker.noteClaudeLine(id, start, reader === 'prompt' || sinceLine > AGENT_STARTS_WITHIN_MS)
            if (start.split) this.awaitCodexTypedAhead(id, pty, start)
            else tracker.codexGivenToShell(id, start)
        }
    }

    /**
     * `codex` typed while a program runs may be words for that program, or the next command of the shell behind it. Told of
     * only when a Codex with those very words comes up afterwards; there is no other way to find it later.
     */
    private awaitCodexTypedAhead(id: string, pty: HeldInput['pty'], start: EnteredStart): void {
        if (!this.cliTracker!.isCodexStart(start.typed)) return
        this.codexInFrontLater(id, pty, start).catch((e) => console.warn(`[TerminalManager] the Codex of ${id} was not noted:`, e))
    }

    private async codexInFrontLater(id: string, pty: HeldInput['pty'], start: EnteredStart): Promise<void> {
        const looking = Symbol()
        const entered = Date.now()
        this.codexTypedAhead.set(id, looking)
        const current = (): boolean => this.codexTypedAhead.get(id) === looking && this.terminals.get(id) === pty
        let atPrompt = 0
        for (let wait = CODEX_LOOK_MS.first; Date.now() - entered < CODEX_LOOK_MS.until; wait = Math.min(wait * 2, CODEX_LOOK_MS.longest)) {
            await new Promise<void>((resolve) => { setTimeout(resolve, wait).unref() })
            if (!current()) return
            const front = await this.foregroundAgent(id)
            const prompt = front.kind === 'shell' && await this.reader(pty.pid).catch(() => 'program' as const) === 'prompt'
            if (!current()) return
            atPrompt = prompt ? atPrompt + 1 : 0
            if (front.kind === 'codex' || front.kind === 'claude' || atPrompt > 1) {
                this.codexTypedAhead.delete(id)
                const sinceEntered = (front.startedAt ?? 0) >= entered - PS_SECOND_MS
                // A key changed the line in a way the app did not follow: its words are not the ones that ran, and only `codex` is kept.
                const edited = start.gap === 'inside'
                // Where the line was read is not known: what stands before `codex` in it may be words written in an editor.
                if (front.kind === 'codex' && sinceEntered && (edited ? this.cliTracker?.isInteractiveCodex(front.argv ?? '') : this.cliTracker?.isCodexOf(start.typed, front.argv ?? ''))) this.cliTracker?.codexGivenToShell(id, edited ? start : { ...start, gap: 'before' })
                return
            }
        }
        if (current()) this.codexTypedAhead.delete(id)
    }

    /** Something was typed since the last Enter, ⌃C, ⌃D or ⌃U: the terminal's line may hold words not sent yet. */
    mayHoldLine(id: string): boolean {
        return this.lineOpen.has(id)
    }

    /** Words this app did not count may wait on its line: another Mac's, or those a daemon kept from before the app started. */
    sharesKeyboard(id: string): boolean {
        if (this.remotePtys.has(id) || this.foreignPtys.has(id)) return true
        return (this.terminals.get(id) as { owner?: string } | undefined)?.owner === 'daemon'
    }

    /** What runs in front, by name. `shell`: its prompt is. `unknown`: another machine's, or `ps` did not answer. */
    async frontProgram(id: string): Promise<{ kind: 'shell' | 'unknown' | 'none' } | { kind: 'program'; name: string; group: number }> {
        const pty = this.terminals.get(id)
        if (!pty) return { kind: 'none' }
        if (this.remotePtys.has(id)) return { kind: 'unknown' }
        const read = (format: string, pid: number): Promise<string> => new Promise((resolve) => {
            execFile('ps', ['-o', format, '-p', String(pid)], (error, stdout) => resolve(error ? '' : stdout.trim()))
        })
        const nameOf = (command: string): string => command.split('/').pop()!.replace(/^-/, '')
        const shell = /^(-?\d+)\s+(.+)$/.exec(await read('tpgid=,comm=', pty.pid))
        if (!shell) return { kind: 'unknown' }
        const group = Number(shell[1])
        if (group === pty.pid && SHELL_NAMES.test(nameOf(shell[2]))) return { kind: 'shell' }
        const front = await read('comm=', group)
        return front ? { kind: 'program', name: nameOf(front), group } : { kind: 'unknown' }
    }

    personTypedSince(id: string, at: number): boolean {
        return (this.personTypedAt.get(id) ?? -Infinity) >= at
    }

    noticeInterruptedSince(id: string, at: number): boolean {
        return (this.noticeInputAt.get(id) ?? -Infinity) >= at
    }

    mouseButtonSince(id: string, at: number): boolean {
        return (this.mouseButtonAt.get(id) ?? -Infinity) >= at
    }

    killTerminal(id: string): void {
        const ptyProcess = this.terminals.get(id)
        if (!ptyProcess) {
            this.remoteFailed.delete(id)
            if (this.spawning.has(id)) {
                if (!this.cancelledStarts.has(id)) this.cancelledStarts.set(id, this.attachedPtys.get(id))
                this.daemonStartInput.delete(id)
            } else if (this.daemon && this.adoptable) {
                // Kept from the previous run and not taken over yet (no view asked for it): nothing else would ever
                // end it, and the next app would take over the deleted session again (second review #6).
                const daemon = this.daemon
                void this.adoptable.then((ids) => {
                    const gen = ids.get(id)
                    if (gen !== undefined && ids.delete(id)) daemon.killDetached(id, gen)
                })
            }
            return
        }
        // Another Mac's session: let go of it here, the other Mac's session runs on (decision 0024).
        const host = this.remotePtys.get(id)
        if (this.foreignPtys.has(id) && this.daemon) this.daemon.detach(ptyProcess as DaemonPty)
        else if (this.attachOnlyPtys.has(id) && host) this.remoteClient(host).detach(ptyProcess as DaemonPty)
        else this.endPty(ptyProcess)
        this.terminals.delete(id)
        if ((ptyProcess as { owner?: string }).owner === 'daemon') this.releaseIdleDaemon()
        this.sizes.delete(id)
        this.hostLost.delete(id)
        this.remotePtys.delete(id)
        this.remoteFailed.delete(id)
        this.foreignPtys.delete(id)
        this.attachOnlyPtys.delete(id)
        this.lentSizes.delete(id)
        this.hostSizeWords.delete(id)
        this.openedIn.delete(id)
        this.keysRefusedTold.delete(id)
        this.personTypedAt.delete(id)
        this.directInput.delete(id)
        this.noticeInputAt.delete(id)
        this.mouseButtonAt.delete(id)
        this.escapeAt.delete(id)
        this.startedFresh.delete(id)
        this.remoteRechecked.delete(id)
        this.clearBuffer(id)
        this.clearHolds(id)
        this.clearPendingOutput(id)
        this.clearWipeGuard(id)
        this.cliTracker?.cleanup(id)
        this.heldInput.delete(id)
        this.lineWrittenAt.delete(id)
        this.codexTypedAhead.delete(id)
        this.events.emit('exited', id, { by: 'app' })
    }

    /**
     * node-pty signals the number the shell had, also after it ended — another program's by then, perhaps. The daemon is
     * asked by id instead, and always: a lost connection counts as an exit here while the shell runs on there.
     */
    private endPty(ptyProcess: any): void {
        if ((ptyProcess as Partial<DaemonPty>).owner === 'daemon' || !this.exitedPtys.has(ptyProcess)) ptyProcess.kill()
    }

    /** When a line last went into the terminal, by `performance.now()`. */
    lineEnteredAt(id: string): number | undefined {
        return this.lineWrittenAt.get(id)
    }

    /** Compared, never read: the same value as long as no other pty attached under `id`. */
    attachedPty(id: string): unknown {
        return this.attachedPtys.get(id)
    }

    /** Whether Escape went in this recently, whoever pressed it: a plain letter right after it reads as Alt+letter. */
    escapedWithin(id: string, ms: number): boolean {
        return performance.now() - (this.escapeAt.get(id) ?? -Infinity) < ms
    }

    /** The session is over: what attaches under its id later is the first terminal of another session. */
    forgetSession(id: string): void {
        this.attachedPtys.delete(id)
        this.typed.delete(id)
        this.lineOpen.delete(id)
    }

    hasTerminal(id: string): boolean {
        return this.terminals.has(id)
    }

    /** A program runs in it: a terminal whose shell exited, or went down with its host, is still in the list. */
    isAlive(id: string): boolean {
        const pty = this.terminals.get(id)
        return pty !== undefined && !this.exitedPtys.has(pty)
    }

    /** A phone may already have this pty's final screen. Another shell in the same session has its own. */
    exitedScreenId(id: string): string | undefined {
        const pty = this.terminals.get(id)
        if (!pty || !this.exitedPtys.has(pty) || this.awaitsNewShell(id)) return undefined
        let screen = this.exitedScreens.get(pty)
        if (!screen) {
            screen = randomUUID()
            this.exitedScreens.set(pty, screen)
        }
        return screen
    }

    showsLiveScreen(id: string): boolean {
        const ptyProcess = this.terminals.get(id)
        if (!ptyProcess || this.hostLost.has(id)) return false
        return (ptyProcess as { owner?: string }).owner !== 'daemon' || (ptyProcess as DaemonPty).attached
    }

    /** Its host takes keys again, but the screen from there has not come yet (output was dropped, or the connection was): main shows an older one. */
    awaitsScreen(id: string): boolean {
        const ptyProcess = this.terminals.get(id) as DaemonPty | undefined
        return ptyProcess?.owner === 'daemon' && this.isAlive(id) && !this.hostLost.has(id) && ptyProcess.writable && !ptyProcess.attached
    }

    /** The terminal host took this session's shell down: Enter in it starts a new shell under its history. */
    awaitsNewShell(id: string): boolean {
        return this.hostLost.has(id) || (this.remoteFailed.has(id) && !this.terminals.has(id))
    }

    /** Ids of every terminal with a live pty. */
    listTerminalIds(): string[] {
        return [...this.terminals.keys()]
    }

    getSize(id: string): { cols: number; rows: number } | null {
        return this.sizes.get(id) ?? null
    }

    /**
     * The phone can also read the last screen of an exited pty. Attaching never spawns one.
     * Invariant 6 as `attachView`: output queued so far goes to the views already
     * listening, output is held while the mirror is serialized, and only what came after
     * reaches `sink`. The caller confirms at once (it keeps the order itself: it sends the
     * snapshot before anything `sink` got), so the Mac's own views wait only for the
     * snapshot, never for a phone's network. No size goes the other way: the phone has
     * no path to `resize`.
     */
    async attachRemote(
        id: string,
        sink: (data: string) => void
    ): Promise<{ snapshot: string | null; cols: number; rows: number; detach: () => void } | null> {
        const pty = this.terminals.get(id)
        if (!pty && !this.awaitsNewShell(id)) return null
        while (this.holds.has(id)) await this.waitForRelease(id)
        if (this.terminals.get(id) !== pty) return null
        this.flushOutput(id)
        const token = this.holdOutput(id)
        let sinks = this.remoteSinks.get(id)
        if (!sinks) {
            sinks = new Set()
            this.remoteSinks.set(id, sinks)
        }
        sinks.add(sink)
        let snapshot: { data: string; cols: number; rows: number } | null = null
        try {
            snapshot = (await this.history?.snapshot(id)) ?? null
        } catch (e) {
            console.warn(`[TerminalManager] snapshot(${id}) for a remote view failed:`, e)
        }
        const size = snapshot ? { cols: snapshot.cols, rows: snapshot.rows } : this.sizes.get(id) ?? { cols: 80, rows: 30 }
        // released here: the caller has not sent the snapshot yet, and queues what `sink` gets meanwhile
        this.releaseHold(id, token)
        const detach = (): void => {
            const current = this.remoteSinks.get(id)
            current?.delete(sink)
            if (current?.size === 0) this.remoteSinks.delete(id)
        }
        if (this.terminals.get(id) !== pty) {
            detach()
            return null
        }
        return { snapshot: snapshot?.data ?? null, cols: size.cols, rows: size.rows, detach }
    }

    /** Pid of this Mac's shell of terminal `id`, or undefined (none, or it runs in another Mac's daemon). */
    shellPid(id: string): number | undefined {
        return this.remotePtys.has(id) ? undefined : this.terminals.get(id)?.pid
    }

    shellName(id: string): Promise<string | null> {
        const pid = this.shellPid(id)
        if (pid === undefined) return Promise.resolve(null)
        return new Promise((resolve) => {
            execFile('ps', ['-o', 'comm=', '-p', String(pid)], (error, stdout) => resolve(error ? null : basename(stdout.trim())))
        })
    }

    /** Pid of each terminal's shell → terminal id. */
    listPtyPids(): Map<number, string> {
        const pids = new Map<number, string>()
        // A pty in another Mac's daemon has that Mac's pid: no process here may be taken for it (decision 0024).
        for (const [id, ptyProcess] of this.terminals) if (!this.remotePtys.has(id)) pids.set(ptyProcess.pid, id)
        return pids
    }

    /** Changes when this terminal gets another pty or something is typed into it; null without a pty. */
    inputMark(id: string): string | null {
        const pty = this.terminals.get(id) as (DaemonPty & { pid: number }) | undefined
        return pty ? `${pty.gen ?? pty.pid} ${this.typed.get(id) ?? 0}` : null
    }

    /** The shell's pid on the host, for a session in another Mac's daemon (remote Chat reads under it there). */
    remotePtyPid(id: string): number | undefined {
        return this.remotePtys.has(id) ? this.terminals.get(id)?.pid : undefined
    }

    /**
     * A terminal view opens on `id`: spawn the pty if nothing runs there yet,
     * then hand back the history to draw first.
     *
     * Views come and go while ptys live on — the renderer can crash or the
     * window be closed and reopened — so a view must learn whether it found a
     * running session. Typing the start command again into one sends it to
     * whatever runs there (a live agent takes it as a prompt).
     */
    /**
     * Starts a terminal no window shows. A view that comes later draws what it printed, and types nothing into it. One
     * whose shell exited gets a new shell under its history. True when a program was in it already.
     */
    async startUnseen(id: string, cwd: string, shell?: string): Promise<boolean> {
        if (!this.openedIn.has(id)) this.openedIn.set(id, { cwd, ...(shell ? { shell } : {}) })
        if (this.terminals.has(id) && !this.isAlive(id)) {
            this.hostLost.add(id)
            await this.restartAfterHostLoss(id)
            return false
        }
        return this.ensurePty(id, cwd, PTY_DEFAULT_COLS, PTY_DEFAULT_ROWS, shell)
    }

    /** Takes over those of these terminals the daemon kept, without waiting for a view: they run, and must be known to. */
    async takeOverKept(terminals: Array<{ id: string; cwd: string }>): Promise<void> {
        const kept = await this.adoptable
        await Promise.all(terminals.filter(({ id }) => kept?.has(id)).map(({ id, cwd }) => this.startUnseen(id, cwd)))
    }

    /** True when the terminal was already there: running, being started, or kept by the daemon. */
    private async ensurePty(id: string, cwd: string, cols: number, rows: number, shell?: string): Promise<boolean> {
        let existed = true
        let spawn = this.spawning.get(id)
        if (!spawn && !this.terminals.has(id)) {
            const opening = this.openPty(id, cwd, cols, rows, shell)
            spawn = opening.then(() => undefined).finally(() => {
                this.spawning.delete(id)
                this.cancelledStarts.delete(id)
            })
            this.spawning.set(id, spawn)
            // A pty the daemon kept running counts as existing: its start or resume command must not be typed again.
            existed = await opening
        }
        if (spawn) await spawn
        return existed
    }

    private async attachView(id: string, cwd: string, cols: number, rows: number, shell?: string): Promise<TerminalAttachResult> {
        if (!this.openedIn.has(id)) this.openedIn.set(id, { cwd, ...(shell ? { shell } : {}) })
        if (!this.terminals.has(id) && !this.spawning.has(id)) this.events.emit('askedByView', id)
        const existed = await this.ensurePty(id, cwd, cols, rows, shell)

        // One attach at a time per terminal: output held for an earlier view
        // is in this view's snapshot too, and releasing it later would repeat it here.
        while (this.holds.has(id)) await this.waitForRelease(id)

        // Output already queued belongs to the views that are listening; it is
        // in the history too, so the new view gets it from the snapshot.
        this.flushOutput(id)
        const attachToken = this.holdOutput(id)
        let snapshot: { data: string; cols: number; rows: number; damage?: CopyDamage } | null = null
        try {
            snapshot = (await this.history?.snapshot(id)) ?? null
        } catch (e) {
            console.warn(`[TerminalManager] snapshot(${id}) failed:`, e)
        }
        this.events.emit('attached', id, existed)
        return {
            existed,
            snapshot: snapshot?.data ?? null,
            snapshotSize: snapshot ? { cols: snapshot.cols, rows: snapshot.rows } : null,
            ...(snapshot?.damage ? { damage: snapshot.damage } : {}),
            // the snapshot's own size: a later one is queued behind this answer, in its place in the output
            ...(this.attachOnlyPtys.has(id) || this.lentSizes.has(id) ? { hostSize: this.hostSizeOf(id, snapshot ?? this.sizes.get(id)) } : {}),
            attachToken
        }
    }

    /** Whether the daemon keeps a pty alive through an update (the switch); off, an update ends them like a quit (QA-05). */
    get keepsDaemonPtys(): boolean {
        return this.daemonSpawnsNew
    }

    /** Terminals the terminal host runs now — this app's and any it keeps that no view took over; null when unreachable. */
    async daemonTerminalCount(): Promise<number | null> {
        if (!this.daemon) return 0
        const listed = await this.daemon.list()
        return listed === null ? null : listed.filter((t) => !t.exited && !t.meta?.from).length
    }

    /**
     * What a quit that keeps the terminal host's sessions leaves running, asked of the host itself: a session it holds
     * that no view took over yet counts, one that ended meanwhile does not. A host that is there and does not answer in
     * time is `answers: false`, with the sessions this app has in it or waits for. Empty with the switch off.
     */
    async sessionsHostKeeps(): Promise<{ answers: boolean; ids: string[] }> {
        const daemon = this.daemon
        if (!daemon || !this.hostMayHold()) return { answers: true, ids: [] }
        const ownHere = (id: string): boolean => !this.foreignPtys.has(id) && !this.remotePtys.has(id)
        const known = [...this.terminals.keys()].filter((id) => this.ptyOwner(id) === 'daemon' && this.isAlive(id) && ownHere(id))
        for (const id of this.spawning.keys()) {
            if (!this.terminals.has(id) && !this.remoteRoute?.(id) && !this.foreignRoute?.(id)) known.push(id)
        }
        const rows = await Promise.race([
            daemon.listIfListening(),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), HOST_ANSWERS_AT_QUIT_MS))
        ])
        if (rows) return { answers: true, ids: rows.filter((t) => !t.exited && !t.meta?.from).map((t) => t.id) }
        return daemon.daemonAlive() ? { answers: false, ids: known } : { answers: true, ids: [] }
    }

    /** With the switch on: a terminal host runs, or a session waits for one. Told without asking it. */
    hostMayHold(): boolean {
        return this.daemonSpawnsNew && this.daemon !== null && (this.daemon.connected || this.spawning.size > 0 || this.daemon.daemonAlive())
    }

    /** Running shells that are this process's own children: any quit ends them. */
    sessionsInApp(): string[] {
        return [...this.terminals.keys()].filter((id) => this.ptyOwner(id) === 'app' && this.isAlive(id))
    }

    /** The connection to the terminal host now, to compare with once the quit was chosen. */
    hostLink(): QuitWatch {
        return { since: performance.now(), host: this.daemon?.connected ? this.daemon.daemon?.pid ?? null : null }
    }

    /**
     * Sessions with an Enter that waits to hear what reads it, and all that was typed behind it, or whose words were
     * dropped since `watch`.
     */
    typedNotIn(watch: QuitWatch): string[] {
        const dropped = [...this.wordsDroppedAt].filter(([, at]) => at >= watch.since).map(([id]) => id)
        return [...this.heldInput.keys(), ...dropped]
    }

    /** Terminal hosts that have not taken all that was sent to them: '' for this Mac's, another Mac's by its target. */
    hostsBehind(): string[] {
        const others = [...this.remoteDaemons].filter(([, client]) => client.behind).map(([target]) => target)
        return this.daemon?.behind ? ['', ...others] : others
    }

    /** The terminal host this app was connected to then is not there now: what it took last is not known. */
    lostHostSince(watch: QuitWatch): boolean {
        return watch.host !== null && !(this.daemon?.connected && this.daemon.daemon?.pid === watch.host)
    }

    /** Shells the terminal host was asked for, with what was typed for them, and those of `ids` it runs. */
    startsNotIn(ids: Iterable<string>): string[] {
        return [...this.daemonStartInput.keys(), ...[...ids].filter((id) => this.ptyOwner(id) === 'daemon')]
    }

    /** Shells the terminal host runs now, also the ones no view here took over; null when it is not connected (it is not started for this) or gives no answer. */
    async hostedShells(): Promise<Array<{ id: string; pid: number; name?: string; from?: string }> | null> {
        if (!this.daemon?.connected) return null
        return (await this.daemon.list())?.filter((t) => !t.exited).map((t) => ({ id: t.id, pid: t.pid, name: t.meta?.name, from: t.meta?.from })) ?? null
    }

    /** Ends the terminal host and all it runs, other Macs' sessions too; false when it is still there after that. */
    async endHost(): Promise<boolean> {
        return (await this.daemon?.end()) ?? false
    }

    /**
     * End every terminal the host runs and the host with them (Settings, with the switch off — QA-05: otherwise going
     * back to a release without the daemon leaves them running where no app reaches them; Orca stops every generation on
     * uninstall, local-terminal-daemon-stop.ts:34-52). Each open one says so; Enter there starts a shell in the app.
     */
    async endDaemonTerminals(): Promise<void> {
        if (this.daemon?.connected) {
            for (const [id, p] of this.terminals) {
                if ((p as { owner?: string }).owner === 'daemon' && !this.foreignPtys.has(id) && !this.remotePtys.has(id)) this.endedWithHost.add(p)
            }
        }
        // Another Mac's sessions are not this app's to end (decision 0024): the daemon keeps them and keeps running.
        await this.daemon?.shutdown({ keepForeign: true })
    }

    /** A new shell in a session the terminal host took down, under its history (the mirror is still here). */
    private async restartAfterHostLoss(id: string): Promise<void> {
        if (!this.hostLost.delete(id) || this.spawning.has(id)) return
        const size = this.sizes.get(id) ?? { cols: 80, rows: 24 }
        const opened = this.openedIn.get(id) ?? { cwd: os.homedir() }
        // A remote session starts again on its host, never on this Mac — not even when its route is gone meanwhile.
        const remote = this.remotePtys.has(id) || this.remoteFailed.has(id)
        const route = remote ? this.remoteRoute?.(id) : null
        if (remote && !route) {
            this.hostLost.add(id)
            return
        }
        this.terminals.delete(id)
        this.remotePtys.delete(id)
        // Not for another Mac: what answers there may be the program that ran on, on a screen nobody has seen yet.
        if (!route) this.daemonStartInput.set(id, [])
        const start = (route ? this.openRemotePty(id, route, size.cols, size.rows) : this.spawnWithHistory(id, opened.cwd, size.cols, size.rows, opened.shell))
            .then((tookOver) => {
                if (route && !tookOver && this.terminals.has(id)) this.onRemoteRestarted?.(id)
            })
            .catch((e) => console.warn(`[TerminalManager] new shell after host loss (${id}) failed:`, e))
            .finally(() => {
                this.spawning.delete(id)
                this.cancelledStarts.delete(id)
            })
        this.spawning.set(id, start)
        await start
    }

    /** True when a pty the daemon kept from an earlier run was taken over; false when a new one started. */
    private async openPty(id: string, cwd: string, cols: number, rows: number, shell?: string): Promise<boolean> {
        const route = this.remoteRoute?.(id)
        if (route) return this.openRemotePty(id, route, cols, rows)
        if (this.foreignRoute?.(id)) return this.openForeignPty(id)
        if (this.daemon && this.adoptable) {
            const adoptable = this.adoptable
            const kept = await this.waitingOnHost(id, adoptable)
            if (kept === 'fresh') {
                void adoptable.then((ids) => ids.delete(id))
                void this.endAbandoned(id)
                return this.startFreshInApp(id, cwd, cols, rows, shell)
            }
            if (kept.has(id)) {
                kept.delete(id)
                const taken = await this.waitingOnHost(id, this.adoptFromDaemon(id))
                if (taken === 'fresh') {
                    void this.endAbandoned(id)
                    return this.startFreshInApp(id, cwd, cols, rows, shell)
                }
                if (taken) return true
            }
        }
        const started = await this.spawnWithHistory(id, cwd, cols, rows, shell)
        const replacedAt = this.daemon?.replacedHostAt ?? null
        if (replacedAt !== null && Date.now() - replacedAt < HOST_REPLACED_NOTICE_MS && this.terminals.has(id) && !this.toldHostReplaced.has(id)) {
            this.toldHostReplaced.add(id)
            this.deliverOutput(id, HOST_REPLACED_LINE)
        }
        return started
    }

    private async startFreshInApp(id: string, cwd: string, cols: number, rows: number, shell?: string): Promise<boolean> {
        const started = await this.spawnWithHistory(id, cwd, cols, rows, shell, { inApp: true })
        if (this.terminals.has(id)) this.deliverOutput(id, FRESH_IN_APP_LINE)
        return started
    }

    /** Taken over for a session closed meanwhile: a close ends the pty it was about, not another one found under the id. */
    private endCancelled(id: string, pty: DaemonPty, client: PtyDaemonClient): void {
        const closed = this.cancelledStarts.get(id)
        if (closed === undefined || closed === pty.gen) pty.kill()
        else client.detach(pty)
    }

    private async adoptFromDaemon(id: string): Promise<boolean> {
        let taken: Awaited<ReturnType<PtyDaemonClient['attach']>> = null
        for (;;) {
            try {
                taken = await this.daemon!.attach(id)
                break
            } catch (e) {
                // The daemon process is there and holds this session: wait for it, never start a second shell
                // (Orca: an attach goes to the owner). It is given up only when the process is gone.
                if ((e as Error)?.name === 'PtyDaemonSilentError' && !this.cancelledStarts.has(id) && !this.startedFresh.has(id)) {
                    console.warn(`[TerminalManager] daemon attach(${id}) waits: ${(e as Error).message}`)
                    await new Promise((resolve) => setTimeout(resolve, DAEMON_RETRY_MS))
                    continue
                }
                console.warn(`[TerminalManager] daemon attach(${id}) failed:`, e)
                break
            }
        }
        if (!taken) return false
        const { pty: daemonPty, attach } = taken
        if (this.startedFresh.has(id)) {
            // The person started a new shell here while this was asked: the host's one is given up (QA-09).
            daemonPty.confirmAttached()
            daemonPty.kill()
            this.daemon?.forget(id, daemonPty)
            this.daemon?.clearAbandoned(id)
            return false
        }
        if (attach.exited) {
            // Ended while no app was there (a tombstone): not a running session, so it starts again — with its start
            // or resume command typed, as without the daemon (0008) — and its last screen is the history. Confirming
            // lets the daemon send the exit, and drop it once heard.
            this.lastScreens.set(id, { data: attach.snapshot, cols: attach.cols, rows: attach.rows, ...(attach.exited.exitedAt ? { exitedAt: attach.exited.exitedAt } : {}) })
            daemonPty.confirmAttached()
            return false
        }
        if (this.cancelledStarts.has(id)) {
            this.endCancelled(id, daemonPty, this.daemon!)
            return true
        }
        try {
            await this.history?.adopt?.(id, { data: attach.snapshot, cols: attach.cols, rows: attach.rows, title: attach.title ?? null, damage: attach.damage })
        } catch (e) {
            console.warn(`[TerminalManager] history adopt(${id}) failed:`, e)
        }
        // Deleted while its history was laid down (second review #6).
        if (this.cancelledStarts.has(id)) {
            this.endCancelled(id, daemonPty, this.daemon!)
            return true
        }
        this.cliTracker?.noteTakenOver(id)
        this.registerPty(id, daemonPty, attach.cols, attach.rows, false)
        // Main's mirror holds the snapshot now; what the daemon held for us follows it, in order (invariant 6).
        daemonPty.confirmAttached()
        // One that ended before the attach was answered: the daemon queues its exit after the output it held for us and
        // sends both once `attached` arrives (protocol 2), so nothing else is needed here.
        // Nothing is typed into a pty that kept running (existed: true), so a resume the app was waiting to type is
        // settled now (cross review R2); listeners re-arm what lived in the previous app's memory (R3).
        this.events.emit('restoreInputFinished', id)
        this.events.emit('adopted', id, attach.remote ?? null)
        return true
    }

    /** Starts a new pty; true only when the daemon already ran one with this id and it was taken over instead (R8). */
    private async spawnWithHistory(id: string, cwd: string, cols: number, rows: number, shell?: string, options: { inApp?: boolean } = {}): Promise<boolean> {
        try {
            return await this.startUnderHistory(id, cwd, cols, rows, shell, options)
        } finally {
            this.daemonStartInput.delete(id)
        }
    }

    private async startUnderHistory(id: string, cwd: string, cols: number, rows: number, shell: string | undefined, options: { inApp?: boolean }): Promise<boolean> {
        const lastScreen = this.lastScreens.get(id)
        this.lastScreens.delete(id)
        try {
            await this.history?.prepare(id, cols, rows, lastScreen)
        } catch (e) {
            // History is a convenience; a session must start without it.
            console.warn(`[TerminalManager] history prepare(${id}) failed:`, e)
        }
        if (this.startsNoMore || this.cancelledStarts.has(id)) return false
        if (this.daemon && this.daemonSpawnsNew && !options.inApp) {
            try {
                await this.createDaemonTerminal(id, cwd, cols, rows, shell)
                return false
            } catch (e) {
                // Another app started this session in the daemon a moment ago — or the connection dropped after the
                // spawn went out, so the daemon may have started it for us (review2 #4A): ask for that id and take over
                // what is there, not a second shell (Orca retries createOrAttach, which reuses a live session).
                const refused = e as { running?: boolean; reason?: string }
                if ((refused.running === true || refused.reason === 'disconnected') && (await this.adoptFromDaemon(id))) {
                    // What was typed while the spawn was asked goes to the pty taken over (second review #8).
                    this.flushStartInput(id)
                    return true
                }
                // A session must still start: it lives in this process then, as it did before the daemon.
                console.warn(`[TerminalManager] daemon spawn(${id}) failed; starting it in the app:`, e)
                if (this.startsNoMore || this.cancelledStarts.has(id)) return false
                this.createTerminal(id, cwd, cols, rows, shell)
                // The switch says this session survives an update; it will not — the person is told where they look.
                if (this.terminals.has(id)) this.deliverOutput(id, hostUnavailableLine(e))
                this.flushStartInput(id)
                return false
            }
        }
        this.createTerminal(id, cwd, cols, rows, shell)
        this.flushStartInput(id)
        return false
    }

    /** Input queued while its pty started goes to the one the session got (here or in the daemon). */
    private flushStartInput(id: string): void {
        const leftover = this.daemonStartInput.get(id)
        this.daemonStartInput.delete(id)
        if (!this.terminals.has(id)) return
        for (const { data, source } of leftover ?? []) source === 'raw' ? this.writeToTerminal(id, data) : this.writeInput(id, data, source)
    }

    private async createDaemonTerminal(id: string, cwd: string, cols: number, rows: number, requestedShell?: string): Promise<void> {
        const { file, args, env } = this.spawnSpec(id, requestedShell)
        if (!this.daemonStartInput.has(id)) this.daemonStartInput.set(id, [])
        try {
            // The daemon's copy of the history starts where main's does (a previous run's saved scrollback).
            const history = (await this.history?.snapshot(id).catch(() => null))?.data
            // Never `from`: that marks another Mac's pty, which this app's quit keeps and does not take over.
            const { from: _from, ...meta } = this.localMeta?.(id) ?? {}
            if (this.startsNoMore) return
            const daemonPty = await this.daemon!.spawn({ id, file, args, cwd, cols, rows, env, ...(history ? { history } : {}), ...(Object.keys(meta).length ? { meta } : {}) })
            if (this.terminals.has(id) || this.cancelledStarts.has(id)) {
                daemonPty.kill()
                return
            }
            this.registerPty(id, daemonPty, cols, rows, false)
        } finally {
            // A failed daemon spawn falls back to a pty here (startUnderHistory), which then gets the input instead.
            if (this.terminals.has(id)) this.flushStartInput(id)
        }
    }

    /** True when the input waits for a pty that is starting (see `daemonStartInput`). */
    private queueDaemonStartInput(id: string, data: string, source: InputSource | 'raw'): boolean {
        const queued = this.daemonStartInput.get(id)
        // what a program that ended had asked the view to report is nothing to the shell that comes
        if (!queued || TERMINAL_ANSWER.test(data) || MOUSE_REPORT.test(data)) return false
        queued.push({ data, source })
        return true
    }

    private holdOutput(id: string): number {
        const token = this.nextAttachToken++
        let tokens = this.holds.get(id)
        if (!tokens) {
            tokens = new Map()
            this.holds.set(id, tokens)
        }
        tokens.set(token, setTimeout(() => {
            this.events.emit('attachTimedOut', id)
            this.releaseHold(id, token)
        }, ATTACH_HOLD_TIMEOUT_MS))
        return token
    }

    private releaseHold(id: string, token: number): void {
        const tokens = this.holds.get(id)
        const timer = tokens?.get(token)
        if (!tokens || !timer) return
        clearTimeout(timer)
        tokens.delete(token)
        if (tokens.size === 0) {
            this.holds.delete(id)
            this.flushOutput(id)
            this.notifyReleased(id)
        }
    }

    private clearHolds(id: string): void {
        for (const timer of this.holds.get(id)?.values() ?? []) clearTimeout(timer)
        this.holds.delete(id)
        this.notifyReleased(id)
    }

    private waitForRelease(id: string): Promise<void> {
        return new Promise((resolve) => {
            const waiters = this.releaseWaiters.get(id) ?? []
            waiters.push(resolve)
            this.releaseWaiters.set(id, waiters)
        })
    }

    private notifyReleased(id: string): void {
        const waiters = this.releaseWaiters.get(id)
        this.releaseWaiters.delete(id)
        waiters?.forEach((resolve) => resolve())
    }

    /**
     * Non-blocking variant of the running-process check, for callers that poll
     * (the Control API waits for a started command this way). pgrep exits 1
     * when there is no child. Only that answer lets a guarded close discard an apparent draft.
     */
    hasChildProcess(id: string, protectOnError = false): Promise<boolean> {
        const ptyProcess = this.terminals.get(id)
        if (!ptyProcess) return Promise.resolve(false)
        // On another Mac: counted as running, as a tmux remote session's ssh is (its screen tells the rest).
        if (this.remotePtys.has(id)) return Promise.resolve(true)
        return new Promise((resolve) => {
            execFile('pgrep', ['-P', String(ptyProcess.pid)], (error, stdout) => {
                resolve(protectOnError ? error?.code !== 1 : !error && stdout.trim().length > 0)
            })
        })
    }

    /**
     * What runs in front in the terminal, as an id: its foreground process group. Null when the
     * shell itself is in front (the agent exited). The Chat view binds a queued message to it: the
     * agent exiting, or another program taking its place, changes it (ConversationService).
     * The foreground group, not the shell's children: a background job is not in front, and a
     * program the shell `exec`ed is the pty's own process. When `ps` cannot answer, 'unknown' —
     * the binding then cannot tell, as before it existed.
     */
    foregroundProgram(id: string): Promise<string | null> {
        const ptyProcess = this.terminals.get(id)
        if (!ptyProcess) return Promise.resolve(null)
        if (this.remotePtys.has(id)) return Promise.resolve('unknown')
        const pid = ptyProcess.pid
        return new Promise((resolve) => {
            execFile('ps', ['-o', 'tpgid=,comm=', '-p', String(pid)], (error, stdout) => {
                const match = /^\s*(-?\d+)\s+(.+?)\s*$/.exec(stdout)
                if (error || !match) {
                    resolve('unknown')
                    return
                }
                const group = Number(match[1])
                const command = match[2].split('/').pop()!.replace(/^-/, '')
                resolve(group === pid && SHELL_NAMES.test(command) ? null : String(group))
            })
        })
    }

    /** What reads the keys typed into a terminal of this Mac, told as another Mac tells it; null when it cannot be told now. */
    async foregroundReader(id: string): Promise<ForegroundReader | null> {
        const pty = this.terminals.get(id)
        if (!pty || this.remotePtys.has(id)) return null
        const reader = await foregroundReaderOf(pty.pid, runWithin(REFUSAL_WAITS_MS))
        return this.terminals.get(id) === pty ? reader : null
    }

    /** A webhook may only type into the bot program. A shell or another interactive job
     * can take over a live session. Bind Enter (including retries) to the same process.
     * `shellSince`: the bot's program ended and a shell reads what is typed. Null: not the bot, or cannot tell. */
    async foregroundBotProcess(id: string, command: string | undefined, expectedAgent?: ConversationAgent | null): Promise<string | { shellSince: number } | null> {
        const pty = this.terminals.get(id)
        if (!pty || this.remotePtys.has(id)) return null
        const rows = await readAgentProcesses()
        if (!rows || this.terminals.get(id) !== pty) return null
        // a program of the bot's own choosing is matched by its name, whatever agent it runs
        const versions = expectedAgent !== null
        const front = selectForegroundAgentProcess(rows, pty.pid, versions)
        if (!front) return null
        const name = basename(front.command).replace(/^-/, '')
        const expected = basename(command?.trim().split(/\s+/)[0] ?? '')
        if (SHELL_NAMES.test(name)) {
            if (!isShellInput(front, pty.pid, rows) || (front.pid !== pty.pid && SHELL_NAMES.test(expected))) return null
            // an agent in the shell's own group reads there, though the shell leads it
            if (hasCompany(front, pty.pid, rows) && await this.foregroundReader(id) === 'program') return null
            return { shellSince: front.startedAt }
        }
        const agent = classifyAgentProcess(front, versions)
        // Conditional runs supply an agent or null for a custom executable. Webhooks omit the expectation.
        if (expectedAgent !== undefined && agent !== expectedAgent) return null
        if (expected === 'claude' || expected === 'codex') {
            if (agent !== expected) return null
        } else if (!agent && (!expected || name !== expected)) {
            return null
        }
        return `${front.pid}:${front.startedAt}`
    }

    /** Claude Code is the program in front, by a process list at most 1.5 seconds old. False when it is not, or cannot be told within that time (a remote session, a `ps` that hangs). */
    async claudeInFront(id: string): Promise<boolean> {
        const pid = this.terminals.get(id)?.pid
        if (pid === undefined || this.remotePtys.has(id)) return false
        const now = performance.now()
        if (now - this.frontLook.at > CLAUDE_IN_FRONT_MAX_AGE_MS) {
            const look = { at: Infinity, rows: Promise.race([
                readAgentProcesses().finally(() => { look.at = now }),
                new Promise<null>((resolve) => setTimeout(resolve, CLAUDE_IN_FRONT_MAX_AGE_MS, null).unref())
            ]) }
            this.frontLook = look
        }
        const front = selectForegroundAgentProcess(await this.frontLook.rows ?? [], pid)
        return front !== null && classifyAgentProcess(front) === 'claude'
    }

    /** Terminals with nothing but their shell, from one `ps` for all of them that later readers share until it is `maxAgeMs` old. None when it takes longer than that; the next one starts after it ends. */
    async shellsLeft(maxAgeMs: number): Promise<Set<string>> {
        const now = Date.now()
        if (now - this.processes.at > maxAgeMs) this.processes = { at: Infinity, rows: Promise.race([readAgentProcesses().finally(() => { this.processes.at = now }), new Promise<null>((resolve) => setTimeout(resolve, maxAgeMs, null).unref())]) }
        const rows = await this.processes.rows ?? [], parents = new Set(rows.map(({ ppid }) => ppid))
        return new Set([...this.terminals].flatMap(([id, { pid }]) => !this.remotePtys.has(id) && !parents.has(pid) && rows.some((row) => row.pid === pid && row.tpgid === pid && isShellInput(row, pid, rows)) ? [id] : []))
    }

    /**
     * Terminals whose foreground program is Claude Code or Codex right now, from one `ps` read
     * for all of them (the Getting started checklist's "agent is running" step). Null when the
     * process list could not be read.
     */
    async foregroundAgentKinds(): Promise<Map<string, 'claude' | 'codex'> | null> {
        if (this.terminals.size === 0) return new Map()
        const processes = await readAgentProcesses()
        if (!processes) return null
        const kinds = new Map<string, 'claude' | 'codex'>()
        for (const [id, ptyProcess] of this.terminals) {
            if (this.remotePtys.has(id)) continue
            const current = selectForegroundAgentProcess(processes, ptyProcess.pid)
            const kind = current ? classifyAgentProcess(current) : null
            if (kind) kinds.set(id, kind)
        }
        return kinds
    }

    /** What runs in front, from one `ps`: `foregroundAgent` without its look into the program's files, for callers that poll. */
    async foregroundKind(id: string): Promise<{ kind: AgentConversationFront['kind']; pid?: number }> {
        const pid = this.terminals.get(id)?.pid
        if (pid === undefined) return { kind: 'none' }
        const processes = this.remotePtys.has(id) ? null : await readAgentProcesses()
        const shell = processes?.find((entry) => entry.pid === pid)
        if (!processes || !shell) return { kind: 'unknown' }
        if (shell.tpgid === pid && SHELL_NAMES.test(basename(shell.command).replace(/^-/, ''))) return { kind: 'shell', pid }
        const current = selectForegroundAgentProcess(processes, pid)
        return current ? { kind: classifyAgentProcess(current) ?? 'other', pid: current.pid } : { kind: 'unknown' }
    }

    /** Read-only process inspection for the manual conversation picker. */
    async foregroundAgent(id: string): Promise<AgentConversationFront> {
        const ptyProcess = this.terminals.get(id)
        const unknown: AgentConversationFront = { kind: 'unknown', runningId: null, startedAt: null }
        if (!ptyProcess) return { ...unknown, kind: 'none' }
        if (this.remotePtys.has(id)) return unknown
        const processes = await readAgentProcesses()
        if (!processes) return unknown
        const shell = processes.find((entry) => entry.pid === ptyProcess.pid)
        if (!shell) return unknown
        const commandName = (command: string): string => command.split('/').pop()!.replace(/^-/, '')
        if (shell.tpgid === shell.pid && SHELL_NAMES.test(commandName(shell.command))) {
            return { kind: 'shell', runningId: null, startedAt: shell.startedAt, pid: shell.pid, argv: shell.argv }
        }
        const current = selectForegroundAgentProcess(processes, ptyProcess.pid)
        if (!current) return unknown
        const kind = classifyAgentProcess(current) ?? 'other'
        let runningId: string | null = null
        let claudeConfigDir: string | undefined
        if (kind === 'codex') {
            const held = await heldCodexRollouts(current.pid)
            if (held === null) return unknown
            const metas = held.flatMap((file) => {
                const meta = readCodexRolloutMeta(file)
                return meta ? [meta] : []
            })
            const ids = [...new Set(metas.map((meta) => meta.id))]
            if (ids.length === 1) runningId = ids[0]
        } else if (kind === 'claude') {
            const running = await runningClaude(current.pid, process.env.CLAUDE_CONFIG_DIR || join(os.homedir(), '.claude'))
            runningId = running.sessionId
            claudeConfigDir = running.home
        }
        return { kind, runningId, startedAt: current.startedAt, pid: current.pid, argv: current.argv, ...(claudeConfigDir ? { claudeConfigDir } : {}) }
    }

    /**
     * Check if a specific terminal has running child processes
     */
    private hasRunningProcess(id: string): boolean {
        const ptyProcess = this.terminals.get(id)
        if (!ptyProcess) return false
        if (this.remotePtys.has(id)) return true

        try {
            const pid = ptyProcess.pid
            // Use pgrep to check for child processes (macOS/Linux)
            // Returns non-empty if there are child processes
            const result = execSync(`pgrep -P ${pid}`, { encoding: 'utf-8' }).trim()
            return result.length > 0
        } catch {
            // pgrep returns exit code 1 if no processes found
            return false
        }
    }

    /**
     * Check if any terminal has running child processes
     */
    hasAnyRunningProcesses(): boolean {
        for (const [id] of this.terminals) {
            if (this.hasRunningProcess(id)) {
                return true
            }
        }
        return false
    }

    /**
     * Get count of terminals with running child processes
     */
    getRunningProcessCount(): number {
        let count = 0
        for (const [id] of this.terminals) {
            if (this.hasRunningProcess(id)) {
                count++
            }
        }
        return count
    }

    /**
     * Get count of active terminals
     */
    getTerminalCount(): number {
        return this.terminals.size
    }

    /**
     * Write data directly to a terminal's PTY process.
     * Used by LoopManager to send restart commands (e.g. 'claude\r') without
     * going through the renderer IPC path. Safe to call with a dead PTY —
     * any error is silently swallowed so it does not propagate to callers.
     *
     * @param id   - terminal id
     * @param data - raw data to write (use '\r' as line terminator, not '\n')
     */
    public writeToTerminal(id: string, data: string): void {
        try {
            const ptyProcess = this.terminals.get(id)
            if (!ptyProcess) this.queueDaemonStartInput(id, data, 'raw')
            if (ptyProcess) {
                this.wipeGuards.get(id)?.guard.input(data)
                if (!this.hold(id, ptyProcess, data)) this.writePty(id, ptyProcess, data)
            }
        } catch (e) {
            console.warn(`[TerminalManager] writeToTerminal(${id}) failed:`, e)
        }
    }

    /**
     * Kill all terminal processes
     */
    /** Resolves once the daemon confirmed it ended its ptys too (bounded) — quit after it, not before. */
    killAll(options: { keepDaemonPtys?: boolean } = {}): Promise<void> {
        for (const [id, ptyProcess] of this.terminals) {
            // Updating the app: the daemon's ptys are the point of it (decision 0023) — let go of them, do not end them.
            if (options.keepDaemonPtys && (ptyProcess as Partial<DaemonPty>).owner === 'daemon') continue
            // Another Mac's session shown here (decision 0024) runs on after this app quits; a remote one is let go.
            if (this.foreignPtys.has(id) || this.remotePtys.has(id)) continue
            try {
                this.endPty(ptyProcess)
                console.log(`Killed terminal: ${id}`)
            } catch (e) {
                console.error(`Failed to kill terminal ${id}:`, e)
            }
        }
        let daemonEnded: Promise<void> = Promise.resolve()
        if (options.keepDaemonPtys) this.daemon?.disconnect()
        else if (this.daemon) daemonEnded = this.daemon.shutdown({ keepForeign: true })
        for (const client of this.remoteDaemons.values()) client.disconnect()
        for (const id of [...this.holds.keys()]) {
            this.clearHolds(id)
        }
        for (const id of [...this.pendingOutput.keys()]) {
            this.clearPendingOutput(id)
        }
        for (const id of [...this.wipeGuards.keys()]) {
            this.clearWipeGuard(id)
        }
        this.terminals.clear()
        this.outputBuffers.clear()
        return daemonEnded
    }

    private createTerminal(id: string, cwd: string, cols: number = PTY_DEFAULT_COLS, rows: number = PTY_DEFAULT_ROWS, requestedShell?: string) {
        // 이미 존재하는 터미널이면 생성 건너뛰기
        if (this.terminals.has(id)) {
            console.log(`Terminal ${id} already exists, skipping creation`)
            return
        }

        const { file, args, env } = this.spawnSpec(id, requestedShell)
        const ptyProcess = pty.spawn(file, args, {
            name: 'xterm-256color',
            cols,
            rows,
            cwd,
            encoding: 'utf8',  // Enable UTF-8 for Korean/CJK input
            env
        })
        this.registerPty(id, ptyProcess, cols, rows, true)
    }

    /** The shell, its arguments and its environment — the same wherever the pty is spawned (here or in the daemon). */
    private spawnSpec(id: string, requestedShell?: string): { file: string; args: string[]; env: Record<string, string> } {
        // Resolve shell with validation and fallback
        const shell = this.resolveShell(requestedShell)
        console.log(`Creating terminal with shell: ${shell}`)

        // Use login shell on Unix-like systems to load full PATH from .zprofile/.bash_profile
        // This fixes "command not found" errors for brew, claude, direnv, etc.
        // when app is launched from Finder/Spotlight (which doesn't inherit shell PATH)
        // Windows shells (PowerShell, cmd) don't use --login flag
        const shellArgs = os.platform() === 'win32' ? [] : ['--login']
        const withAccount = os.platform() === 'win32' ? null : localClaudeAccountShell(this.localClaudeAccount?.(id) ?? null, shell, shellArgs)

        return {
            file: withAccount?.file ?? shell,
            args: withAccount?.args ?? shellArgs,
            env: {
                ...process.env,
                TERM_PROGRAM: 'CLImanger',
                // Lets an agent running here identify itself to the Control API
                // (X-Caller-Session): what it opens is then known to be its own.
                // Same id on recreate: the terminal id is the session id.
                [SESSION_ID_ENV]: id,
                // Disable zsh's partial line indicator (the % that appears when no newline at end)
                PROMPT_EOL_MARK: '',
                // Ensure UTF-8 locale for proper Korean input
                LANG: process.env.LANG || 'en_US.UTF-8',
                LC_ALL: process.env.LC_ALL || 'en_US.UTF-8'
            } as Record<string, string>
        }
    }

    /**
     * Track a started pty and route its output. `guarded`: run the screen-wipe guard here. A daemon pty is guarded
     * in the daemon — its output reaches the daemon first, also while no app is attached — so not twice.
     */
    private registerPty(id: string, ptyProcess: any, cols: number, rows: number, guarded: boolean): void {
        this.noteAttached(id, (ptyProcess as Partial<DaemonPty>).gen ?? ptyProcess)
        this.clearWipeGuard(id)
        if (!guarded) {
            // Registered and announced first: a daemon pty may already have printed (its output waits in the
            // DaemonPty), and subscribing hands that over at once — the mirror attaches on 'created' and must see it.
            this.terminals.set(id, ptyProcess)
            this.sizes.set(id, { cols, rows })
            this.events.emit('created', id, cols, rows)
            ;(ptyProcess as DaemonPty).onScreenSaved = (savedRows) => this.events.emit('screenSaved', id, savedRows)
            ;(ptyProcess as DaemonPty).onHostSize = (hostCols, hostRows) => {
                const size = this.sizes.get(id)
                this.hostSizeWords.set(id, this.hostSizesTold(id) + 1)
                if (!this.attachOnlyPtys.has(id) || (size?.cols === hostCols && size?.rows === hostRows)) return
                this.sizes.set(id, { cols: hostCols, rows: hostRows })
                this.events.emit('resized', id, hostCols, hostRows, true)
                this.tellHostSize(id)
            }
            ;(ptyProcess as DaemonPty).onAvailability = (running) => void (this.remotePtys.has(id) && this.isAlive(id) && this.onRemoteConnection?.(id, running))
            ;(ptyProcess as DaemonPty).onInputLost = () => this.wordsDroppedAt.set(id, performance.now())
            ;(ptyProcess as DaemonPty).onGap = (dropped) => this.events.emit('outputGap', id, dropped)
            // After a gap or a dropped connection the daemon's copy is the whole history again: main's mirror takes it
            // (decision 0008 — main stays the one history views and readers attach to; the daemon only refills it).
            ;(ptyProcess as DaemonPty).onReattached = async (attach) => {
                // Before anything is awaited: a marker that comes later is newer than this answer.
                if (attach.remote) this.events.emit('adopted', id, attach.remote)
                this.keysRefusedTold.delete(id)
                try {
                    await this.history?.adopt?.(id, { data: attach.snapshot, cols: attach.cols, rows: attach.rows, title: attach.title ?? null, damage: attach.damage })
                } catch (e) {
                    console.warn(`[TerminalManager] history adopt(${id}) after reattach failed:`, e)
                }
                const daemonPty = ptyProcess as DaemonPty
                daemonPty.confirmAttached()
                // A view resized while the connection was down (only a visible view resizes — invariant 2): that size
                // was dropped, so the pty is asked again now. Otherwise another app may have resized it meanwhile, and
                // what getSize answers (phone, Control API) is the pty's.
                // Not only dropped (unsentSize): one written into a dying connection never got a confirmation either.
                const unsent = daemonPty.wantedSize
                daemonPty.unsentSize = null
                if (unsent && (unsent.cols !== attach.cols || unsent.rows !== attach.rows)) {
                    daemonPty.resize(unsent.cols, unsent.rows)
                    this.sizes.set(id, unsent)
                    this.events.emit('resized', id, unsent.cols, unsent.rows)
                } else this.sizes.set(id, { cols: attach.cols, rows: attach.rows })
                // An open view still shows what it had: draw it again from the refilled mirror, as a view attaching now
                // would (snapshot → attached → live, invariant 6). Output queued before this goes first.
                this.redrawViews(id)
            }
            ptyProcess.onData((data: string) => {
                if (this.terminals.get(id) === ptyProcess) this.deliverOutput(id, data)
            })
            ptyProcess.onExit(({ exitCode, signal, hostLost }: DaemonPtyExit) => {
                this.exitedPtys.add(ptyProcess)
                if (this.terminals.get(id) !== ptyProcess) return
                if (!hostLost && exitCode === -1 && !signal && this.remotePtys.has(id)) {
                    void this.recheckRemote(id, ptyProcess)
                    return
                }
                if (hostLost || this.endedWithHost.has(ptyProcess)) {
                    // Nothing else tells the person: the screen would just stop, and what they type would go nowhere.
                    const host = this.attachOnlyPtys.has(id) ? this.remotePtys.get(id) : undefined
                    this.deliverOutput(id, host ? hostOwnShellLostLine(host) : HOST_LOST_LINE)
                    this.hostLost.add(id)
                    this.events.emit('exited', id, { by: 'host', exitCode })
                    // Started again now (five a minute — Orca daemon-respawn-throttle.ts), so the next shell is ready.
                    if (this.daemonSpawnsNew && !this.remotePtys.has(id)) void this.daemon?.ensure().catch((e) => console.warn('[TerminalManager] terminal host did not start again:', e))
                    return
                }
                this.events.emit('exited', id, { by: 'program', exitCode, signal: signal || undefined })
            })
            return
        }

        // One place decides for the renderer, the mirror and every other reader: they all get what the guard passes.
        const wipe = { guard: new ScreenWipeGuard(rows), timer: null as NodeJS.Timeout | null }
        this.wipeGuards.set(id, wipe)
        const releaseHeld = () => {
            wipe.timer = null
            const held = wipe.guard.release()
            if (held && this.terminals.get(id) === ptyProcess) this.deliverOutput(id, held)
        }
        ptyProcess.onData((data: string) => {
            if (wipe.timer) {
                clearTimeout(wipe.timer)
                wipe.timer = null
            }
            const saved = wipe.guard.decisions.saved
            const output = wipe.guard.push(data)
            if (output) this.deliverOutput(id, output)
            if (wipe.guard.decisions.saved > saved) this.events.emit('screenSaved', id, this.sizes.get(id)?.rows ?? rows)
            if (wipe.guard.holding) wipe.timer = setTimeout(releaseHeld, SCREEN_WIPE_HOLD_MS)
        })

        ptyProcess.onExit(({ exitCode, signal }: { exitCode: number; signal?: number }) => {
            this.exitedPtys.add(ptyProcess)
            if (wipe.timer) clearTimeout(wipe.timer)
            releaseHeld()
            // Only report the pty we spawned: a kill-and-recreate with the same
            // id must not have the old process's exit mark the new one dead.
            if (this.terminals.get(id) === ptyProcess) {
                this.events.emit('exited', id, { by: 'program', exitCode, signal: signal || undefined })
            }
        })

        this.terminals.set(id, ptyProcess)
        this.sizes.set(id, { cols, rows })
        this.events.emit('created', id, cols, rows)
    }

    private noteAttached(id: string, pty: unknown): void {
        const last = this.attachedPtys.get(id)
        this.attachedPtys.set(id, pty)
        if (last !== pty) {
            this.typed.delete(id)
            this.lineOpen.delete(id)
        }
        if (last !== undefined && last !== pty) this.events.emit('replaced', id)
    }

    /** A pty chunk, after the wipe guard, to every reader. */
    private deliverOutput(id: string, data: string): void {
        // Store in preview buffer
        this.appendToBuffer(id, data)
        this.enqueueOutput(id, data)
        this.cliTracker?.noteOutput(id, data)
        // Additive hook: notify LoopManager (or any observer) of raw output.
        // No-op when unset; does not affect existing rendering behavior.
        this.onOutput?.(id, data)
        this.events.emit('output', id, data)
    }

    private clearWipeGuard(id: string): void {
        const wipe = this.wipeGuards.get(id)
        if (wipe?.timer) clearTimeout(wipe.timer)
        this.wipeGuards.delete(id)
    }

    /**
     * Queue a pty chunk for batched delivery to the renderer(s).
     * Flushes after OUTPUT_FLUSH_MS, or immediately past OUTPUT_FLUSH_BYTES.
     */
    private enqueueOutput(id: string, data: string): void {
        this.queueForViews(id, data)
    }

    private hostSizeOf(id: string, size: { cols: number; rows: number } | undefined): HostSize | undefined {
        const lentTo = this.lentSizes.get(id)
        return size && { cols: size.cols, rows: size.rows, ...(lentTo ? { lentTo } : {}) }
    }

    /** From this point of its output on, a session is drawn at the size another Mac gives it — or at its box's again. */
    private tellHostSize(id: string): void {
        const size = this.sizes.get(id)
        if (!size) return
        this.queueForViews(id, { hostSize: this.attachOnlyPtys.has(id) || this.lentSizes.has(id) ? this.hostSizeOf(id, size)! : null })
        this.flushOutput(id)
    }

    private queueForViews(id: string, data: ViewItem): void {
        let pending = this.pendingOutput.get(id)
        if (!pending) {
            pending = { chunks: [], bytes: 0, timer: null }
            this.pendingOutput.set(id, pending)
        }
        pending.chunks.push(data)
        if (typeof data === 'string') pending.bytes += data.length

        // A view is drawing its snapshot; releaseHold sends all of this at once.
        if (this.holds.has(id)) return

        if (pending.bytes >= OUTPUT_FLUSH_BYTES) {
            this.flushOutput(id)
            return
        }
        if (!pending.timer) {
            pending.timer = setTimeout(() => this.flushOutput(id), OUTPUT_FLUSH_MS)
        }
    }

    private flushOutput(id: string): void {
        const pending = this.pendingOutput.get(id)
        if (!pending) return
        if (pending.timer) {
            clearTimeout(pending.timer)
            pending.timer = null
        }
        if (pending.chunks.length === 0 || this.holds.has(id)) return

        const chunks = pending.chunks
        pending.chunks = []
        pending.bytes = 0
        let output = ''
        for (const chunk of chunks) {
            if (typeof chunk === 'string') {
                output += chunk
                continue
            }
            if (output) this.sendOutput(id, output)
            output = ''
            for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send(`terminal-host-size-${id}`, chunk.hostSize)
        }
        if (output) this.sendOutput(id, output)
    }

    private sendOutput(id: string, data: string): void {
        const windows = BrowserWindow.getAllWindows()
        windows.forEach(win => {
            if (!win.isDestroyed()) {
                win.webContents.send(`terminal-output-${id}`, data)
            }
        })
        for (const sink of this.remoteSinks.get(id) ?? []) {
            try {
                sink(data)
            } catch (e) {
                console.warn(`[TerminalManager] remote view of ${id} failed:`, e)
            }
        }
    }

    private clearPendingOutput(id: string): void {
        const pending = this.pendingOutput.get(id)
        if (pending?.timer) {
            clearTimeout(pending.timer)
        }
        this.pendingOutput.delete(id)
    }
}

/** Seconds since process `pid` started (`ps` etime `[[dd-]hh:]mm:ss`), or null when it cannot be read. */
export function processAgeSeconds(pid: string): Promise<number | null> {
    if (!/^\d+$/.test(pid)) return Promise.resolve(null)
    return new Promise((resolve) => {
        execFile('ps', ['-o', 'etime=', '-p', pid], (error, stdout) => {
            const m = /^\s*(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)\s*$/.exec(stdout)
            resolve(error || !m ? null : Number(m[1] ?? 0) * 86_400 + Number(m[2] ?? 0) * 3_600 + Number(m[3]) * 60 + Number(m[4]))
        })
    })
}
