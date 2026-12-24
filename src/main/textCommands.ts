import { execFile } from 'child_process'
import { promisify } from 'util'

const execFileAsync = promisify(execFile)

/** Commands that carry what a person typed. Each value is one argument of the program: no shell ever reads it. */

export async function ripgrepJson(rgPath: string, folder: string, query: string, leftOut: readonly string[]): Promise<string> {
    const { stdout } = await execFileAsync(rgPath, [
        '--json',
        '--max-count', '5',
        '--max-columns', '500',
        '--no-heading',
        '--line-number',
        '--column',
        '--smart-case',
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

/** The new pull request's address, as `gh` prints it. */
export async function createPullRequest(folder: string, { title, body, head }: PullRequestText, gh = 'gh'): Promise<string> {
    const { stdout } = await execFileAsync(gh, ['pr', 'create', `--title=${title}`, `--body=${body}`, ...(head ? [`--head=${head}`] : [])], { cwd: folder })
    return stdout.trim()
}
