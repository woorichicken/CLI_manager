import type { ShellFront } from './shellLine'

/** A stretch of one line drawn alike. Colours are CSS; absent means the terminal's own. */
export interface StyledRun {
    text: string
    fg?: string
    bg?: string
    bold?: boolean
    italic?: boolean
    dim?: boolean
    underline?: boolean
    strike?: boolean
}

/** One logical line (wrapped rows joined), as runs. */
export type StyledLine = StyledRun[]

/**
 * One logical line as the mirror reads it for the panel: its whole text, and the colours of its end — `runs` is the end
 * of `text` (all of it, unless the line is longer than `STYLED_LINE_CELLS`). The mask reads `text`, whole.
 */
export interface TailLine {
    text: string
    runs: StyledLine
}

/** How much of one long line the panel shows: its end. */
export const STYLED_LINE_CELLS = 4096

/** The last `max` letters of a line, with an ellipsis in front when it was cut. */
export function keepLineEnd(line: StyledLine, max: number): StyledLine {
    const total = line.reduce((sum, run) => sum + Array.from(run.text).length, 0)
    if (total <= max) return line
    let skip = total - max
    const out: StyledLine = [{ text: '…', dim: true }]
    for (const run of line) {
        const letters = Array.from(run.text)
        if (skip >= letters.length) {
            skip -= letters.length
            continue
        }
        out.push({ ...run, text: letters.slice(skip).join('') })
        skip = 0
    }
    return out
}

/** A shell's last lines for the Board's and the Map's session panel, already masked. */
export interface ShellPeek {
    lines: StyledLine[]
    /** What a line typed now would do (shellLine). */
    front?: ShellFront
}

/** The colours the session's terminal draws with (TerminalView's theme over xterm.js's palette). */
export const TERMINAL_FOREGROUND = '#e0e0e0'
export const TERMINAL_BACKGROUND = '#0f0f12'

/** xterm.js's DEFAULT_ANSI_COLORS, which TerminalView keeps (its theme sets no ANSI colour). */
export const ANSI_COLORS: readonly string[] = [
    '#2e3436', '#cc0000', '#4e9a06', '#c4a000', '#3465a4', '#75507b', '#06989a', '#d3d7cf',
    '#555753', '#ef2929', '#8ae234', '#fce94f', '#729fcf', '#ad7fa8', '#34e2e2', '#eeeeec'
]

const CUBE_STEPS = [0x00, 0x5f, 0x87, 0xaf, 0xd7, 0xff]
const CUBE_START = 16
const GREY_START = 232
const GREY_BASE = 8
const GREY_STEP = 10

const hex = (r: number, g: number, b: number): string => `#${[r, g, b].map(v => v.toString(16).padStart(2, '0')).join('')}`

/** The 256-colour palette entry `index`, as xterm.js builds it. */
export function paletteColor(index: number): string {
    if (index < CUBE_START) return ANSI_COLORS[index]
    if (index < GREY_START) {
        const n = index - CUBE_START
        return hex(CUBE_STEPS[Math.floor(n / 36)], CUBE_STEPS[Math.floor(n / 6) % 6], CUBE_STEPS[n % 6])
    }
    const v = GREY_BASE + (index - GREY_START) * GREY_STEP
    return hex(v, v, v)
}

/** A 24-bit colour as xterm.js stores it (0xRRGGBB). */
export function rgbColor(value: number): string {
    return hex((value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff)
}

/** A cell's colour as xterm.js reports it: the terminal's own, a palette index, or 24-bit. */
export type CellColor = { kind: 'default' } | { kind: 'palette'; index: number } | { kind: 'rgb'; value: number }

export interface CellStyle {
    fg: CellColor
    bg: CellColor
    bold: boolean
    italic: boolean
    dim: boolean
    underline: boolean
    strike: boolean
    inverse: boolean
    invisible: boolean
}

/** Bold text in one of the first eight colours is drawn in its bright twin, as xterm.js does by default. */
const BRIGHT_OFFSET = 8

function cssColor(color: CellColor, bold: boolean): string | undefined {
    if (color.kind === 'palette') return paletteColor(bold && color.index < BRIGHT_OFFSET ? color.index + BRIGHT_OFFSET : color.index)
    if (color.kind === 'rgb') return rgbColor(color.value)
    return undefined
}

/** What a run of cells in this style carries: CSS colours (inverse swapped in), and the marks that show. */
export function runStyle(style: CellStyle): Omit<StyledRun, 'text'> {
    let fg = cssColor(style.fg, style.bold)
    let bg = cssColor(style.bg, false)
    if (style.inverse) {
        const swapped = fg ?? TERMINAL_FOREGROUND
        fg = bg ?? TERMINAL_BACKGROUND
        bg = swapped
    }
    if (style.invisible) fg = bg ?? TERMINAL_BACKGROUND
    return {
        ...(fg ? { fg } : {}),
        ...(bg ? { bg } : {}),
        ...(style.bold ? { bold: true } : {}),
        ...(style.italic ? { italic: true } : {}),
        ...(style.dim ? { dim: true } : {}),
        ...(style.underline ? { underline: true } : {}),
        ...(style.strike ? { strike: true } : {})
    }
}

export function sameRunStyle(a: Omit<StyledRun, 'text'>, b: Omit<StyledRun, 'text'>): boolean {
    return a.fg === b.fg && a.bg === b.bg && !!a.bold === !!b.bold && !!a.italic === !!b.italic &&
        !!a.dim === !!b.dim && !!a.underline === !!b.underline && !!a.strike === !!b.strike
}

export function lineText(line: StyledLine): string {
    return line.map(run => run.text).join('')
}

/** Spaces at the end of a line that nothing is drawn under: what a plain text tail trims too. */
export function trimLineEnd(line: StyledLine): StyledLine {
    const out = line.map(run => ({ ...run }))
    while (out.length > 0) {
        const last = out[out.length - 1]
        if (last.bg || last.underline || last.strike) break
        const trimmed = last.text.replace(/\s+$/, '')
        if (trimmed.length > 0) {
            last.text = trimmed
            break
        }
        out.pop()
    }
    return out
}
