import type { ShellPeek, StyledLine, StyledRun } from '../shared/terminalStyle'
import { lineText, sameRunStyle } from '../shared/terminalStyle'
import type { TerminalMirror } from './TerminalMirror'
import { maskSecretLines, type MaskOptions } from './maskSecrets'

/** As many logical lines as a feedback report carries: about four screens. */
export const SHELL_PEEK_LINES = 200

const MAX_SESSION_ID_LENGTH = 128

export interface ShellPeekSources {
    mirror: Pick<TerminalMirror, 'has' | 'flush' | 'styledLogicalTail'>
    mask: MaskOptions
}

/** A stretch of a masked line shorter than this is drawn plain even if it matches the original: a lone letter of
 * `[REDACTED]` must not borrow the colour of a letter of the secret it hides. */
const MIN_KEPT_CHARS = 3
/** Past this many letter pairs (two 200-letter lines) a changed line is drawn plain rather than compared letter by letter. */
const MAX_COMPARED_PAIRS = 40_000

/**
 * A shell's last lines with their colours, masked as a feedback report masks them. Masking reads whole lines, the way
 * the plain tail is masked, so a secret drawn in two colours is still caught. What leaves main is exactly the masked
 * text: a line the mask left alone keeps its colours; in a line it changed, the stretches it kept keep theirs and what it
 * wrote is plain; rows it joined into one come back as the masked text without colours.
 */
export function maskStyledLines(styled: StyledLine[], mask: MaskOptions): StyledLine[] {
    const plain = styled.map(lineText)
    const masked = maskSecretLines(plain, mask).lines
    const out: StyledLine[] = []
    let i = 0
    for (let j = 0; j < masked.length && i < plain.length; j++) {
        const take = rowsJoinedInto(plain, i, masked[j], plain.length - i - (masked.length - j), mask)
        out.push(take === 1 ? restyle(styled[i], masked[j]) : [{ text: masked[j] }])
        i += take
    }
    return out
}

/** How many rows from `i` the mask joined into `line`: the fewest whose joined text masks to it, else one. */
function rowsJoinedInto(plain: string[], i: number, line: string, joinsLeft: number, mask: MaskOptions): number {
    if (joinsLeft <= 0 || plain[i] === line) return 1
    for (let take = 2; take <= joinsLeft + 1 && i + take <= plain.length; take++) {
        const joined = plain.slice(i, i + take).join('')
        if (maskSecretLines([joined], { ...mask, joinLines: false }).lines[0] === line) return take
    }
    return 1
}

/** `line`'s colours on `text`, the masked form of it: matching stretches keep theirs, the rest is plain. */
export function restyle(line: StyledLine, text: string): StyledLine {
    if (lineText(line) === text) return line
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
    return { lines: maskStyledLines(sources.mirror.styledLogicalTail(sessionId, SHELL_PEEK_LINES), sources.mask) }
}
