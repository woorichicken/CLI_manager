/** Characters of a token: a secret or an address cut over lines goes on from one of these to another. */
const TOKEN_CHAR = '[A-Za-z0-9_\\-+/=.:@?&#%~]'
const ENDS_IN_TOKEN = new RegExp(`${TOKEN_CHAR}$`)
const BEGINS_WITH_TOKEN = new RegExp(`^${TOKEN_CHAR}`)
const ALL_TOKEN = new RegExp(`^${TOKEN_CHAR}+$`)
const HIDDEN = '[REDACTED]'
const HIDDEN_WORDS = /\[REDACTED\]|\(link\)/

type MaskLines = (lines: string[]) => string[]

const shown = (line: string): number => line.split(HIDDEN_WORDS).join('').length

/** What `masked` hides of `line`; null when that cannot be told. */
function hiddenIn(line: string, masked: string): string | null {
    const around = masked.split(HIDDEN_WORDS)
    if (around.length === 1) return ''
    if (around.length > 2 || !line.startsWith(around[0]) || !line.endsWith(around[1])) return null
    return line.slice(around[0].length, line.length - around[1].length)
}

/** As much of what follows a line as shows whether a token begins on it; a longer one is then hidden to its end. */
const LOOK_AHEAD = 2_000

/** `part` as one line. What is hidden on a line of its own does not come back because the line before it was put against it. */
function asOne(part: string[], apart: string[], mask: MaskLines): string {
    const one = mask([part.join('')])[0]
    const keeps = part.every((line, index) => {
        const hidden = hiddenIn(line, apart[index])
        return hidden !== null && (hidden === '' || !one.includes(hidden))
    })
    return keeps ? one : HIDDEN
}

/** Lines that a token may run through: from the first on which one begins that is hidden only as a whole, they are one line. */
function maskRun(run: string[], mask: MaskLines): string[] {
    const apart = run.map((line) => mask([line])[0])
    const shownApart = apart.map((line) => shown(line))
    for (let from = 0; from < run.length - 1; from++) {
        let [ahead, visible, to] = ['', 0, from]
        while (to < run.length && (to < from + 2 || ahead.length < LOOK_AHEAD)) {
            ahead += run[to]
            visible += shownApart[to++]
        }
        if (shown(mask([ahead])[0]) < visible) return [...run.slice(0, from), asOne(run.slice(from), apart.slice(from), mask)]
    }
    return run
}

/**
 * Hides what `mask` hides, also where it is cut over two lines or more. Those lines become one, and only those: a text
 * keeps its other lines. For words that were written; a terminal's rows are joined by maskSecretLines itself.
 */
export function maskText(text: string, mask: MaskLines): string {
    const lines = text.split(/\r\n?|\n/)
    const whole: string[] = []
    for (let at = 0; at < lines.length; ) {
        let last = at
        while (last + 1 < lines.length && (last === at || ALL_TOKEN.test(lines[last])) && ENDS_IN_TOKEN.test(lines[last]) && BEGINS_WITH_TOKEN.test(lines[last + 1])) last++
        const run = lines.slice(at, last + 1)
        const masked = run.length > 1 ? maskRun(run, mask) : run
        // untouched, its last line may begin the next token
        const next = masked === run && run.length > 1 ? last : last + 1
        whole.push(...(next === last ? run.slice(0, -1) : masked))
        at = next
    }
    return mask(whole).join('\n')
}

/** The same on one line. Hidden again there: a name of a secret and its value may meet only then. */
export const maskOneLine = (text: string, mask: MaskLines): string => maskText(maskText(text, mask).replace(/\s+/g, ' ').trim(), mask)
