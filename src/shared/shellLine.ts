/** What a shell session's terminal does with a line right now — the Board's and the Map's session panel says it. */
export type ShellFront =
    /** its prompt is up: a line is a command */
    | { kind: 'shell' }
    /** a program is in front: a line is its input */
    | { kind: 'program'; name: string }
    /** another machine's, or it could not be told */
    | { kind: 'unknown' }
    /** it asks for a password: `prompt` is its own words */
    | { kind: 'secret'; prompt: string }
    /** a program drawing the whole screen: it reads keys, not lines */
    | { kind: 'fullscreen'; name?: string }
    /** nothing can be typed, and why */
    | { kind: 'closed'; reason: string }

export const canTakeLine = (front: ShellFront): boolean => front.kind !== 'fullscreen' && front.kind !== 'closed'

/** The same thing would read the line: what was up when the person wrote it is still up. */
export function sameFront(a: ShellFront, b: ShellFront): boolean {
    if (a.kind !== b.kind) return false
    if (a.kind === 'program' && b.kind === 'program') return a.name === b.name
    if (a.kind === 'secret' && b.kind === 'secret') return a.prompt === b.prompt
    return true
}

const PROMPT_SIGN = '[%$#>❯›»]'
const WORDS_AFTER_SIGN = new RegExp(`${PROMPT_SIGN}\\s+\\S`)
const ENDS_IN_SIGN = new RegExp(`${PROMPT_SIGN}$`)

/**
 * Does the terminal's line, read off the screen up to its cursor, hold words after a prompt? A guess, for a terminal
 * another Mac types into too: `shop % rm x` does; `shop %`, `~/a > b >` and a prompt with none of these signs do not.
 */
export function showsWordsAfterPrompt(line: string): boolean {
    const text = line.trimEnd()
    return !ENDS_IN_SIGN.test(text) && WORDS_AFTER_SIGN.test(text)
}

export interface ShellLineRequest {
    text: string
    /** what the panel showed when the line was written */
    front: ShellFront
    /** the person saw the words already on the terminal's line and wants them gone */
    clear?: boolean
}

export type ShellLineResult =
    | { status: 'sent' }
    /** `held`: the terminal's line as it stands, masked — words there would run together with these */
    | { status: 'rejected'; reason: 'line_busy'; message: string; held: string }
    | { status: 'rejected'; reason: 'changed' | 'bad_line' | 'closed' | 'failed'; message: string }

export const MAX_SHELL_LINE = 4000

/** One line of words, no control characters: a Tab would complete, an Esc would edit. */
export function shellLineProblem(text: unknown): string | null {
    if (typeof text !== 'string') return 'Not a line.'
    if (text.length > MAX_SHELL_LINE) return `A line holds ${MAX_SHELL_LINE.toLocaleString()} characters.`
    // eslint-disable-next-line no-control-regex
    if (/[\x00-\x1f\x7f-\x9f]/.test(text)) return 'One line of plain text only — go to the session for more.'
    return null
}
