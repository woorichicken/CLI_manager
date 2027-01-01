import { execFile, type ExecFileException } from 'child_process'
import { promisify } from 'util'

const execFileAsync = promisify(execFile)

/** Commands that carry what a person typed. Each value reaches the program as one argument, never as words of a shell line. */

/** Words with a space or a bracket between them are a piece of text or code, found as written. A single word may be a pattern. */
const PIECE_OF_TEXT = /[\s()]/

/** What reads as more than its letters: `.id`, `i++`, `||` and `user?` are written in code, and as patterns are in nearly every line. */
const PATTERN_SIGN = /[\\.+*?|[\]{}^$]/

/** Added as the last line of an answer that was cut: there is more than was read. ripgrep has no line of this type. */
export const CUT_LINE = '{"type":"cut"}'

const NOTHING_FOUND = 1

/** As many lines as the search window is given: `maxResults` of «search-content». */
const LINES_SHOWN = 200

/** execFile ends a program that prints more than it holds (1 MB). */
const saidTooMuch = (ended: ExecFileException): boolean => String(ended.code) === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'

/**
 * What ripgrep said when it did not end with matches it could print in full. A pattern it cannot read, or no ripgrep, is a
 * failure, and so is an answer that was cut before it had the lines to show: nothing would say that others are missing.
 */
function answerOf(ended: ExecFileException & { stdout?: string }): string {
    if (ended.code === NOTHING_FOUND) return ''
    const read = saidTooMuch(ended) ? ended.stdout ?? '' : ''
    // the last line is a piece of one
    const lines = read.slice(0, read.lastIndexOf('\n') + 1)
    if ((lines.match(/^\{"type":"match"/gm) ?? []).length < LINES_SHOWN) throw ended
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

const wasCut = (answer: string): boolean => answer.endsWith(`${CUT_LINE}\n`)

/** One line of a bundle can be longer than all that is read. The slower search leaves such files out as well. */
const SMALL_FILES = '--max-filesize=1M'

const AS_PATTERN = ['--smart-case']
const AS_LETTERS = ['--fixed-strings', '--ignore-case']

/**
 * What the slower search finds, for a search that stands in for it: small or capital, also in the files git ignores and behind
 * links, not in dot folders, nor in files over 1 MB. A link that leads nowhere, or back to a folder it is in, makes this a failure.
 */
const AS_THE_SLOWER_SEARCH = ['--ignore-case', '--no-ignore', '--follow', '--glob=!.*/', SMALL_FILES]
const AS_LETTERS_EVERYWHERE = ['--fixed-strings', ...AS_THE_SLOWER_SEARCH]

/**
 * ripgrep's JSON lines for what was found: empty when nothing was, ended by CUT_LINE when there was more than is read.
 *
 * The answer is that of one search, never a mix of two. A word that may be a pattern is read as one, and as the letters that
 * were typed when the pattern finds nothing (`row[0]`), or so much that what is read of it may hold none with the word itself
 * (`.id`). When those letters are nowhere, what the pattern found is the answer (`const|let`). When they could not be looked
 * for everywhere, there is no answer: the pattern's would hide that.
 */
export async function ripgrepJson(rgPath: string, folder: string, query: string, leftOut: readonly string[], signal?: AbortSignal): Promise<string> {
    const find = (how: readonly string[]): Promise<string> => search(rgPath, folder, query, leftOut, how, signal)
    const findLetters = async (): Promise<string> => (await find(AS_LETTERS)) || find(AS_LETTERS_EVERYWHERE)

    if (PIECE_OF_TEXT.test(query)) return findLetters()
    let pattern: string
    try {
        pattern = await find(AS_PATTERN)
    } catch (ended) {
        // `||` is found between all letters: a line's answer is so long that too few lines are read, as with one that was cut
        const letters = !signal?.aborted && saidTooMuch(ended as ExecFileException) && PATTERN_SIGN.test(query) ? await findLetters() : ''
        if (!letters) throw ended
        return letters
    }
    if (!pattern) return find(AS_LETTERS_EVERYWHERE)
    if (!wasCut(pattern) || !PATTERN_SIGN.test(query)) return pattern
    return (await findLetters()) || pattern
}

async function search(rgPath: string, folder: string, query: string, leftOut: readonly string[], how: readonly string[], signal?: AbortSignal): Promise<string> {
    const ask = (which: readonly string[]): Promise<string> => execFileAsync(rgPath, [
        '--json',
        '--sort', 'path',
        '--max-count', '5',
        '--max-columns', '500',
        '--no-heading',
        '--line-number',
        '--column',
        ...which,
        '--hidden',
        ...leftOut.map((name) => `--glob=!${name}/`),
        '-e', query,
        '--', '.'
    ], { cwd: folder, signal }).then(({ stdout }) => stdout, answerOf)

    const answer = await ask(how).catch(async (ended: ExecFileException) => {
        if (signal?.aborted || !saidTooMuch(ended) || how.includes(SMALL_FILES)) throw ended
        // of --smart-case and --ignore-case the last one counts
        const ofSmallFiles = await ask([...how, ...AS_THE_SLOWER_SEARCH])
        // read whole or not, the large files hold more
        return !ofSmallFiles || wasCut(ofSmallFiles) ? ofSmallFiles : `${ofSmallFiles}${CUT_LINE}\n`
    })
    return answer.split('\n').map(readable).join('\n')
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
