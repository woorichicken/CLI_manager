/**
 * Screen wipe: a program erases every row of the screen line by line, starting from the top.
 *
 *   ESC[H  ESC[2K  (sep ESC[2K) × (rows − 1)     sep = ESC[1B | \r\n | \n
 *
 * Claude Code 2.1.337 sends it (with ESC[1B) before it repaints the screen: after a resize (it writes the
 * conversation back) and after `/compact` (it writes only its banner — the rows that were on the screen are
 * gone; term-loss-1205, T368). Erasing row by row (EL) is not erasing the display (ED2), so xterm's
 * `scrollOnEraseInDisplay` does not move the screen into the scrollback first.
 */

const HOME = '\x1b[H'
const ERASE_ROW = '\x1b[2K'
const SEPARATORS = ['\x1b[1B', '\r\n', '\n'] as const

export interface ScreenWipe {
    /** Index of the ESC[H that opens the wipe. */
    at: number
    /** Index just past the last ESC[2K counted. */
    end: number
    /** Rows erased. */
    rows: number
}

export type WipeScan =
    | { kind: 'wipe'; rows: number; end: number }
    /** The text ends inside what could still be a wipe of more rows. */
    | { kind: 'open'; rows: number; end: number }
    | { kind: 'none'; rows: number; end: number }

/** True when `tail` is a proper prefix of `token` (the next bytes may complete it). */
function isPrefixOf(tail: string, token: string): boolean {
    return tail.length > 0 && tail.length < token.length && token.startsWith(tail)
}

/**
 * Reads a wipe from `at` (which must hold ESC[H). Stops counting at `limit` rows (a wipe of a whole screen
 * is all the caller needs). `end` is past the last erased row; `open` means the text ran out while the next
 * separator or ESC[2K could still arrive.
 */
export function readScreenWipe(text: string, at: number, limit = Infinity): WipeScan {
    let pos = at + HOME.length
    let rows = 0
    let end = pos
    for (;;) {
        if (rows >= limit) return { kind: 'wipe', rows, end }
        let next = pos
        if (rows > 0) {
            const separator = SEPARATORS.find((candidate) => text.startsWith(candidate, pos))
            if (!separator) {
                const rest = text.slice(pos)
                if (SEPARATORS.some((candidate) => isPrefixOf(rest, candidate))) return { kind: 'open', rows, end }
                if (rest === '') return { kind: 'open', rows, end }
                return { kind: rows ? 'wipe' : 'none', rows, end }
            }
            next = pos + separator.length
        }
        if (text.startsWith(ERASE_ROW, next)) {
            rows++
            pos = next + ERASE_ROW.length
            end = pos
            continue
        }
        const rest = text.slice(next)
        if (rest === '' || isPrefixOf(rest, ERASE_ROW)) return { kind: 'open', rows, end }
        return { kind: rows ? 'wipe' : 'none', rows, end }
    }
}

/** Every ESC[H followed by at least one ESC[2K, with the rows it erases (no limit). */
export function findScreenWipes(text: string): ScreenWipe[] {
    const wipes: ScreenWipe[] = []
    let from = 0
    for (;;) {
        const at = text.indexOf(HOME, from)
        if (at < 0) return wipes
        const scan = readScreenWipe(text, at)
        if (scan.rows > 0) wipes.push({ at, end: scan.end, rows: scan.rows })
        from = Math.max(at + HOME.length, scan.end)
    }
}

/**
 * Claude repaints 2–57 ms after a pty resize (709 resizes in real 2.1.337 / 2.1.309 recordings, term-loss-1205
 * lane 4) and writes the conversation back after that wipe. Saving that screen would leave one more copy of it
 * in the scrollback per resize, so a wipe this close to the last resize passes untouched. Missing a wipe here
 * only means today's behaviour for it; a window too narrow duplicates a screen — hence wide.
 */
export const SCREEN_WIPE_RESIZE_WINDOW_MS = 1000
/**
 * A control key typed on its own (Ctrl+L, Ctrl+O, …) or Enter asks the program for a redraw: Claude 2.1.337 wipes
 * 26–27 ms after Ctrl+L and Ctrl+O, 111 ms after Enter approves a plan and 93 ms after Enter sends `/clear`, and
 * writes the conversation back, as after a resize. Same window, same reason. `/compact`'s wipe comes 5.7 s after its
 * Enter (the model writes the summary first), well outside it.
 */
export const SCREEN_WIPE_KEY_WINDOW_MS = SCREEN_WIPE_RESIZE_WINDOW_MS
/** A chunk that ends inside a wipe waits this long for the rest before it is passed on untouched. */
export const SCREEN_WIPE_HOLD_MS = 50
/** Erase in display: with scrollOnEraseInDisplay (rendering invariant 1) xterm moves the screen into the scrollback. */
export const SAVE_SCREEN = '\x1b[2J'

const ALT_SCREEN = /\x1b\[\?(?:1049|1047|47)([hl])/g
const OPEN_ESCAPE = /^\x1b(?:\[[\d;?]*)?$/

export interface ScreenWipeDecisions {
    saved: number
    skippedResize: number
    skippedKey: number
    skippedAltScreen: number
    /** Held bytes passed on untouched because the rest did not come in SCREEN_WIPE_HOLD_MS. */
    released: number
}

/** What a guard remembers between two reads, for the process that goes on with its pty (decision 0023, stage 2). */
export interface ScreenWipeGuardState {
    held: string
    altScreen: boolean
    altTail: string
    /** Null: never. */
    lastResizeAt: number | null
    lastKeyAt: number | null
}

/**
 * One per pty, in front of every reader of its output (TerminalManager.onData), so the renderer and the mirror
 * get the same bytes. When a program wipes the whole screen row by row, `ESC[2J` goes in after its `ESC[H`:
 * xterm moves the screen into the scrollback, then the program's own erases find empty rows — the screen ends
 * exactly as it would have, and the rows it held are kept. Nothing changes until all `rows` rows are seen to be
 * erased: a program clearing only some rows must keep the others, so a chunk that ends inside a wipe is held
 * (see SCREEN_WIPE_HOLD_MS).
 */
export class ScreenWipeGuard {
    private held = ''
    private altScreen = false
    private altTail = ''
    private lastResizeAt = Number.NEGATIVE_INFINITY
    private lastKeyAt = Number.NEGATIVE_INFINITY
    private rows: number
    private readonly now: () => number
    readonly decisions: ScreenWipeDecisions = { saved: 0, skippedResize: 0, skippedKey: 0, skippedAltScreen: 0, released: 0 }

    constructor(rows: number, now: () => number = Date.now, state?: ScreenWipeGuardState) {
        this.rows = rows
        this.now = now
        if (!state) return
        this.held = state.held
        this.altScreen = state.altScreen
        this.altTail = state.altTail
        this.lastResizeAt = state.lastResizeAt ?? Number.NEGATIVE_INFINITY
        this.lastKeyAt = state.lastKeyAt ?? Number.NEGATIVE_INFINITY
    }

    state(): ScreenWipeGuardState {
        const at = (time: number): number | null => (Number.isFinite(time) ? time : null)
        return { held: this.held, altScreen: this.altScreen, altTail: this.altTail, lastResizeAt: at(this.lastResizeAt), lastKeyAt: at(this.lastKeyAt) }
    }

    /** The pty was resized: the program's next wipe is its repaint for the new size. */
    resized(rows: number): void {
        this.rows = rows
        this.lastResizeAt = this.now()
    }

    /**
     * Input written to the pty. A lone control key counts, and so does anything ending in Enter — not Tab or Esc
     * (closing a dialog with Esc does not wipe the whole screen in 2.1.337; reports such as focus `ESC[I` are longer
     * than one byte and do not end in Enter).
     */
    input(data: string): void {
        if (!data) return
        const lone = data.length === 1 && data.charCodeAt(0) < 0x20 && data !== '\t' && data !== '\x1b'
        if (lone || data.endsWith('\r')) this.lastKeyAt = this.now()
    }

    get holding(): boolean {
        return this.held.length > 0
    }

    /** Output to pass on now. Bytes that may still turn out to be a wipe are kept until the next push or release(). */
    push(data: string): string {
        if (!this.held && data.indexOf(HOME) < 0 && !data.endsWith('\x1b') && !data.endsWith('\x1b[')) return this.pass(data)
        const text = this.held + data
        this.held = ''
        let out = ''
        let from = 0
        for (;;) {
            const at = text.indexOf(HOME, from)
            if (at < 0) {
                const keep = text.endsWith('\x1b[') ? 2 : text.endsWith('\x1b') ? 1 : 0
                out += this.pass(text.slice(from, text.length - keep))
                this.held = text.slice(text.length - keep)
                return out
            }
            out += this.pass(text.slice(from, at))
            const scan = readScreenWipe(text, at, Math.max(1, this.rows))
            if (scan.kind === 'open') {
                this.held = text.slice(at)
                return out
            }
            if (scan.kind === 'wipe' && scan.rows >= this.rows) {
                out += this.saves() ? HOME + SAVE_SCREEN + text.slice(at + HOME.length, scan.end) : text.slice(at, scan.end)
                from = scan.end
                continue
            }
            const end = Math.max(at + HOME.length, scan.end)
            out += this.pass(text.slice(at, end))
            from = end
        }
    }

    /** Held bytes, untouched — the rest of the wipe did not come. */
    release(): string {
        if (!this.held) return ''
        const out = this.held
        this.held = ''
        this.decisions.released++
        return this.pass(out)
    }

    private saves(): boolean {
        if (this.altScreen) {
            this.decisions.skippedAltScreen++
            return false
        }
        if (this.now() - this.lastResizeAt < SCREEN_WIPE_RESIZE_WINDOW_MS) {
            this.decisions.skippedResize++
            return false
        }
        if (this.now() - this.lastKeyAt < SCREEN_WIPE_KEY_WINDOW_MS) {
            this.decisions.skippedKey++
            return false
        }
        this.decisions.saved++
        return true
    }

    /** Passes bytes through, following the alternate screen (DECSET 1049 / 1047 / 47) — it has no scrollback. */
    private pass(text: string): string {
        if (!text) return text
        const scan = this.altTail ? this.altTail + text : text
        this.altTail = ''
        if (scan.indexOf('\x1b[?') >= 0) {
            for (const match of scan.matchAll(ALT_SCREEN)) this.altScreen = match[1] === 'h'
        }
        const escape = scan.lastIndexOf('\x1b')
        if (escape >= 0 && scan.length - escape <= 8 && OPEN_ESCAPE.test(scan.slice(escape))) this.altTail = scan.slice(escape)
        return text
    }
}
