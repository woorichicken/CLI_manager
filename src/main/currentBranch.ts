import { promises as fs, type Stats } from 'fs'
import { dirname, join, resolve } from 'path'

/** `null`: the folder is gone or in no work tree. `''`: a repository whose branch has no commit yet. */
export type CurrentBranch = string | null

export interface CurrentBranchDeps {
    askGit: (folder: string) => Promise<CurrentBranch>
    onError: (error: unknown) => void
    now?: () => number
}

type FromFiles = { branch: CurrentBranch } | { onlyGitKnows: string }

interface GitAnswer {
    state: string
    branch: CurrentBranch
    failedAt?: number
}

const FOLDERS_AT_ONCE = 8
const ASK_AGAIN_AFTER_FAILURE_MS = 60_000

/** What changes when the answer of a folder that only git can name changes. */
const STATE_FILES = ['HEAD', 'logs/HEAD', 'config', 'config.worktree', 'reftable/tables.list', 'rebase-merge', 'rebase-apply', 'BISECT_START']
const SHARED_STATE_FILES = ['config', 'reftable/tables.list', 'packed-refs', 'refs/tags', 'refs/remotes']

const HARMLESS_EXTENSIONS = new Set(['objectformat', 'partialclone'])
const CONFIG_SECTION = /^\[\s*([\w.-]+)(?:\s+"(?:[^"\\]|\\.)*")?\s*\]$/
const CONFIG_VALUE = /^([A-Za-z][\w-]*)\s*(?:=\s*(.*))?$/
const CONFIG_FALSE = /^"?(false|no|off|0|)"?\s*([;#].*)?$/i

const isGone = (error: unknown): boolean => ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException)?.code ?? '')

async function orNull<T>(read: Promise<T>): Promise<T | null> {
    try {
        return await read
    } catch (error) {
        if (isGone(error)) return null
        throw error
    }
}

const statOf = (path: string): Promise<Stats | null> => orNull(fs.stat(path))
const textOf = (path: string): Promise<string | null> => orNull(fs.readFile(path, 'utf-8'))

/** True when the config leaves the work tree and the refs where git puts them by default. */
function isPlainConfig(config: string, linkedWorktree: boolean): boolean {
    let section = ''
    for (const raw of config.split('\n')) {
        const line = raw.trim()
        if (!line || line.startsWith('#') || line.startsWith(';')) continue
        const header = CONFIG_SECTION.exec(line)
        if (header) {
            section = header[1].toLowerCase()
            if (section.startsWith('include')) return false
            continue
        }
        const entry = CONFIG_VALUE.exec(line)
        if (!entry || line.endsWith('\\')) return false
        const key = entry[1].toLowerCase()
        if (section === 'extensions' && !HARMLESS_EXTENSIONS.has(key)) return false
        if (section !== 'core' || linkedWorktree) continue
        if (key === 'worktree') return false
        if (key === 'bare' && (entry[2] === undefined || !CONFIG_FALSE.test(entry[2]))) return false
    }
    return true
}

async function hasGitDirFiles(dir: string): Promise<boolean> {
    if (!(await statOf(join(dir, 'HEAD')))?.isFile()) return false
    const [objects, refs] = await Promise.all([statOf(join(dir, 'objects')), statOf(join(dir, 'refs'))])
    return Boolean(objects?.isDirectory() && refs?.isDirectory())
}

async function stateOf(gitDir: string, sharedDir: string): Promise<string> {
    const files = [...STATE_FILES.map((name) => join(gitDir, name)), ...SHARED_STATE_FILES.map((name) => join(sharedDir, name))]
    const stats = await Promise.all(files.map((file) => fs.stat(file).catch(() => null)))
    const head = await fs.readFile(join(gitDir, 'HEAD'), 'utf-8').catch(() => '')
    return [gitDir, head, ...stats.map((stat) => (stat ? `${stat.mtimeMs}:${stat.size}` : '-'))].join('\n')
}

async function branchExists(sharedDir: string, branch: string): Promise<boolean> {
    if ((await statOf(join(sharedDir, 'refs/heads', branch)))?.isFile()) return true
    const packed = await textOf(join(sharedDir, 'packed-refs'))
    return packed?.split('\n').some((line) => line.endsWith(` refs/heads/${branch}`)) ?? false
}

async function readRepository(workTree: string, dotGit: Stats): Promise<FromFiles> {
    let gitDir = join(workTree, '.git')
    if (dotGit.isFile()) {
        const pointer = /^gitdir: (.+?)[\r\n]*$/.exec((await textOf(gitDir)) ?? '')
        if (!pointer) return { onlyGitKnows: await stateOf(gitDir, gitDir) }
        gitDir = resolve(workTree, pointer[1])
    }
    const gitDirStat = await statOf(gitDir)
    if (!gitDirStat) return { branch: null }

    const commonDir = (await textOf(join(gitDir, 'commondir')))?.trim()
    const sharedDir = commonDir ? resolve(gitDir, commonDir) : gitDir
    const onlyGit = async (): Promise<FromFiles> => ({ onlyGitKnows: await stateOf(gitDir, sharedDir) })

    // git refuses a repository of another user unless safe.directory names it
    const user = process.getuid?.()
    const owners = [gitDirStat.uid, dotGit.uid, (await statOf(workTree))?.uid]
    if (user !== undefined && owners.some((owner) => owner !== user)) return onlyGit()

    const [head, config, objects, refs] = await Promise.all([
        textOf(join(gitDir, 'HEAD')),
        textOf(join(sharedDir, 'config')),
        statOf(join(sharedDir, 'objects')),
        statOf(join(sharedDir, 'refs'))
    ])
    const branch = /^ref:\s*refs\/heads\/(\S+)\s*$/.exec(head ?? '')?.[1]
    if (!branch || branch.includes('..') || !objects?.isDirectory() || !refs?.isDirectory()) return onlyGit()
    if (config !== null && !isPlainConfig(config, commonDir !== undefined)) return onlyGit()
    return { branch: (await branchExists(sharedDir, branch)) ? branch : '' }
}

async function readFromFiles(folder: string): Promise<FromFiles> {
    const start = await orNull(fs.realpath(folder))
    if (start === null || !(await statOf(start))?.isDirectory()) return { branch: null }
    for (let dir = start; ; dir = dirname(dir)) {
        const dotGit = await statOf(join(dir, '.git'))
        if (dotGit) return readRepository(dir, dotGit)
        // a bare repository, or a folder inside a .git: git finds a repository there, but no work tree
        if (await hasGitDirFiles(dir)) return { branch: null }
        if (dir === dirname(dir)) return { branch: null }
    }
}

/**
 * The branch each folder is on, from the repository's own files: no git process for an ordinary branch. git is asked
 * where the files do not say it (a detached HEAD, a rebase, reftable, a submodule …), and again only after they changed.
 */
export class CurrentBranches {
    private readonly gitAnswers = new Map<string, GitAnswer>()

    constructor(private readonly deps: CurrentBranchDeps) {}

    async read(folders: string[]): Promise<CurrentBranch[]> {
        const branches: CurrentBranch[] = new Array(folders.length).fill(null)
        let next = 0
        const readOn = async (): Promise<void> => {
            while (next < folders.length) {
                const at = next++
                branches[at] = await this.readOne(folders[at])
            }
        }
        await Promise.all(Array.from({ length: Math.min(FOLDERS_AT_ONCE, folders.length) }, readOn))
        return branches
    }

    private async readOne(folder: string): Promise<CurrentBranch> {
        const read = await readFromFiles(folder).catch((error): FromFiles => ({ onlyGitKnows: `unreadable ${(error as NodeJS.ErrnoException)?.code}` }))
        if ('branch' in read) return read.branch
        const now = this.deps.now ?? Date.now
        const known = this.gitAnswers.get(folder)
        const stillFailing = known?.failedAt !== undefined && now() - known.failedAt < ASK_AGAIN_AFTER_FAILURE_MS
        if (known?.state === read.onlyGitKnows && (known.failedAt === undefined || stillFailing)) return known.branch
        const answer: GitAnswer = { state: read.onlyGitKnows, branch: null }
        try {
            answer.branch = await this.deps.askGit(folder)
        } catch (error) {
            answer.failedAt = now()
            this.deps.onError(error)
        }
        this.gitAnswers.set(folder, answer)
        return answer.branch
    }
}
