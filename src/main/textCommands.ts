import { execFile } from 'child_process'
import { promisify } from 'util'

const execFileAsync = promisify(execFile)

/** Commands that carry what a person typed. Each value reaches the program as one argument, never as words of a shell line. */

/** Words with a space or a bracket between them are a piece of text or code, found as written. A single word may be a pattern. */
const PIECE_OF_TEXT = /[\s()]/

export async function ripgrepJson(rgPath: string, folder: string, query: string, leftOut: readonly string[]): Promise<string> {
    const { stdout } = await execFileAsync(rgPath, [
        '--json',
        '--max-count', '5',
        '--max-columns', '500',
        '--no-heading',
        '--line-number',
        '--column',
        ...(PIECE_OF_TEXT.test(query) ? ['--fixed-strings', '--ignore-case'] : ['--smart-case']),
        '--hidden',
        ...leftOut.map((name) => `--glob=!${name}/`),
        '-e', query,
        '--', '.'
    ], { cwd: folder })
    return stdout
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
