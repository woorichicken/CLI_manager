import { execFile, type ExecFileException } from 'child_process'
import { promisify } from 'util'

const execFileAsync = promisify(execFile)

/** Commands that carry what a person typed. Each value reaches the program as one argument, never as words of a shell line. */

/** Words with a space or a bracket between them are a piece of text or code, found as written. A single word may be a pattern. */
const PIECE_OF_TEXT = /[\s()]/

/** `i++`, `a||b`, `/**` and `...` as patterns are in nearly every line, and what is read of that holds none with the word itself. */
const LETTERS_FIRST = /\+\+|\|\||\*\*|\.\.\./

/** Added as the last line of an answer that was cut: there is more than was read. ripgrep has no line of this type. */
export const CUT_LINE = '{"type":"cut"}'

const NOTHING_FOUND = 1

/** What ripgrep said when it did not end with matches it could print in full. A pattern it cannot read, or no ripgrep, is a failure. */
function answerOf(ended: ExecFileException & { stdout?: string }): string {
    if (ended.code === NOTHING_FOUND) return ''
    // execFile ends a program that prints more than it holds (1 MB); its last line is then a piece of one
    const read = String(ended.code) === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? ended.stdout ?? '' : ''
    const lines = read.slice(0, read.lastIndexOf('\n') + 1)
    if (!/^\{"type":"match"/m.test(lines)) throw ended
    return `${lines}${CUT_LINE}\n`
}

const ONLY_ASCII = /^[\x20-\x7e]*$/

/**
 * ripgrep counts the places of what was found in bytes, and gives a line that is not UTF-8 (a file in EUC-KR) as bytes. The
 * line becomes what can be read of it, with the places counted in that text. In ASCII the two counts are the same.
 */
function readable(line: string): string {
    if (ONLY_ASCII.test(line) && !line.includes('"lines":{"bytes":"')) return line
    const found = JSON.parse(line)
    if (found.type !== 'match') return line
    const { text, bytes: encoded } = found.data.lines
    const bytes = encoded === undefined ? Buffer.from(text) : Buffer.from(encoded, 'base64')
    // counted on from the place before: one line can be long and hold thousands of them
    let counted = 0
    let length = 0
    const place = (offset: number): number => {
        length += bytes.toString('utf8', counted, offset).length
        counted = offset
        return length
    }
    found.data.lines = { text: text ?? bytes.toString('utf8') }
    for (const part of found.data.submatches) Object.assign(part, { start: place(part.start), end: place(part.end) })
    return JSON.stringify(found)
}

const AS_PATTERN = ['--smart-case']

/** The letters as they are, small or capital, also in the files git ignores. Not in dot folders, nor in files over 1 MB. */
const AS_LETTERS_EVERYWHERE = ['--fixed-strings', '--ignore-case', '--no-ignore', '--glob=!.*/', '--max-filesize=1M']

/**
 * ripgrep's JSON lines for what was found: empty when nothing was, ended by CUT_LINE when there was more than is read.
 * A word that finds nothing as a pattern (`row[0]`, `user?.name`) is searched once more as the letters that were typed.
 */
export async function ripgrepJson(rgPath: string, folder: string, query: string, leftOut: readonly string[]): Promise<string> {
    const asLetters = PIECE_OF_TEXT.test(query) || LETTERS_FIRST.test(query)
    const found = (await search(rgPath, folder, query, leftOut, asLetters ? ['--fixed-strings', '--ignore-case'] : AS_PATTERN)) ||
        (await search(rgPath, folder, query, leftOut, AS_LETTERS_EVERYWHERE))
    if (found || PIECE_OF_TEXT.test(query) || !query.includes('...')) return found
    // the dots themselves are nowhere: `log...error` may mean any three letters
    const asPattern = await search(rgPath, folder, query, leftOut, AS_PATTERN).catch(() => '')
    return asPattern.endsWith(`${CUT_LINE}\n`) ? '' : asPattern
}

function search(rgPath: string, folder: string, query: string, leftOut: readonly string[], how: readonly string[]): Promise<string> {
    return execFileAsync(rgPath, [
        '--json',
        '--max-count', '5',
        '--max-columns', '500',
        '--no-heading',
        '--line-number',
        '--column',
        ...how,
        '--hidden',
        ...leftOut.map((name) => `--glob=!${name}/`),
        '-e', query,
        '--', '.'
    ], { cwd: folder }).then(({ stdout }) => stdout, answerOf).then((answer) => answer.split('\n').map(readable).join('\n'))
}

export interface PullRequestText {
    title: string
    body: string
    head?: string
}

/**
 * The new pull request's address, as `gh` prints it. `gh` runs under the person's login shell, where their token, PATH
 * and a wrapper of `gh` may be set. The text goes there in variables: zsh, bash and fish put a quoted one in place without reading it again.
 */
export async function createPullRequest(folder: string, { title, body, head }: PullRequestText, shell = process.env.SHELL || '/bin/zsh'): Promise<string> {
    const line = `cd "$CLIM_PR_FOLDER" && gh pr create "--title=$CLIM_PR_TITLE" "--body=$CLIM_PR_BODY"${head ? ' "--head=$CLIM_PR_HEAD"' : ''}`
    const env = { ...process.env, CLIM_PR_FOLDER: folder, CLIM_PR_TITLE: title, CLIM_PR_BODY: body, CLIM_PR_HEAD: head ?? '' }
    const { stdout } = await execFileAsync(shell, ['-l', '-c', line], { env })
    return stdout.trim()
}
