import type { ShellPeek, StyledLine, StyledRun, TailLine } from '../shared/terminalStyle'
import { keepLineEnd, lineText, sameRunStyle, STYLED_LINE_CELLS } from '../shared/terminalStyle'
import type { Flushes, TerminalMirror } from './TerminalMirror'
import { keepLastLines, maskSecretLines, PRIVATE_KEY_LINES, type MaskOptions } from './maskSecrets'

/** As many logical lines as a feedback report carries: about four screens. */
export const SHELL_PEEK_LINES = 200

const MAX_SESSION_ID_LENGTH = 128

export interface ShellPeekSources {
    mirror: Pick<TerminalMirror, 'has' | 'styledLogicalTail'> & Flushes
    mask: MaskOptions
}

/** A stretch of a masked line shorter than this is drawn plain even if it matches the original: a lone letter of
 * `[REDACTED]` must not borrow the colour of a letter of the secret it hides. */
const MIN_KEPT_CHARS = 3
/** Past this many letter pairs (two 200-letter lines) a changed line is drawn plain rather than compared letter by letter. */
const MAX_COMPARED_PAIRS = 40_000

/**
 * A shell's last lines with their colours, masked as a feedback report masks them. The mask reads each line whole —
 * before any cutting — so a secret drawn in two colours, or a key name far from the end of a long line, is still caught;
 * only then is a long line cut to its end. What leaves main is the masked text: a line the mask left alone keeps its
 * colours; in a line it changed, the stretches it kept keep theirs and what it wrote is plain; rows it joined into one
 * come back plain.
 */
export function maskStyledLines(lines: Array<TailLine | StyledLine>, mask: MaskOptions): StyledLine[] {
    const tail = lines.map(line => (Array.isArray(line) ? { text: lineText(line), runs: line } : line))
    const { lines: masked, joined } = maskSecretLines(tail.map(line => line.text), mask)
    const out: StyledLine[] = []
    let i = 0
    masked.forEach((text, j) => {
        const shown = joined[j] === 1 ? restyle(wholeLine(tail[i]), text) : [{ text }]
        out.push(keepLineEnd(shown, STYLED_LINE_CELLS))
        i += joined[j]
    })
    return out
}

/** A line's text with the colours known for its end; the uncoloured front is plain. */
function wholeLine(line: TailLine): StyledLine {
    const front = line.text.length - lineText(line.runs).length
    return front > 0 ? [{ text: line.text.slice(0, front) }, ...line.runs] : line.runs
}

/** `line`'s colours on `text`, the masked form of it: matching stretches keep theirs, the rest is plain. */
export function restyle(line: StyledLine, text: string): StyledLine {
    const shown = lineText(line)
    if (shown === text) return line
    if (shown.length * text.length > MAX_COMPARED_PAIRS) return [{ text }]
    const before: Array<{ ch: string; style: Omit<StyledRun, 'text'> }> = []
    for (const run of line) {
        const { text: runText, ...style } = run
        for (const ch of Array.from(runText)) before.push({ ch, style })
    }
    const after = Array.from(text)
    if (before.length * after.length > MAX_COMPARED_PAIRS) return [{ text }]
    const styles: Array<Omit<StyledRun, 'text'>> = after.map(() => ({}))
    for (const [from, to, length] of matchingStretches(before.map(c => c.ch), after)) {
        if (length < MIN_KEPT_CHARS) continue
        for (let k = 0; k < length; k++) styles[to + k] = before[from + k].style
    }
    const out: StyledLine = []
    after.forEach((ch, k) => {
        const last = out[out.length - 1]
        if (last && sameRunStyle(last, styles[k])) last.text += ch
        else out.push({ text: ch, ...styles[k] })
    })
    return out
}

/** The longest common subsequence of `a` and `b` as stretches `[start in a, start in b, length]`, in order. */
function matchingStretches(a: string[], b: string[]): Array<[number, number, number]> {
    const width = b.length + 1
    const table = new Uint32Array((a.length + 1) * width)
    for (let x = a.length - 1; x >= 0; x--) {
        for (let y = b.length - 1; y >= 0; y--) {
            table[x * width + y] = a[x] === b[y] ? table[(x + 1) * width + y + 1] + 1 : Math.max(table[(x + 1) * width + y], table[x * width + y + 1])
        }
    }
    const stretches: Array<[number, number, number]> = []
    let x = 0
    let y = 0
    while (x < a.length && y < b.length) {
        if (a[x] === b[y] && table[x * width + y] === table[(x + 1) * width + y + 1] + 1) {
            const last = stretches[stretches.length - 1]
            if (last && last[0] + last[2] === x && last[1] + last[2] === y) last[2]++
            else stretches.push([x, y, 1])
            x++
            y++
        } else if (table[(x + 1) * width + y] >= table[x * width + y + 1]) x++
        else y++
    }
    return stretches
}

export async function buildShellPeek(sessionId: unknown, sources: ShellPeekSources): Promise<ShellPeek> {
    if (typeof sessionId !== 'string' || sessionId.length === 0 || sessionId.length > MAX_SESSION_ID_LENGTH) return { lines: [] }
    if (!sources.mirror.has(sessionId)) return { lines: [] }
    await sources.mirror.flush(sessionId)
    const read = sources.mirror.styledLogicalTail(sessionId, SHELL_PEEK_LINES + PRIVATE_KEY_LINES)
    const texts = read.map((line) => line.text)
    keepLastLines(texts, SHELL_PEEK_LINES)
    const shown = read.slice(-SHELL_PEEK_LINES).map((line, i) => (line.text === texts[i] ? line : { text: texts[i], runs: [{ text: texts[i] }] }))
    return { lines: maskStyledLines(shown, sources.mask) }
}
