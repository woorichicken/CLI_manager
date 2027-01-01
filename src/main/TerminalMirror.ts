import { readOpencodePanel } from './opencodePanel'
import type { OpenCodeFrame } from './opencodePrompt'
import type { IBuffer, IBufferCell, IBufferLine, Terminal as HeadlessTerminal } from '@xterm/headless'
// Imported by file, not by package name: @xterm/headless 6.0.0 points its
// "module" field at lib/xterm.mjs, which the package does not ship, and
// electron-vite resolves "module" first. The file path is its real CommonJS
// build and gets bundled — it must be, because electron-builder.yml ships only
// an allowlist of node_modules, so a runtime require would crash the packaged app.
import { Terminal } from '@xterm/headless/lib-headless/xterm-headless.js'
// Same reason as above: bundled by file so the packaged app does not need it in node_modules.
import { SerializeAddon } from '@xterm/addon-serialize/lib/addon-serialize.js'
import { serializeTerminal } from '../shared/terminalSnapshot'
import { runStyle, sameRunStyle, trimLineEnd, lineText, STYLED_LINE_CELLS, type CellColor, type CellStyle, type StyledLine, type TailLine } from '../shared/terminalStyle'
import { TerminalManager } from './TerminalManager'
import { codexWorkingRow, isAgyCancelFooter, isBusyRow, inputBoxRules, isInputBoxRule, rowsWithoutSnow, ScreenSummary, screenRetry, screenShowsBusy, screenShowsIdleInputBox, screenShowsRunningAgents, screenShowsUnusedInputBox, screenSummary } from './screenLines'
import { asksToProceed, readPrompt, readTimedApproval, type TimedApproval } from './promptScreen'
import type { AgentRetry } from '../shared/conversation'
import { resizeKeepingBottom } from '../shared/terminalResize'
import { keepDrawing, type CopyDamage, type TerminalCopy } from '../shared/terminalCopy'
import { wrappedRowCells } from '../shared/terminalWrap'
import { EraseStatsWindow, type EraseStatsSnapshot, formatEraseStats, formatEraseStatsForResize } from './eraseStats'
import type { ResizeBufferDelta } from './TerminalEventLog'

/**
 * Keeps a headless xterm copy of every terminal in the main process.
 *
 * Two readers depend on it:
 *  - the Control API, so an AI can read the screen the way the user sees it;
 *  - terminal history. The renderer's xterm dies with the renderer (a crash
 *    under memory pressure, a closed window) while the ptys live on, so a new
 *    window redraws from here instead of starting blank. Snapshots written to
 *    disk from here also bring history back after a force-quit.
 *
 * Why a terminal emulator instead of the raw output: agent CLIs are TUIs that
 * redraw in place with cursor movement. Stripping escape codes from the byte
 * stream yields every intermediate frame glued together; replaying it through
 * an emulator yields the final screen.
 *
 * Every terminal gets a mirror from the moment its pty starts, because a mirror
 * only knows what was printed after it was attached. Asking the program to
 * repaint instead would send SIGWINCH, which leaves repaint debris in the
 * user's scrollback.
 */

/** Pty size before the renderer reports the real one. Matches TerminalView's fallback. */
const DEFAULT_COLS = 80
const DEFAULT_ROWS = 30

/**
 * How much history a mirror keeps — and so what a new window or a restart can
 * bring back. Also the most `read_output --tail` can return.
 * Measured 2026-10-13 (fully-filled mirror): heap 0.86MB plus the line buffers,
 * which scale with width — RSS ~2.5MB at 80 columns, ~8MB at 200.
 */
const MIRROR_SCROLLBACK = 2000
/** How many coloured cells, and how many letters of text, one read-only copy of a tail takes at most. */
const STYLED_TAIL_CELLS = 65536
const STYLED_TAIL_TEXT = 1_000_000

/**
 * A turn in progress is read from the agent's spinner row (`isBusyRow` — "esc to interrupt", or
 * Claude Code 2.1.318's bare spinner). Output alone is not enough: a model can think for a while
 * without the screen changing much.
 */

/**
 * A question the agent cannot get past without an answer: permission prompts,
 * folder-trust checks and selection menus. Read from the screen so it works
 * without hooks. Typing a prompt into one of these is dangerous — Enter picks
 * whatever option is highlighted — so the API refuses text while one is shown.
 *
 * Checked against Claude Code 2.1 (trust dialog: "Yes, I trust this folder",
 * footer "Enter to confirm · Esc to cancel") and Codex approval prompts. Codex
 * asks about a new folder in its own words ("Do you trust the contents of this
 * directory?" … "Press enter to continue"); missing it once let a first prompt
 * be typed into that dialog and vanish while the API reported it sent.
 */
const AWAITING_INPUT_PATTERNS = [
    /Enter to confirm/i,
    /Esc to cancel/i,
    /trust this folder/i,
    /Do you trust the contents of this directory/i,
    /Press enter to continue/i,
    /Do you want to (proceed|make|create|allow|run)/i,
    /No, and tell Claude what to do differently/,
    /Would you like to (run|make|apply)/i,
    /\bYes, proceed\b/i,
    // Claude Code's first-run menus (2.1.351, recorded with an empty CLAUDE_CONFIG_DIR): the theme picker, the login method
    /Select login method:/,
    /↑\/↓ to navigate · enter to continue/,
    // Antigravity CLI's dialogs (agy 1.5.16, recorded 2026-11-25): its question, its permission prompt,
    // its folder-trust question. Its slash menu (`enter Select · tab Complete`) asks nothing.
    /↑\/↓ Navigate · (?:enter Select · esc Skip|tab Amend|enter Confirm)/,
    // OpenCode's question (`↑↓ select  enter submit  esc dismiss`, opencode 1.18.15 recorded 2026-11-27) and its
    // permission prompt (herdr manifests/opencode.toml, Apache-2.0 — not recorded here)
    // — inside its `┃` panel: the same words quoted in an answer are no dialog (Codex review)
    /┃\s*(?:⇆ tab\s+)?↑↓ select\s+enter (?:submit|confirm|toggle)\s+esc dismiss/,
    /┃\s*⇆ tab\s+enter submit\s+esc dismiss/,
    /┃\s*enter submit\s+esc close/,
    /┃\s*△ Permission required/
]

/**
 * Codex 0.17x's own selection menus — the update offer, «Switch to gpt-6-luna?», the /model and effort
 * pickers — end on this footer and may name no question words above; their `› 1.` row read as typed text
 * (fb-1123 0adc1255). Only as the screen's last line: an answer quoting the words is no menu.
 */
const CODEX_MENU_FOOTER = /^\s*enter (?:(?:select|default)\b.*\besc back|continue · esc skip)\s*$/i

/** Parsing normally finishes in milliseconds: this long without any is a mirror that does not follow its terminal, or a disposed one. */
const FLUSH_TIMEOUT_MS = 1000
/** A timer this much later than asked says the process was blocked (or the Mac slept): the parser had no turn either. */
const FLUSH_LATE_MS = 100
const FLUSH_MAX_WAITS = 10
const AWAITED_SCREEN_POLL_MS = 25

/**
 * Sequences that take the cursor back to rows already drawn (CUP, HVP, VPA, CUU, CPL, save/restore, reverse index): a
 * program repainting its screen needs one, printing the next line does not. Erasing to the end of a row (CSI K) is not
 * here: coloured grep output has it on every line. Clearing the whole screen (CSI 2 J, CSI ? 2 J) is: it scrolls the
 * rows away itself, and a program writing on the first row again needs only a carriage return after it.
 */
const REPAINT_SEQUENCES = { csi: ['H', 'f', 'd', 'A', 'F', 'u'], eraseDisplay: 2, esc: ['7', '8', 'M'] }

/** The shortest quiet time a caller of the Control API can ask for. */
export const MIN_QUIET_MS = 200

/**
 * Rows scrolled this soon after such a sequence belong to the repaint, which can arrive in several chunks. At half the
 * shortest quiet time, a shell repeating one line at a steady pace after `clear` has a row counted before any quiet time
 * runs out; at an uneven pace it can read idle early, by less than this window.
 */
const REPAINT_WINDOW_MS = MIN_QUIET_MS / 2

/** Erase in Display (CSI Ps J) with Ps = 3 deletes the scrollback, not just the screen. */
const ERASE_SCROLLBACK_PARAM = 3

/** Agent dialogs put the question a few lines above the options at the bottom. */
const QUESTION_REGION_LINES = 15
const CLAUDE_FOOTER_ROWS = 4

/** What an agent's input box currently holds, split by how it is drawn. */
export interface InputBox {
    /** Text drawn normally — what was typed (by the user or the API). */
    typed: string
    /** Text drawn dim — the agent's suggestion for the next prompt, never typed by anyone. */
    suggestion: string
    /**
     * Only the box's bottom rule is on screen: a draft taller than the screen pushed its top rule
     * and its `❯` row off (ovis claudeInputBox "clipped", MIT). Nothing is read; it is not empty.
     */
    clipped?: boolean
    hiddenAbove?: boolean // Claude shows the bottom of the draft under an “↑ N more” rule.
    /** Rows of the box that hold typed text: Ctrl+K and Ctrl+U clear one. */
    typedRows?: number
    /** Rows between the box's rules, blank ones too: clearing the whole draft goes through each. */
    boxRows?: number
    /** `typed` with a line break in place of the space where the box may have cut a word to wrap it; only when there is such a row. */
    typedWithCuts?: string
    /** The single slash word still below OpenCode's no-match menu, before dim text is filtered. */
    unmatchedCommand?: string
    /** A single slash word in the OpenCode composer, with no menu or other draft rows. */
    completedCommand?: string
}

/** Claude hides the top of a long draft: what it still shows is the end of `text`, so `text` has not left the box. */
export const showsTailOf = (box: Pick<InputBox, 'typed' | 'hiddenAbove'>, text: string): boolean =>
    !!box.hiddenAbove && !!box.typed && text.replace(/\s/g, '').endsWith(box.typed.replace(/\s/g, ''))

/** Where `words` (single spaces) end in `shown` read from `from`; -1 when it holds other words. A cut there is a space or nothing. */
function endOfWords(shown: string, words: string, from: number): number {
    let at = from
    for (let i = 0; i < words.length; i++) {
        if (shown[at] === '\n') {
            at++
            if (words[i] === ' ') continue
        }
        if (shown[at++] !== words[i]) return -1
    }
    return at
}

/** The box holds `text` and nothing else, however its rows wrap. */
export const holdsOnly = (box: Pick<InputBox, 'typed' | 'typedWithCuts'>, text: string): boolean => {
    const shown = box.typedWithCuts ?? collapseSpaces(box.typed)
    return shown !== '' && endOfWords(shown, collapseSpaces(text), 0) === shown.length
}

/** `words` (single spaces) stand somewhere in the box, however its rows wrap. */
export const holdsWords = (box: Pick<InputBox, 'typed' | 'typedWithCuts'>, words: string): boolean => {
    const cut = box.typedWithCuts
    if (box.typed.includes(words)) return true
    if (cut === undefined) return false
    for (let from = 0; from < cut.length; from++) if (endOfWords(cut, words, from) >= 0) return true
    return false
}

/** What reads the mirror through a narrow slice of it. Only `false` says that the screen is behind. */
export interface Flushes {
    flush(id: string): Promise<boolean | void>
}

const damageOf = ({ copy }: Mirror): { damage?: CopyDamage } => {
    const damage = copy.damage()
    return damage ? { damage } : {}
}

const isStalled = (mirror: Mirror): boolean => mirror.stalledAt !== null && mirror.stalledAt === mirror.parsedCount

interface Mirror {
    term: HeadlessTerminal
    copy: TerminalCopy
    serializer: SerializeAddon
    lastOutputAt: number
    lastScreenChangeAt: number
    screenText: string
    /** What `showsRunningAgents` read on this screen; null once the screen was drawn on. */
    agentsRun: boolean | null
    rowsScrolled: boolean
    /** When the program last went back over its screen; the rows may arrive in a later chunk than the cursor move. */
    lastRepaintAt: number
    parsedCount: number
    /** how many output chunks arrived: two in the same millisecond still differ (lastOutputAt does not) */
    outputCount: number
    snapshotVersion: number
    /** `parsedCount` when a flush gave up on it; it is behind for as long as that number stays. */
    stalledAt: number | null
    /** since when its host was seen owing the screen (`TerminalManager.awaitsScreen`); null once it came */
    awaitingSince: number | null
    exited: boolean
    /** Attached to a pty that was already running, so earlier output is missing. */
    partial: boolean
    /** The title the program set (OSC 0/2): OpenCode names its session there (`OC | <title>`). Null until set. */
    title: string | null
    /** Per-second CSI move/erase counts over the last 60s (numbers only, no text). */
    eraseStats: EraseStatsWindow
    /** How many snapshots it took over: a size queued before one belongs to what that snapshot replaced. */
    adopted: number
    /** Suppresses erase-stats recording while replaying saved history + marker in seed(). */
    seeding: boolean
}

export interface MirrorResizeEvent {
    cols: number
    rows: number
    delta: ResizeBufferDelta
    /** Pre-resize 60s CSI summary folded onto `resized` detail; omitted when all counters are 0. */
    eraseStats?: string
}

export interface SnapshotOptions {
    /**
     * For a pty that no longer exists: drop terminal modes and the alternate
     * screen, which describe a program that will not be there to use them.
     */
    forDisk?: boolean
}

/**
 * Escape sequences that redraw a terminal, and the size they were taken at.
 * Replay them at that size: on a terminal with more or fewer rows, lines that
 * were in scrollback land on screen (or the reverse), and the next agent
 * repaint erases whatever is on screen.
 */
export interface TerminalSnapshot {
    data: string
    cols: number
    rows: number
    damage?: CopyDamage
}

export class TerminalMirror {
    private readonly mirrors = new Map<string, Mirror>()
    private readonly parsedListeners = new Set<(id: string) => void>()

    /**
     * The program in a terminal deleted its scrollback (CSI 3 J). Read from the
     * mirror's parser rather than the raw stream, so a sequence split across
     * two pty chunks is still seen. The default handler still runs.
     */
    public onScrollbackErased?: (id: string) => void

    /**
     * The mirror applied a pty resize: carries the buffer length / baseY delta
     * across the resize and the pre-resize 60s control-sequence stats.
     */
    public onResized?: (id: string, info: MirrorResizeEvent) => void

    constructor(private readonly terminals: TerminalManager, private readonly now: () => number = Date.now) {
        terminals.events.on('created', (id, cols, rows) => {
            // Runs before the new pty's first output is delivered, so a mirror
            // attached here sees everything.
            this.attach(id)
            const mirror = this.mirrors.get(id)
            if (!mirror) return
            mirror.exited = false
            mirror.partial = false
            mirror.stalledAt = null
            // In-place restart reuses the mirror; drop the previous run's CSI stats.
            mirror.eraseStats.reset()
            this.resize(mirror, cols, rows)
        })
        terminals.events.on('resized', (id, cols, rows, afterOutput) => {
            const mirror = this.mirrors.get(id)
            if (!mirror) return
            if (!afterOutput) return this.applyResize(id, mirror, cols, rows)
            const { adopted } = mirror
            mirror.term.write('', () => {
                if (this.mirrors.get(id) === mirror && mirror.adopted === adopted) this.applyResize(id, mirror, cols, rows)
            })
        })
        terminals.events.on('output', (id, data) => {
            const mirror = this.mirrors.get(id)
            if (!mirror) return
            mirror.lastOutputAt = this.now()
            mirror.outputCount++
            mirror.term.write(data, () => {
                if (this.mirrors.get(id) !== mirror) return
                if (this.refreshScreen(id, mirror)) mirror.lastScreenChangeAt = this.now()
                mirror.parsedCount++
                this.notifyParsed(id)
            })
        })
        terminals.events.on('exited', (id) => {
            const mirror = this.mirrors.get(id)
            if (mirror) mirror.exited = true
        })
    }

    /** Start mirroring. Call before the pty exists to capture everything it prints. */
    attach(id: string, size?: { cols: number; rows: number }): void {
        if (this.mirrors.has(id)) return
        const initial = size ?? this.terminals.getSize(id) ?? { cols: DEFAULT_COLS, rows: DEFAULT_ROWS }
        const term = new Terminal({
            cols: initial.cols,
            rows: initial.rows,
            scrollback: MIRROR_SCROLLBACK,
            // Same as the renderer's xterm (TerminalView): a full clear pushes the
            // screen into scrollback instead of erasing it. Without it the two
            // copies of history drift apart on every CLI repaint.
            scrollOnEraseInDisplay: true,
            allowProposedApi: true
        })
        const serializer = new SerializeAddon()
        term.loadAddon(serializer)
        const eraseStats = new EraseStatsWindow()
        const mirror: Mirror = {
            term, copy: keepDrawing(term, undefined, this.now), serializer, lastOutputAt: 0, outputCount: 0, parsedCount: 0, stalledAt: null, awaitingSince: null,
            lastScreenChangeAt: 0, snapshotVersion: 0, screenText: '', agentsRun: null, rowsScrolled: false, lastRepaintAt: 0, exited: false,
            partial: this.terminals.hasTerminal(id), title: null, eraseStats, seeding: false, adopted: 0
        }
        term.onResize(() => this.refreshScreen(id, mirror))
        term.onScroll(() => { mirror.rowsScrolled = true })
        const noteRepaint = (): false => {
            mirror.lastRepaintAt = mirror.lastOutputAt
            return false
        }
        term.buffer.onBufferChange(noteRepaint)
        for (const final of REPAINT_SEQUENCES.csi) term.parser.registerCsiHandler({ final }, noteRepaint)
        for (const prefix of ['', '?']) {
            term.parser.registerCsiHandler({ prefix, final: 'J' }, (params) =>
                csiParam(params) === REPAINT_SEQUENCES.eraseDisplay && noteRepaint())
        }
        for (const final of REPAINT_SEQUENCES.esc) term.parser.registerEscHandler({ final }, noteRepaint)
        // All CSI handlers return false so xterm's default rendering runs unchanged.
        // Uses lastOutputAt (updated once per output chunk) to avoid Date.now() per CSI sequence.
        term.parser.registerCsiHandler({ final: 'A' }, (params) => {
            if (!mirror.seeding) eraseStats.recordCuu(csiParam(params), mirror.lastOutputAt || this.now(), term.cols, term.rows)
            return false
        })
        term.parser.registerCsiHandler({ final: 'B' }, (params) => {
            if (!mirror.seeding) eraseStats.recordCud(csiParam(params), mirror.lastOutputAt || this.now(), term.cols, term.rows)
            return false
        })
        term.parser.registerCsiHandler({ final: 'K' }, (params) => {
            if (!mirror.seeding) eraseStats.recordEl(csiParam(params), mirror.lastOutputAt || this.now(), term.cols, term.rows)
            return false
        })
        term.parser.registerCsiHandler({ final: 'J' }, (params) => {
            const param = csiParam(params)
            if (!mirror.seeding) eraseStats.recordEd(param, mirror.lastOutputAt || this.now(), term.cols, term.rows)
            if (param === ERASE_SCROLLBACK_PARAM) this.onScrollbackErased?.(id)
            return false
        })
        term.onTitleChange((title) => {
            mirror.title = title
        })
        this.mirrors.set(id, mirror)
    }

    /**
     * Lays history from a previous run into a fresh mirror, followed by a
     * marker line, before the new pty prints anything. Resolves once both are
     * parsed — the caller must not start the pty earlier, or its first output
     * would land above the marker.
     *
     * The restored lines and the marker end up in scrollback, with the screen
     * left empty. Agent TUIs (Claude Code) repaint by erasing every row on
     * screen — measured with a real `claude --resume`: restored lines still
     * on screen and the marker were wiped on the first repaint.
     */
    seed(
        id: string,
        size: { cols: number; rows: number },
        history: string,
        marker: string,
        takenAt?: { cols: number; rows: number }
    ): Promise<void> {
        // A history that says the size it was serialized at is replayed at that size, then resized like any other
        // resize (rendering invariant 6) — replayed at another width its absolute moves land elsewhere.
        this.attach(id, takenAt ?? size)
        const mirror = this.mirrors.get(id)
        if (!mirror) return Promise.resolve()
        mirror.seeding = true
        return new Promise((resolve) => {
            mirror.term.write(history, () => {
                this.resize(mirror, size.cols, size.rows)
                // The saved cursor may sit inside the old screen (an agent's
                // input box); writing the marker there would overwrite it.
                // A full clear (with scrollOnEraseInDisplay) moves everything into scrollback.
                mirror.term.write(cursorBelowContent(mirror.term) + marker + '\x1b[2J\x1b[H', () => {
                    this.refreshScreen(id, mirror)
                    mirror.seeding = false
                    mirror.eraseStats.reset()
                    resolve()
                })
            })
        })
    }

    /**
     * A pty the terminal daemon kept running while the app was away (decision 0023): its history, serialized by the
     * daemon's copy, becomes this mirror's starting point — no marker and no clear, because the program is still
     * running and its screen is current. Resolves once parsed; the caller releases the held output after that.
     */
    adopt(id: string, size: { cols: number; rows: number }, history: string, title: string | null = null, damage: CopyDamage | null = null): Promise<void> {
        const isRefilled = this.mirrors.has(id)
        this.attach(id, size)
        const mirror = this.mirrors.get(id)
        if (!mirror) return Promise.resolve()
        // The serialized history has no title in it: OpencodeSessionSync reads OpenCode's session name there (R4).
        mirror.title = title
        mirror.adopted++
        mirror.stalledAt = null
        mirror.awaitingSince = null
        mirror.seeding = true
        return new Promise((resolve) => {
            let shown: string | undefined
            // in the queue: output still waiting there belongs to the screen this one replaces
            mirror.term.write('', () => {
                if (isRefilled) {
                    shown = mirror.screenText
                    mirror.term.reset()
                }
                this.resize(mirror, size.cols, size.rows)
                mirror.copy.restored(null)
            })
            mirror.term.write(history, () => {
                if (damage) mirror.copy.restored(damage)
                this.refreshScreen(id, mirror)
                mirror.seeding = false
                mirror.eraseStats.reset()
                if (shown !== undefined && shown !== mirror.screenText) mirror.snapshotVersion++
                resolve()
            })
        })
    }

    /**
     * A new program starts where the last one's screen stands: what a failed step left unknown was about that one. The
     * history stays. True when it was how things are drawn: the text was laid down again without it, and the views have to
     * be drawn again too.
     */
    async startOver(id: string): Promise<boolean> {
        const mirror = this.mirrors.get(id)
        if (!mirror) return false
        // the shell waits for this: nothing left to draw and nothing lost is the rule
        if (!mirror.seeding && mirror.parsedCount === mirror.outputCount && !mirror.copy.damage()) return false
        await this.flush(id)
        return new Promise((resolve) => {
            // a disposed mirror never calls back, and the new shell waits for this
            const timer = setTimeout(() => resolve(false), FLUSH_TIMEOUT_MS)
            const done = (relaid: boolean): void => {
                clearTimeout(timer)
                resolve(relaid)
            }
            mirror.term.write('', () => {
                const damage = mirror.copy.damage()
                if (!damage) return done(false)
                const history = damage === 'modes' ? this.serialize(mirror, { forDisk: true }).data : null
                if (history !== null) mirror.term.reset()
                mirror.copy.restored(null)
                if (history === null) return done(false)
                mirror.seeding = true
                mirror.term.write(history, () => {
                    this.refreshScreen(id, mirror)
                    mirror.seeding = false
                    mirror.eraseStats.reset()
                    done(true)
                })
            })
        })
    }

    private serialize(mirror: Mirror, options: SnapshotOptions = {}): TerminalSnapshot {
        return {
            data: serializeTerminal(mirror.serializer, mirror.term, {
                scrollback: MIRROR_SCROLLBACK,
                excludeModes: options.forDisk,
                excludeAltBuffer: options.forDisk
            }),
            cols: mirror.term.cols,
            rows: mirror.term.rows,
            ...damageOf(mirror)
        }
    }

    /**
     * The terminal's history and screen as escape sequences that redraw it.
     * Serialized inside a write callback, so the result holds exactly the
     * output written before this call — the caller can hold back later output
     * and send it after the snapshot without gaps or repeats.
     */
    snapshot(id: string, options: SnapshotOptions = {}): Promise<TerminalSnapshot | null> {
        const mirror = this.mirrors.get(id)
        if (!mirror) return Promise.resolve(null)
        const serialize = (): TerminalSnapshot => this.serialize(mirror, options)
        return new Promise((resolve) => {
            // A mirror disposed mid-flush never calls back; serialize what it has.
            const timer = setTimeout(() => resolve(this.mirrors.has(id) ? serialize() : null), FLUSH_TIMEOUT_MS)
            mirror.term.write('', () => {
                clearTimeout(timer)
                resolve(serialize())
            })
        })
    }

    /** Cmd+K cleared the terminal on screen; history must not bring it back. */
    clear(id: string): void {
        const mirror = this.mirrors.get(id)
        if (!mirror) return
        mirror.term.clear()
        this.refreshScreen(id, mirror)
    }

    /** True when output is missing from it: printed before the mirror was attached, or received and not parsed any more. */
    isPartial(id: string): boolean {
        const mirror = this.mirrors.get(id)
        return !!mirror && (mirror.partial || isStalled(mirror) || !mirror.copy.isCurrent() || this.awaitsScreen(id))
    }

    /** Output was received that the mirror does not show yet. */
    isBehind(id: string): boolean {
        const mirror = this.mirrors.get(id)
        return !!mirror && (mirror.parsedCount !== mirror.outputCount || isStalled(mirror) || !mirror.copy.isCurrent() || this.awaitsScreen(id))
    }

    /** Since when the screen shown is not the terminal's: a step of it was lost, its host was first seen owing the screen, or its last output. Null: it is. */
    behindSince(id: string): number | null {
        if (!this.isBehind(id)) return null
        const mirror = this.mirrors.get(id)!
        // neither moves on with the output that still comes
        const since = [mirror.awaitingSince, mirror.copy.lostSince()].filter((at) => at !== null)
        return since.length > 0 ? Math.min(...since) : mirror.lastOutputAt
    }

    private awaitsScreen(id: string): boolean {
        const awaits = this.terminals.awaitsScreen?.(id) === true
        const mirror = this.mirrors.get(id)
        if (mirror) mirror.awaitingSince = awaits ? (mirror.awaitingSince ?? Date.now()) : null
        return awaits
    }

    /** Waits for a screen its host owes. False only while it is still owed: what ends the wait needs no output after it. */
    private async screenArrived(id: string, mirror: Mirror): Promise<boolean> {
        while (this.mirrors.get(id) === mirror && this.awaitsScreen(id)) {
            if (Date.now() - mirror.awaitingSince! >= FLUSH_TIMEOUT_MS) return false
            const asked = Date.now()
            await new Promise((resolve) => setTimeout(resolve, AWAITED_SCREEN_POLL_MS))
            const late = Date.now() - asked - AWAITED_SCREEN_POLL_MS
            if (late >= FLUSH_LATE_MS && mirror.awaitingSince !== null) mirror.awaitingSince += late
        }
        return true
    }

    detach(id: string): void {
        const mirror = this.mirrors.get(id)
        if (!mirror) return
        mirror.term.dispose()
        this.mirrors.delete(id)
    }

    has(id: string): boolean {
        return this.mirrors.has(id)
    }

    lastOutputAt(id: string): number {
        return this.mirrors.get(id)?.lastOutputAt ?? 0
    }

    /** Null for incomplete screens, including writes that xterm has yet to parse. */
    lastScreenChangeAt(id: string): number | null {
        const mirror = this.mirrors.get(id)
        if (!mirror || mirror.partial || mirror.seeding || mirror.parsedCount !== mirror.outputCount) return null
        return mirror.lastScreenChangeAt
    }

    /** True when output changed the screen: its text, or identical rows printed below the last one. A repaint is neither. */
    private refreshScreen(id: string, mirror: Mirror): boolean {
        const text = rowsWithoutSnow(this.screen(id)).join('\n')
        const repainting = mirror.lastOutputAt - mirror.lastRepaintAt < REPAINT_WINDOW_MS
        const printedRows = mirror.rowsScrolled && !repainting && mirror.term.buffer.active.type === 'normal'
        const changed = printedRows || text !== mirror.screenText
        mirror.screenText = text
        mirror.agentsRun = null
        mirror.rowsScrolled = false
        return changed
    }

    /** Output chunks so far — a change test that two chunks in one millisecond do not fool. */
    outputCount(id: string): number {
        return this.mirrors.get(id)?.outputCount ?? 0
    }

    snapshotVersion(id: string): number {
        return this.mirrors.get(id)?.snapshotVersion ?? 0
    }

    hasExited(id: string): boolean {
        return this.mirrors.get(id)?.exited ?? false
    }

    /** The program asked for bracketed paste, so multi-line text can be sent as one paste. */
    bracketedPaste(id: string): boolean {
        return this.mirrors.get(id)?.term.modes.bracketedPasteMode ?? false
    }

    /** The visible screen, one string per row, trailing blank rows dropped. */
    screen(id: string): string[] {
        const mirror = this.mirrors.get(id)
        if (!mirror) return []
        const buffer = mirror.term.buffer.active
        const lines: string[] = []
        for (let row = 0; row < mirror.term.rows; row++) {
            lines.push(buffer.getLine(buffer.viewportY + row)?.translateToString(true) ?? '')
        }
        return trimTrailingBlank(lines)
    }

    opencodePrompt(id: string, session: string): OpenCodeFrame | null {
        const buffer = this.mirrors.get(id)?.term.buffer.active
        if (!buffer) return null
        const frame = readOpencodePanel(buffer, session)
        return frame && !this.opencodeWindow(id) ? frame : null
    }

    /** Only known continuation prompts are read from the screen; ordinary prompt themes are arbitrary. */
    hasContinuationPrompt(id: string): boolean {
        const mirror = this.mirrors.get(id)
        if (!mirror) return false
        const buffer = mirror.term.buffer.active
        const line = buffer.getLine(buffer.baseY + buffer.cursorY)?.translateToString(false, 0, buffer.cursorX).trim() ?? ''
        return /^(?:>|dquote>|quote>|cmdsubst>|bquote>|heredoc>|pipe>|then>|else>|for>|while>|function>|do>|case>)$/.test(line)
    }

    /** A full-screen program (vim, less) has the alternate screen. */
    usesWholeScreen(id: string): boolean {
        return this.mirrors.get(id)?.term.buffer.active.type === 'alternate'
    }

    /** The rows that end at the cursor's, as text — what a prompt check reads. */
    rowsToCursor(id: string, count: number): string[] {
        const mirror = this.mirrors.get(id)
        if (!mirror) return []
        const buffer = mirror.term.buffer.active
        const last = buffer.baseY + buffer.cursorY
        const rows: string[] = []
        for (let row = Math.max(0, last - count + 1); row <= last; row++) rows.push(buffer.getLine(row)?.translateToString(true) ?? '')
        return rows
    }

    /** The line the cursor is on, up to the cursor: a wrapped one whole, without what a prompt draws at the right edge. */
    lineToCursor(id: string): string {
        const mirror = this.mirrors.get(id)
        if (!mirror) return ''
        const buffer = mirror.term.buffer.active
        const last = buffer.baseY + buffer.cursorY
        let text = buffer.getLine(last)?.translateToString(false, 0, buffer.cursorX) ?? ''
        for (let row = last; row > 0 && buffer.getLine(row)?.isWrapped; row--) text = wrappedRowText(buffer, row - 1) + text
        return text
    }

    /** One line about the session: the agent's recap above its input box, else the last row worth reading. */
    summary(id: string): ScreenSummary {
        const mirror = this.mirrors.get(id)
        if (!mirror) return { text: '', isRecap: false }
        const buffer = mirror.term.buffer.active
        const rows: string[] = []
        for (let row = 0; row < mirror.term.rows; row++) {
            const line = buffer.getLine(buffer.viewportY + row)
            // Untrimmed, so a space printed at the wrap survives the join below.
            const text = wrappedRowText(buffer, buffer.viewportY + row)
            // A row the terminal wrapped continues the one above: a long prompt
            // would otherwise read as its last fragment.
            if (line?.isWrapped && rows.length > 0) rows[rows.length - 1] += text
            else rows.push(text)
        }
        return screenSummary(rows)
    }

    /** The last `count` lines of scrollback plus screen, trailing blank rows dropped. */
    tail(id: string, count: number): string[] {
        const mirror = this.mirrors.get(id)
        if (!mirror) return []
        const buffer = mirror.term.buffer.active
        const lines: string[] = []
        for (let i = 0; i < buffer.length; i++) {
            lines.push(buffer.getLine(i)?.translateToString(true) ?? '')
        }
        return trimTrailingBlank(lines).slice(-count)
    }

    /**
     * Like `tail`, but a line the terminal wrapped is joined back into one, so
     * text split by the wrap stays whole. A program that breaks rows itself
     * (zsh's line editor does for a long typed command) leaves no wrap flag;
     * the feedback masker deals with those cuts (maskSecrets).
     */
    logicalTail(id: string, count: number): string[] {
        const mirror = this.mirrors.get(id)
        if (!mirror) return []
        const buffer = mirror.term.buffer.active
        const lines: string[] = []
        for (let i = 0; i < buffer.length; i++) {
            const line = buffer.getLine(i)
            // Untrimmed: trimming would drop a space printed at the wrap. A row that wraps is not
            // always full — a wide character that does not fit leaves its last cell empty, and
            // wrappedRowText does not read it.
            const text = wrappedRowText(buffer, i)
            if (line?.isWrapped && lines.length > 0) lines[lines.length - 1] += text
            else lines.push(text)
        }
        return trimTrailingBlank(lines.map((text) => text.trimEnd())).slice(-count)
    }

    /**
     * `logicalTail` with the colours and marks the program drew, for a read-only copy of the screen. Read from the
     * bottom up, only as far as `count` lines need: a full history is ten times the rows a panel shows. Each line comes
     * whole as text, for the mask; its colours are read only for its last `STYLED_LINE_CELLS` cells (a minified file
     * catted is one line of thousands of rows), and a read stops at `STYLED_TAIL_CELLS` coloured cells or
     * `STYLED_TAIL_TEXT` letters.
     */
    styledLogicalTail(id: string, count: number): TailLine[] {
        const mirror = this.mirrors.get(id)
        if (!mirror) return []
        const buffer = mirror.term.buffer.active
        const cell = buffer.getNullCell()
        const rowsPerLine = Math.ceil(STYLED_LINE_CELLS / Math.max(1, mirror.term.cols)) + 1
        const lines: TailLine[] = []
        let cells = 0
        let letters = 0
        let row = buffer.length - 1
        while (row >= 0 && lines.length < count && cells < STYLED_TAIL_CELLS && letters < STYLED_TAIL_TEXT) {
            let start = row
            while (start > 0 && buffer.getLine(start)?.isWrapped) start--
            const first = Math.max(start, row - rowsPerLine + 1)
            let head = ''
            for (let r = start; r < first; r++) head += wrappedRowText(buffer, r)
            const styled: StyledLine = []
            for (let r = first; r <= row; r++) {
                const line = buffer.getLine(r)
                appendStyledRow(line, cell, styled, line ? wrappedRowCells(line, buffer.getLine(r + 1), line.length) : 0)
            }
            cells += (row - first + 1) * mirror.term.cols
            row = start - 1
            const runs = trimLineEnd(styled)
            const text = runs.length > 0 ? head + lineText(runs) : head.replace(/\s+$/, '')
            if (lines.length === 0 && text.trim() === '') continue
            lines.push({ text, runs })
            letters += text.length
        }
        return lines.reverse()
    }

    /** Lines in history plus screen. */
    lineCount(id: string): number {
        return this.mirrors.get(id)?.term.buffer.active.length ?? 0
    }

    size(id: string): { cols: number; rows: number } | null {
        const mirror = this.mirrors.get(id)
        return mirror ? { cols: mirror.term.cols, rows: mirror.term.rows } : null
    }

    /** Recent 60s cursor-move and erase CSI counts for this terminal (numbers only). */
    eraseStats(id: string): EraseStatsSnapshot | null {
        const mirror = this.mirrors.get(id)
        if (!mirror) return null
        return mirror.eraseStats.snapshot(this.now(), mirror.term.cols, mirror.term.rows)
    }

    /** Human-readable one-line summary of the last 60s CSI move/erase counts. */
    eraseStatsSummary(id: string): string | null {
        const stats = this.eraseStats(id)
        return stats ? formatEraseStats(stats) : null
    }

    /**
     * The input box at the bottom of the screen (the rows between the last two
     * rules), or null when the program draws none. Dim cells are reported
     * separately: Claude Code shows its next-prompt suggestion there in dim
     * text, and plain text alone cannot tell it from something a person typed.
     */
    inputBox(id: string): InputBox | null {
        const mirror = this.mirrors.get(id)
        if (!mirror) return null
        const buffer = mirror.term.buffer.active
        const rules = inputBoxRules(this.screen(id))
        if (rules.length === 0) return null
        if (rules.length === 1) return { typed: '', suggestion: '', clipped: true }

        const [bottom, top] = rules
        const typed: string[] = []
        const suggestion: string[] = []
        const spans: DraftSpan[] = []
        const cell = buffer.getNullCell()
        // Past the box's prompt glyph; the IDE pill right after it, in cells to skip (edge-audit 1).
        let promptSeen = false
        let pill = 0
        // Claude draws its own cursor inverse on a suggestion's first letter (edge-audit 2): held
        // until the row tells whether grey text follows it (a suggestion) or not (typed).
        let firstAfterPrompt = true
        let cursor = ''
        let grey = false
        // agy's box starts with `>` (Claude's with `❯`) and draws its empty-box hint — «Auto mode: edits & safe
        // commands auto-approved (shift+tab to cycle)» — in bright black (SGR 90), not dim: read as typed, it
        // refused every Chat send to an idle agy (agy 1.5.16, recorded 2026-11-25). Only under a `>` box.
        const firstRow = buffer.getLine(buffer.viewportY + top + 1)?.translateToString(true).trimStart() ?? ''
        const greyHint = firstRow.startsWith('>')
        for (let row = top + 1; row < bottom; row++) {
            const line = buffer.getLine(buffer.viewportY + row)
            if (!line) continue
            let typedRow = ''
            let suggestionRow = ''
            const span = newDraftSpan()
            for (let col = 0; col < line.length; col++) {
                line.getCell(col, cell)
                // Wide characters occupy a second, empty cell.
                if (cell.getWidth() === 0) continue
                const chars = cell.getChars()
                if (!promptSeen && chars === '❯') {
                    promptSeen = true
                    pill = idePillCells(line.translateToString(true, col + 1))
                    typedRow += chars
                    noteTypedCell(span, chars, col, cell.getWidth())
                    continue
                }
                if (pill > 0) {
                    pill--
                    typedRow += ' '
                    suggestionRow += ' '
                    continue
                }
                // Claude Code draws the spaces inside dim text without the dim
                // attribute (seen replaying a real session), so blanks belong to both.
                if (chars.trim() === '') {
                    typedRow += ' '
                    suggestionRow += ' '
                    continue
                }
                const first = promptSeen && firstAfterPrompt
                if (promptSeen) firstAfterPrompt = false
                if (cell.isDim() || (greyHint && cell.isFgPalette() && cell.getFgColor() === BRIGHT_BLACK)) {
                    grey = true
                    suggestionRow += chars
                } else if (first && cell.isInverse()) {
                    cursor = chars
                    typedRow += CURSOR_MARK
                    suggestionRow += CURSOR_MARK
                    noteTypedCell(span, chars, col, cell.getWidth())
                } else {
                    typedRow += chars
                    noteTypedCell(span, chars, col, cell.getWidth())
                }
            }
            typed.push(collapseSpaces(typedRow))
            suggestion.push(collapseSpaces(suggestionRow))
            spans.push(span)
        }
        // A cursor over a typed letter has nothing grey after it.
        const replaced = typed.map((text) => text.replace(CURSOR_MARK, grey ? '' : cursor))
        const typedRows = replaced.filter(Boolean)
        const typedText = stripPromptGlyph(typedRows.join(' '))
        const joined = stripPromptGlyph(joinWithCuts(replaced.map((text, row) => draftRow(text, spans[row])), mirror.term.cols))
        const tip = typedRows.length === 1 && NO_COLOR_TIP.test(typedText) && viewportColorless(mirror.term)
        return {
            typed: tip ? '' : typedText,
            ...(!tip && joined.includes('\n') ? { typedWithCuts: joined } : {}),
            hiddenAbove: /^─+\s+↑ \d+ more\s+─+$/.test(buffer.getLine(buffer.viewportY + top)?.translateToString(true).trim() ?? ''),
            typedRows: tip ? 0 : typedRows.length,
            boxRows: typed.length,
            suggestion: suggestion.map((text) => text.replace(CURSOR_MARK, grey ? cursor : '')).filter(Boolean).join(' ')
        }
    }

    /**
     * Codex's input line (fb-1117 1d15e1c2). Codex draws no box: its composer is the lowest row that
     * starts with a bright `›` at the left edge (a past prompt's `›` in the transcript is dim). Only
     * bright cells count as typed — its placeholder ("Ask Codex to do anything") is dim. A draft's further
     * rows are indented under it and read too: in 0.178's box (a rule from the first column over the `›` row) every
     * row down to the next such rule, blank ones skipped — the draft keeps its empty lines (Ctrl+J twice, recorded
     * 2026-12-17), and whatever the person typed in it (a rule, «? for shortcuts») is indented, so no edge. With no box
     * (0.166, 0.178 as W3 saw it, the mock agents) rows down to the cursor's: it sits in the composer, so the hint and
     * footer under it (not dim in 0.178) are not read, whatever words a row holds. An empty composer shows its dim
     * placeholder on the `›` row (0.178 idle and working, recorded); a bare `›` is a draft whose first line is empty,
     * the cursor anywhere in it (↑): every indented row under it is read — the footer too, which only says «not empty».
     * A draft started with an empty line shows a bare `›` over its words (found-defects «Codex multi-line draft»). Reading
     * Codex by Claude's box rules took a table's `────────  ────────` separators for the box and the
     * table row between them for typed text — every Chat send was refused (codex-cli 0.166.0, recorded).
     * An empty composer can have stars drawn in it (0.178, `isCodexStar`): they are no draft while its dim placeholder
     * is there and nothing else is bright.
     * Null when no composer is on screen.
     */
    codexInput(id: string): InputBox | null {
        const mirror = this.mirrors.get(id)
        if (!mirror) return null
        const buffer = mirror.term.buffer.active
        const cell = buffer.getNullCell()
        for (let row = mirror.term.rows - 1; row >= 0; row--) {
            const line = buffer.getLine(buffer.viewportY + row)
            if (!line?.translateToString(true).startsWith(CODEX_PROMPT_GLYPH)) continue
            line.getCell(0, cell)
            if (cell.isDim()) continue
            const textColour = cell.isFgRGB() ? cell.getFgColor() : null
            const rowText = (at: number): string => buffer.getLine(buffer.viewportY + at)?.translateToString(true) ?? ''
            let placeholder = false
            let stars = false
            let otherText = false
            let boxBottom = -1
            if (row > 0 && CODEX_BOX_EDGE.test(rowText(row - 1))) {
                for (let below = row + 1; below < mirror.term.rows && boxBottom < 0; below++) if (CODEX_BOX_EDGE.test(rowText(below))) boxBottom = below
            }
            const bare = line.translateToString(true).slice(CODEX_PROMPT_GLYPH.length).trim() === ''
            const lastRow = boxBottom >= 0 || !bare ? buffer.cursorY : mirror.term.rows - 1
            const rowsTyped: string[] = []
            const drafts: DraftRow[] = []
            for (let next = row; next < (boxBottom >= 0 ? boxBottom : mirror.term.rows); next++) {
                const current = next === row ? line : buffer.getLine(buffer.viewportY + next)
                const text = current?.translateToString(true) ?? ''
                if (next > row && boxBottom < 0) {
                    if (next > lastRow) break
                    if (text.trim() === '') {
                        drafts.push({ text: '', end: 0, width: 0 })
                        continue
                    }
                    if (!/^\s/.test(text)) break
                }
                let typed = ''
                const span = newDraftSpan()
                for (let col = next === row ? 1 : 0; col < (current?.length ?? 0); col++) {
                    current?.getCell(col, cell)
                    if (cell.getWidth() === 0) continue
                    const chars = cell.getChars()
                    typed += chars.trim() === '' || cell.isDim() ? ' ' : chars
                    if (!cell.isDim()) noteTypedCell(span, chars, col, cell.getWidth())
                    if (chars.trim() === '') continue
                    if (cell.isDim()) placeholder ||= next === row
                    else if (isCodexStar(cell, textColour)) stars = true
                    else otherText = true
                }
                const words = collapseSpaces(typed)
                drafts.push(draftRow(words, span))
                if (words) rowsTyped.push(words)
            }
            if (stars && placeholder && !otherText) return { typed: '', typedRows: 0, suggestion: '' }
            const text = rowsTyped.join(' ')
            const joined = joinWithCuts(drafts, mirror.term.cols)
            return { typed: text, typedRows: rowsTyped.length, suggestion: '', ...(joined.includes('\n') ? { typedWithCuts: joined } : {}) }
        }
        return null
    }

    /** The window title the terminal's program set last (OSC 0/2), or null. */
    title(id: string): string | null {
        return this.mirrors.get(id)?.title ?? null
    }

    /**
     * OpenCode's composer (recorded on 1.18.15 and 2.4.3): rows behind a `┃` closed by `╹▀▀▀…`, the last
     * of them its agent · model row (`Build · Big Pickle OpenCode`). The rows above that hold the draft. An empty
     * composer shows a hint (`Ask anything… "Fix broken tests"`). It is muted like the model row’s `·`
     * and `OpenCode`, though v2 animates the model row on its home screen and the colours can differ.
     * A toast or dialog draws `┃` rows too, but none is closed by `╹▀`. Null when no composer is on screen
     * (a question or permission panel takes its place).
     */
    opencodeInput(id: string): InputBox | null {
        const mirror = this.mirrors.get(id)
        if (!mirror) return null
        const buffer = mirror.term.buffer.active
        const rowText = (row: number): string => buffer.getLine(buffer.viewportY + row)?.translateToString(true) ?? ''
        let bottom = -1
        for (let row = mirror.term.rows - 1; row >= 0; row--) {
            if (OPENCODE_COMPOSER_END.test(rowText(row))) {
                bottom = row
                break
            }
        }
        if (bottom < 0) return null
        const edge = rowText(bottom).indexOf('╹')
        let top = bottom
        while (top > 0 && rowText(top - 1).charAt(edge) === '┃') top--
        if (top === bottom) return null
        const rows: number[] = []
        const nonBlank: number[] = []
        for (let row = top; row < bottom; row++) {
            rows.push(row)
            if (rowText(row).slice(edge + 1).trim() !== '') nonBlank.push(row)
        }
        const statusRow = nonBlank.pop()
        if (statusRow === undefined) return { typed: '', typedRows: 0, suggestion: '' }
        const cell = buffer.getNullCell()
        const colour = (): string => `${cell.isFgRGB() ? 'r' : cell.isFgPalette() ? 'p' : 'd'}${cell.getFgColor()}`
        // the muted colour: what the model row draws its `·` in — unless that is also the colour of its first word
        // (`Build`; a colourless screen, a theme without a muted shade): then colour tells nothing, the hint's words do
        const muted = new Set<string>()
        let plain: string | null = null
        const status = buffer.getLine(buffer.viewportY + statusRow)
        for (let col = edge + 1; status && col < status.length; col++) {
            status.getCell(col, cell)
            const chars = cell.getChars()
            if (chars === '·') muted.add(colour())
            else if (plain === null && /[A-Za-z]/.test(chars)) plain = colour()
        }
        const byColour = muted.size > 0 && (plain === null || !muted.has(plain))
        if (!byColour) muted.clear()
        const typed: string[] = []
        const drafts: DraftRow[] = []
        for (const row of rows) {
            if (row === statusRow) continue
            const line = buffer.getLine(buffer.viewportY + row)
            if (!line) {
                drafts.push({ text: '', end: 0, width: 0 })
                continue
            }
            line.getCell(edge + 1, cell)
            const paddingColour = colour()
            let firstTextColour: string | undefined
            let text = ''
            const span = newDraftSpan()
            for (let col = edge + 1; col < line.length; col++) {
                line.getCell(col, cell)
                if (cell.getWidth() === 0) continue
                const chars = cell.getChars()
                if (!chars.trim() || cell.isDim() || muted.has(colour())) {
                    text += ' '
                } else {
                    firstTextColour ??= colour()
                    text += chars
                    noteTypedCell(span, chars, col, cell.getWidth())
                }
            }
            const collapsed = collapseSpaces(text)
            // V2 animates the model row independently on its home screen. The hint still has a
            // different foreground from the composer padding, which has the colour of a typed draft.
            const hint = OPENCODE_EMPTY_HINT.test(collapsed) && (!byColour || firstTextColour !== paddingColour)
            drafts.push(hint ? { text: '', end: 0, width: 0 } : draftRow(collapsed, span))
            if (collapsed && !hint) typed.push(collapsed)
        }
        const joined = joinWithCuts(drafts, rowText(bottom).trimEnd().length)
        // A menu can be dim. Count the original rows, including any dim ones.
        const completedCommand = nonBlank.length === 1
            ? /^┃\s+(\/[^\s┃]+)$/.exec(rowText(nonBlank[0]).trim())?.[1] : undefined
        const unmatchedCommand = nonBlank.length === 2 && /^┃\s+No matching commands\s+┃$/.test(rowText(nonBlank[0]).trim())
            ? /^┃\s+(\/\S+)$/.exec(rowText(nonBlank[1]).trim())?.[1] : undefined
        return {
            typed: typed.join(' '), typedRows: typed.length, suggestion: '',
            ...(joined.includes('\n') ? { typedWithCuts: joined } : {}),
            ...(completedCommand && completedCommand === typed[0] ? { completedCommand } : {}),
            ...(unmatchedCommand ? { unmatchedCommand } : {})
        }
    }

    /**
     * An OpenCode 2.5.1 window that starts a quarter of the way down: its pickers, its lists and its short forms.
     * It is centred on the terminal and has a background of its own; its title and `esc` keep equal margins (recorded
     * at 10–70 rows and 40–240 columns, in 34 themes).
     * The same words in the conversation lie on a background that starts or ends elsewhere.
     */
    opencodeWindow(id: string): boolean {
        const term = this.mirrors.get(id)?.term
        const buffer = term?.buffer.active
        if (!term || buffer?.type !== 'alternate') return false
        const head = buffer.viewportY + Math.round(term.rows / 4) + 1
        const above = backgroundRuns(buffer.getLine(head - 1), term.cols)
        return backgroundRuns(buffer.getLine(head), term.cols).some(({ start, end, text }) => {
            if (start === 0 || end === term.cols || Math.abs(start - (term.cols - end)) > 1) return false
            const margins = OPENCODE_WINDOW_HEAD.exec(text)
            return margins !== null && margins[1] === margins[2] &&
                above.some((run) => run.start === start && run.end === end && !run.text.trim())
        })
    }

    /** The screen currently shows an agent turn in progress. */
    showsBusy(id: string): boolean {
        return screenShowsBusy(this.screen(id)) && !this.opencodePrompt(id, id)
    }

    /** The screen ends in Claude's empty input box, no turn in progress. */
    showsIdleInputBox(id: string): boolean {
        return screenShowsIdleInputBox(this.screen(id))
    }

    /** Claude's turn is over and its background subagents still run. Asked every second: a screen nothing was drawn on is not read again. */
    showsRunningAgents(id: string): boolean {
        const mirror = this.mirrors.get(id)
        if (!mirror) return false
        if (mirror.seeding || mirror.parsedCount !== mirror.outputCount) return screenShowsRunningAgents(this.screen(id))
        return (mirror.agentsRun ??= screenShowsRunningAgents(this.screen(id)))
    }

    /** Claude's empty input box is on screen and nothing was asked there yet. */
    showsUnusedInputBox(id: string): boolean {
        return this.inputBox(id)?.typed === '' && screenShowsUnusedInputBox(this.screen(id))
    }

    showsQuotedQuestion(id: string): boolean {
        if (this.isPartial(id) || this.opencodePrompt(id, id)) return false
        const lines = this.screen(id)
        const bottom = lines.findLastIndex(row => isInputBoxRule(row.trim()))
        const top = bottom - 2
        if (top < 0 || lines.length - bottom - 1 > CLAUDE_FOOTER_ROWS ||
            !lines[top + 1].startsWith('❯') || !isInputBoxRule(lines[top].trim()) || this.inputBox(id)?.typed !== '') return false
        const under = lines.slice(bottom + 1)
        if (showsQuestion(questionRegion(under)) || asksToProceed(under) || codexQuestion(lines, questionRegion(under))) return false
        // A dialog of Claude starts with a rule and holds no answer row, so one being drawn over the box is told apart:
        // the rule is in view, or it scrolled off and no answer starts above the question.
        const answer = lines.findIndex(row => /^[⏺●]\s/.test(row))
        if (answer < 0 || answer > top || showsQuestion(lines.slice(0, answer)) || lines.slice(0, top).some(row => isInputBoxRule(row.trim()))) return false
        const above = lines.slice(0, top).filter((row, i, rows) =>
            !(/^❯\s+1\.\s/.test(row) && rows[i + 1] === '' && /^⏺\s/.test(rows[i + 2]) && showsQuestion([rows[i + 2]])))
        return showsQuestion(questionRegion(above)) && !readPrompt(above, 'claude')?.options.length
    }

    /**
     * The screen currently shows a prompt only a human (or the driving AI) can
     * answer. Only the bottom of the screen counts: an open question sits where
     * the input would be, while one that was already answered and scrolled up
     * is history. Rows of `typed`, the text just typed, ask nothing; key hints stay, it may quote a menu's.
     *
     * `into`: the Enter of `typed` is next. With the agent's input on screen that is where it goes, so only the rows
     * under the input can ask: what the agent said above it, and what `typed` itself says, is no menu.
     */
    showsAwaitingInput(id: string, purpose: 'guard' | 'status' = 'guard', typed?: string, into?: { agent?: string }): boolean {
        if (this.opencodePrompt(id, id)) return true
        let lines = this.screen(id)
        const own = typed === undefined ? undefined : withoutSpaces(typed)
        if (into && own !== undefined) {
            const under = this.rowsUnderInput(id, lines, own, into.agent)
            if (under) return asksToProceed(under) || codexQuestion(lines, questionRegion(under)) !== null || showsQuestion(questionRegion(under))
            lines = this.withoutTypedLine(id, lines, own)
        }
        const region = questionRegion(lines).filter((row) => /\b(?:enter|esc)\b/i.test(row) || !own?.includes(row.replace(/^[\s│┃]*[❯›>]|[\s│┃]+/g, '')))
        if (codexQuestion(lines, region) !== null || asksToProceed(linesUnderInputBox(lines))) return true
        if (!showsQuestion(region)) return false
        if (purpose === 'guard') return true
        const working = codexWorkingRow(lines)
        return working < 0 || showsQuestion(questionRegion(lines.slice(working)))
    }

    /** The rows under the agent's input, or null when it is not on screen: a menu took its place, or it was not drawn yet. */
    private rowsUnderInput(id: string, lines: string[], own: string, agent?: string): string[] | null {
        const isOurs = (rows: string[]): boolean => {
            const shown = withoutSpaces(rows.join('')).replace(/^[❯›>]/, '')
            return shown !== '' && own.includes(shown)
        }
        if (agent === 'opencode') {
            const end = lines.findLastIndex((row) => OPENCODE_COMPOSER_END.test(row))
            return end < 0 ? null : lines.slice(end + 1)
        }
        if (agent === 'codex') {
            const buffer = this.mirrors.get(id)?.term.buffer.active
            const cell = buffer?.getNullCell()
            let end = lines.findLastIndex((row, at) =>
                row.startsWith(CODEX_PROMPT_GLYPH) && !buffer?.getLine(buffer.viewportY + at)?.getCell(0, cell)?.isDim())
            // a menu highlights its option with the same glyph; in the input that row is the beginning of the text
            if (end < 0 || (/^›\s*\d+\.\s/.test(lines[end]) && !own.startsWith(withoutSpaces(lines[end]).slice(1)))) return null
            while (end + 1 < lines.length && (lines[end + 1].trim() === '' || isOurs([lines[end + 1]]))) end++
            return lines.slice(end + 1)
        }
        const rules = inputBoxRules(lines).reverse()
        const bottom = rules.at(-1)
        if (bottom === undefined) return null
        // one rule: a draft taller than the screen pushed the upper one off
        const held = lines.slice(rules.length === 2 ? rules[0] + 1 : 0, bottom).filter((row) => row.trim() !== '')
        const isPrompt = rules.length === 2 && PROMPT_LINE.test(held[0]?.trim() ?? '')
        return isPrompt || isOurs(rules.length === 2 ? held : held.slice(-1)) ? lines.slice(bottom + 1) : null
    }

    /** The screen without `own` where the cursor's line ends in the whole of it, after a prompt: a shell's, not a menu's. */
    private withoutTypedLine(id: string, lines: string[], own: string): string[] {
        const buffer = this.mirrors.get(id)?.term.buffer.active
        if (!buffer || !own) return lines
        const cursorRow = buffer.cursorY
        let shown = withoutSpaces(buffer.getLine(buffer.baseY + cursorRow)?.translateToString(true, 0, buffer.cursorX) ?? '')
        if (!shown) return lines
        let first = cursorRow
        while (first > 0 && !shown.endsWith(own) && own.endsWith(shown)) shown = withoutSpaces(lines[--first] ?? '') + shown
        const promptLength = shown.length - own.length
        if (promptLength <= 0 || !shown.endsWith(own)) return lines
        let prompt = ''
        for (const char of lines[first]) {
            if (withoutSpaces(prompt).length >= promptLength) break
            prompt += char
        }
        return [...lines.slice(0, first), prompt, ...lines.slice(cursorRow + 1)]
    }

    /**
     * Busy and waiting from one read of the screen, for callers that check every
     * session every second (the sidebar status dots). `question` is the line to
     * show the user — the question itself rather than the "Esc to cancel" footer
     * that matched — or null when nothing is waiting.
     *
     * Stricter than showsAwaitingInput, which guards API input and errs towards
     * "waiting": an agent's own output can carry dialog words (a test fixture
     * printing "Esc to cancel" made a working session read as waiting — chief,
     * fb-1029b). A real question replaces both the spinner and the input box —
     * checked on Claude Code 2.1.312's permission prompt and AskUserQuestion —
     * so a session mid-turn is not waiting, and with an input box on screen only
     * the lines under it count.
     */
    screenStatus(id: string): { busy: boolean; question: string | null; retry?: AgentRetry } {
        const panel = this.opencodePrompt(id, id)
        if (panel) return { busy: false, question: shortQuestion(panel.menu.question) }
        const lines = this.screen(id)
        const under = linesUnderInputBox(lines)
        const region = questionRegion(under)
        const asked = showsQuestion(region) || asksToProceed(under)
        if (asked && under === lines && asksInItsOwnWords(lines)) return { busy: false, question: questionLine(region) }
        if (screenShowsBusy(asked && under === lines ? region : lines)) {
            const retry = screenRetry(lines)
            return retry ? { busy: true, question: null, retry } : { busy: true, question: null }
        }
        return { busy: false, question: asked ? questionLine(region) : codexQuestion(under, region) }
    }

    showsComposer(id: string): boolean {
        const box = this.inputBox(id)
        return (box !== null && !box.clipped) || (this.codexInput(id) ?? this.opencodeInput(id)) !== null
    }

    /**
     * A question waits on the person, by screenStatus's stricter reading — for the Chat's send. The
     * agent's own words above its input box («Yes, proceed» in an answer) are no question: they blocked
     * the Chat's next message (chat-gap-1109 finding). The API keeps showsAwaitingInput, which errs
     * towards «waiting» on purpose (T66).
     */
    asksQuestion(id: string): boolean {
        return this.screenStatus(id).question !== null
    }

    timedApproval(id: string): TimedApproval | null {
        return readTimedApproval(this.screen(id))
    }

    /** Every mirrored terminal id. */
    ids(): string[] {
        return [...this.mirrors.keys()]
    }

    /** xterm calls a write's callback once that chunk is parsed, before the next: the screen shows it and nothing after. */
    onParsed(listener: (id: string) => void): () => void {
        this.parsedListeners.add(listener)
        return () => this.parsedListeners.delete(listener)
    }

    private notifyParsed(id: string): void {
        for (const listener of this.parsedListeners) listener(id)
    }

    /**
     * Waits until everything written so far has been parsed. xterm parses
     * asynchronously, so reading right after output arrives can miss the tail.
     * False: it was not — what the mirror shows is older than the terminal, and nothing may be typed by it.
     * True without a mirror: there is nothing to be behind of.
     */
    async flush(id: string): Promise<boolean> {
        const mirror = this.mirrors.get(id)
        if (!mirror) return true
        if (isStalled(mirror)) return false
        if (!(await this.screenArrived(id, mirror))) return false
        if (this.mirrors.get(id) !== mirror) return true
        const parsed = await new Promise<boolean>((resolve) => {
            let timer: ReturnType<typeof setTimeout>
            let waits = 0
            const wait = (): void => {
                const parsed = mirror.parsedCount
                const due = Date.now() + FLUSH_TIMEOUT_MS
                timer = setTimeout(() => {
                    // Disposed mid-flush (the session was released during a wait): it never calls back.
                    if (this.mirrors.get(id) !== mirror) return resolve(true)
                    const moves = mirror.parsedCount !== parsed || Date.now() - due >= FLUSH_LATE_MS
                    if (moves && ++waits < FLUSH_MAX_WAITS) return wait()
                    mirror.stalledAt = mirror.parsedCount
                    resolve(false)
                }, FLUSH_TIMEOUT_MS)
            }
            wait()
            mirror.term.write('', () => {
                clearTimeout(timer)
                mirror.stalledAt = null
                resolve(true)
            })
        })
        // the host may have begun to owe it meanwhile
        return parsed && (await this.screenArrived(id, mirror)) && mirror.copy.isCurrent()
    }

    disposeAll(): void {
        for (const id of [...this.mirrors.keys()]) this.detach(id)
    }

    private resize(mirror: Mirror, cols: number, rows: number): void {
        if (cols > 0 && rows > 0 && (mirror.term.cols !== cols || mirror.term.rows !== rows)) {
            // Same as the renderer's xterm (TerminalView), so the two copies of history stay alike.
            resizeKeepingBottom(mirror.term, cols, rows)
        }
    }

    private applyResize(id: string, mirror: Mirror, cols: number, rows: number): void {
        if (cols <= 0 || rows <= 0 || (mirror.term.cols === cols && mirror.term.rows === rows)) return
        const preCols = mirror.term.cols
        const preRows = mirror.term.rows
        const eraseStats = formatEraseStatsForResize(mirror.eraseStats.snapshot(this.now(), preCols, preRows), preCols, preRows)
        const lenBefore = mirror.term.buffer.active.length
        const baseYBefore = mirror.term.buffer.active.baseY
        // Same as the renderer's xterm (TerminalView), so the two copies of history stay alike.
        resizeKeepingBottom(mirror.term, cols, rows)
        const lenAfter = mirror.term.buffer.active.length
        const baseYAfter = mirror.term.buffer.active.baseY
        this.onResized?.(id, {
            cols,
            rows,
            delta: { lenBefore, lenAfter, baseYBefore, baseYAfter },
            ...(eraseStats !== undefined ? { eraseStats } : {})
        })
    }
}

function csiParam(params: (number | number[])[]): number {
    const first = params[0]
    return typeof first === 'number' ? first : 0
}

/**
 * Moves the cursor to the start of the line after the last non-blank row on
 * screen (the top row when the screen is blank).
 */
function cursorBelowContent(term: HeadlessTerminal): string {
    const buffer = term.buffer.active
    let lastRow = -1
    for (let row = term.rows - 1; row >= 0; row--) {
        if ((buffer.getLine(buffer.baseY + row)?.translateToString(true) ?? '').trim() !== '') {
            lastRow = row
            break
        }
    }
    // CSI row;col H is 1-based; \r\n from the last row scrolls instead of overwriting.
    return lastRow < 0 ? '\x1b[0m\x1b[1;1H' : `\x1b[0m\x1b[${lastRow + 1};1H\r\n`
}

/** Text to compare with what the screen shows of it, however it wrapped there and with a box drawn around it. */
function withoutSpaces(text: string): string {
    return text.replace(/[\s│┃]+/g, '')
}

function collapseSpaces(text: string): string {
    return text.replace(/\s+/g, ' ').trim()
}

/** Cells a box may leave free at its right edge: its padding, the cursor's cell, half of a wide letter. */
const WRAP_MARGIN = 8

/** A draft's row: its words, the cell they end at and how many cells they take. */
interface DraftRow { text: string; end: number; width: number }

/** Rows as one line, a line break where the next row's words had no room on the row above (`limit`: the box's right edge). */
function joinWithCuts(rows: DraftRow[], limit: number): string {
    let joined = ''
    let previous: DraftRow | null = null
    for (const row of rows) {
        if (row.text) {
            if (joined) joined += previous?.text && previous.end + row.width > limit - WRAP_MARGIN ? '\n' : ' '
            joined += row.text
        }
        previous = row
    }
    return joined
}

interface DraftSpan { start: number; end: number }

function newDraftSpan(): DraftSpan {
    return { start: -1, end: 0 }
}

function noteTypedCell(span: DraftSpan, chars: string, col: number, width: number): void {
    if (!chars.trim()) return
    if (span.start < 0) span.start = col
    span.end = col + width
}

function draftRow(text: string, span: DraftSpan): DraftRow {
    return { text, end: span.end, width: span.start < 0 ? 0 : span.end - span.start }
}

/**
 * Claude Code's IDE pill, drawn right after the `❯` while an editor is connected: `[⧉ 3 lines
 * selected] ` or `[⧉ In src/foo.ts] `. Painted in the theme's IDE color, not dim, yet no input.
 * (ovis server/claude-input.ts CLAUDE_IDE_PILL_RE · idePillChars, MIT — Claude Code 2.1.302)
 */
const CLAUDE_IDE_PILL = /^[ \u00a0]?\[⧉ [^\]\n]+\] ?/

/** How many cells after the `❯` the pill takes, with the space before it; 0 without one. */
function idePillCells(afterPrompt: string): number {
    const match = CLAUDE_IDE_PILL.exec(afterPrompt)
    return match === null ? 0 : Array.from(match[0]).length
}

/** Stands in for Claude's drawn cursor until the box tells typed from suggested. */
const CURSOR_MARK = '\u0000'

/** Palette index of SGR 90 — agy's grey hint in its empty input box. */
const BRIGHT_BLACK = 8

/** Codex's composer glyph at the left edge (codex-cli 0.166.0); bold there, dim on a past prompt. */
const CODEX_PROMPT_GLYPH = '›'

/**
 * Claude's new-session tip as the box's whole row (`Try "how does <filepath> work?"`). Dim
 * normally; under NO_COLOR nothing is, and only a screen drawn without any color tells it from
 * the same words typed (ovis claude-input.ts CLAUDE_TIP_ROW_RE · colorless, MIT).
 */
const NO_COLOR_TIP = /^Try "[^"]+"$/

function viewportColorless(term: HeadlessTerminal): boolean {
    const buffer = term.buffer.active
    const cell = buffer.getNullCell()
    for (let row = 0; row < term.rows; row++) {
        const line = buffer.getLine(buffer.viewportY + row)
        if (!line) continue
        for (let col = 0; col < line.length; col++) {
            line.getCell(col, cell)
            if (!cell.isFgDefault() || !cell.isBgDefault() || cell.isDim()) return false
        }
    }
    return true
}

/** The box starts with a prompt glyph ("❯" or ">"); it is decoration, not input. */
function stripPromptGlyph(text: string): string {
    return text.replace(/^[❯>]\s*/, '').trim()
}

/** Longest question line handed to the renderer; a tooltip, not a transcript. */
const QUESTION_LINE_MAX = 160

/** Agent dialogs draw a box around the question; its borders are not part of it. */
const BOX_BORDER = /[│┃╭╮╰╯─━┌┐└┘]/g

/** An edge of Codex 0.178's composer box: a rule from the row's first column (a draft's rows are indented under `›`). */
const CODEX_BOX_EDGE = /^[─━]{8,}\s*$/
const CODEX_STAR_GLYPH = /^[⠁⠂⠄⠈⠐⠠⡀⢀]$/
/** The brightest star recorded was 0.55 of the way from the composer's background to its text colour. */
const CODEX_STAR_MAX_BLEND = 0.6
const COLOUR_ROUNDING = 1

/**
 * A star of Codex 0.178's `tui.effects.starfield` (recorded 2026-12-28 on GPT-6.3-Astra in truecolor, dark and light):
 * one braille dot, not dim, in a blend of the composer's background and its text colour. The same dot typed or pasted
 * by a person is drawn in the text colour itself.
 */
function isCodexStar(cell: IBufferCell, textColour: number | null): boolean {
    if (textColour === null || cell.isDim() || !cell.isFgRGB() || !cell.isBgRGB() || !CODEX_STAR_GLYPH.test(cell.getChars())) return false
    const channels = (colour: number): number[] => [(colour >> 16) & 0xff, (colour >> 8) & 0xff, colour & 0xff]
    const text = channels(textColour)
    const star = channels(cell.getFgColor())
    const background = channels(cell.getBgColor())
    const range = text.map((value, at) => value - background[at])
    const widest = range.reduce((best, value, at) => (Math.abs(value) > Math.abs(range[best]) ? at : best), 0)
    if (range[widest] === 0) return false
    const blend = (star[widest] - background[widest]) / range[widest]
    return blend > 0 && blend <= CODEX_STAR_MAX_BLEND
        && star.every((value, at) => Math.abs(value - (background[at] + blend * range[at])) <= COLOUR_ROUNDING)
}

/** The first row of an OpenCode window, margins included: its title, or what was typed to filter it, and `esc`. */
const OPENCODE_WINDOW_HEAD = /^( {3,4})\S.* esc(?:\/enter)?( {3,4})$/

/** A row cut where its background changes. Columns, not characters. */
function backgroundRuns(line: IBufferLine | undefined, cols: number): { start: number; end: number; text: string }[] {
    if (!line) return []
    const colour = (col: number): string => {
        const cell = line.getCell(col)
        return `${cell?.getBgColorMode()}/${cell?.getBgColor()}`
    }
    const runs: { start: number; end: number; text: string }[] = []
    for (let start = 0; start < cols;) {
        let end = start + 1
        while (end < cols && colour(end) === colour(start)) end++
        runs.push({ start, end, text: line.translateToString(false, start, end) })
        start = end
    }
    return runs
}

/** The bottom edge of OpenCode's composer: `╹` and a heavy half-block rule. */
const OPENCODE_COMPOSER_END = /^\s*╹▀{8,}\s*$/
/** OpenCode's empty-composer hint, in case its colour is not the model row's muted one (a theme). */
const OPENCODE_EMPTY_HINT = /^Ask anything(?:\.\.\.|…) ".*"$/

/** A prompt line inside an input box: "❯ " with whatever was typed, never a numbered option. */
const PROMPT_LINE = /^[❯>](?!\s*\d+\.\s)/

/**
 * With an agent's input box on screen (two rules, a prompt line between them),
 * only the lines under it (the footer); otherwise every line. A dialog draws
 * its own rules, but its first row is a heading or a question, not a prompt.
 */
function linesUnderInputBox(screen: string[]): string[] {
    const rules = inputBoxRules(screen)
    if (rules.length < 2) return screen
    const [bottom, top] = rules
    const first = screen.slice(top + 1, bottom).find((line) => line.trim() !== '')
    return first !== undefined && PROMPT_LINE.test(first.trim()) ? screen.slice(bottom + 1) : screen
}

/** The bottom non-blank lines of the screen, where an open question sits. */
function questionRegion(screen: string[]): string[] {
    return screen.filter((line) => line.trim() !== '').slice(-QUESTION_REGION_LINES)
}

/**
 * A Claude dialog is open although its text reads like a running turn: the command it asks about may be
 * `echo "Esc to interrupt"`. A turn that does run draws its row under everything else, so only rows above the last
 * option are taken for the dialog's own words.
 */
function asksInItsOwnWords(screen: string[]): boolean {
    const lastOption = screen.findLastIndex((line) => /^\s*(?:❯\s*)?\d+\.\s/.test(line))
    if (lastOption < 0 || screen.slice(lastOption).some(isBusyRow)) return false
    return asksToProceed(screen) || readPrompt(screen.map((line) => (isBusyRow(line) ? '' : line)), 'claude')?.answerable === true
}

// Codex request_user_input ends in “esc to interrupt”, like a running turn. Only a live
// answerable card counts for both Chat and the API. Avoid parsing ordinary screens.
function codexQuestion(lines: string[], region: string[]): string | null {
    if (!/esc to interrupt\s*$/i.test(region.at(-1) ?? '')) return null
    const menu = readPrompt(lines, 'codex')
    return menu?.answerable && menu.kind === 'question' ? menu.question : null
}

function showsQuestion(region: string[]): boolean {
    // agy's own footer says `esc to cancel` under its input box while it works: not a question (it
    // read as one, and the Control API refused every input to a working agy session — backlog 11-20)
    const text = region.filter((line) => !isAgyCancelFooter(line)).join('\n')
    return AWAITING_INPUT_PATTERNS.some((pattern) => pattern.test(text)) || CODEX_MENU_FOOTER.test(region.at(-1) ?? '')
}

/** The first option of an agent dialog: "❯ 1. Yes", "› 1. Yes, proceed", "  1. Red". */
const FIRST_OPTION = /^[❯›>]?\s*1\.\s/

/**
 * The question above the options: the closest line ending in "?" above the
 * first option — an option's own description may end in "?" too. Without
 * numbered options, the lowest "?" line; failing that, the line that matched
 * (a permission prompt may not end in "?").
 */
function questionLine(region: string[]): string {
    const cleaned = region.map((line) => collapseSpaces(line.replace(BOX_BORDER, ' ')))
    const firstOption = cleaned.findIndex((line) => FIRST_OPTION.test(line))
    const above = firstOption >= 0 ? cleaned.slice(0, firstOption) : cleaned
    const asked = [...above].reverse().find((line) => /[?？]$/.test(line))
    const matched = cleaned.find((line) => !isAgyCancelFooter(line) && AWAITING_INPUT_PATTERNS.some((pattern) => pattern.test(line)))
    // a menu that asks nothing in words (Codex's effort picker): its heading above the options, not the key footer
    const heading = firstOption > 0 ? [...above].reverse().find((line) => line.trim() !== '') : undefined
    return shortQuestion(asked ?? matched ?? heading ?? cleaned.at(-1) ?? '')
}

function shortQuestion(text: string): string {
    const chars = Array.from(text)
    return chars.length > QUESTION_LINE_MAX ? `${chars.slice(0, QUESTION_LINE_MAX - 1).join('')}…` : chars.join('')
}

/** The row's text as it was printed: untrimmed, without the empty cell a wrapped wide character leaves at the edge. */
function wrappedRowText(buffer: IBuffer, row: number): string {
    const line = buffer.getLine(row)
    if (!line) return ''
    return line.translateToString(false, 0, wrappedRowCells(line, buffer.getLine(row + 1), line.length))
}

function appendStyledRow(line: IBufferLine | undefined, cell: IBufferCell, runs: StyledLine, cells: number): void {
    if (!line) return
    for (let x = 0; x < cells; x++) {
        if (!line.getCell(x, cell) || cell.getWidth() === 0) continue
        const style = runStyle(cellStyleOf(cell))
        const text = cell.getChars() || ' '
        const last = runs[runs.length - 1]
        if (last && sameRunStyle(last, style)) last.text += text
        else runs.push({ text, ...style })
    }
}

function cellColorOf(mode: 'fg' | 'bg', cell: IBufferCell): CellColor {
    if (mode === 'fg' ? cell.isFgRGB() : cell.isBgRGB()) return { kind: 'rgb', value: mode === 'fg' ? cell.getFgColor() : cell.getBgColor() }
    if (mode === 'fg' ? cell.isFgPalette() : cell.isBgPalette()) return { kind: 'palette', index: mode === 'fg' ? cell.getFgColor() : cell.getBgColor() }
    return { kind: 'default' }
}

function cellStyleOf(cell: IBufferCell): CellStyle {
    return {
        fg: cellColorOf('fg', cell),
        bg: cellColorOf('bg', cell),
        bold: cell.isBold() !== 0,
        italic: cell.isItalic() !== 0,
        dim: cell.isDim() !== 0,
        underline: cell.isUnderline() !== 0,
        strike: cell.isStrikethrough() !== 0,
        inverse: cell.isInverse() !== 0,
        invisible: cell.isInvisible() !== 0
    }
}

function trimTrailingBlank(lines: string[]): string[] {
    let end = lines.length
    while (end > 0 && lines[end - 1].trim() === '') end--
    return lines.slice(0, end)
}
