import { execFile } from 'child_process'
import { realpath } from 'fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'path'
import { promisify } from 'util'
import { appLog } from './appLog'

const runGit = promisify(execFile)
const FOLDER_TIMEOUT_MS = 4_000
const RETRY_MS = 60_000
const INSIDE_TTL_MS = 60_000
const MAX_GIT_OUTPUT = 16 * 1024 * 1024

export interface WorktreeFile {
    id: string
    changedAt: number
}

interface Answers {
    worktrees: boolean | { applied: Promise<boolean>; reload: boolean }
    branch: string | null
    home: boolean
    place: string
    identity: string | null
    owner: string
    worktreeFile: WorktreeFile | null
}
type Check = keyof Answers
type Pending = { check: Check; controller: AbortController; answer: Promise<unknown> }

export class WorkspaceReads {
    private readonly active = new Map<string, Pending>()
    private readonly delayed = new Set<string>()
    private readonly warned = new Map<string, Check>()
    private readonly reachable = new Set<string>()
    private readonly insideUntil = new Map<string, number>()
    private readonly late = new Map<string, { check: Check; value: unknown }>()
    private closed = false

    constructor(
        private readonly notify: (folder: string, retry: boolean, treesDone?: boolean) => void,
        readonly timeoutMs = FOLDER_TIMEOUT_MS,
        private readonly retryMs = RETRY_MS,
        private readonly killMs = 60_000,
        private readonly probe?: (folder: string, signal: AbortSignal) => Promise<boolean>
    ) {}

    /** A live worktree in Git's answer can be read without another startup probe. */
    listedWorktree(folder: string): void {
        const key = resolve(folder)
        if (!this.delayed.has(key) && !this.warned.has(key)) this.reachable.add(key)
    }

    listing(folder: string): boolean {
        return this.active.get(resolve(folder))?.check === 'worktrees'
    }

    close(): void {
        this.closed = true
        this.late.clear()
        for (const task of this.active.values()) task.controller.abort()
    }

    async read<K extends Check>(folder: string, check: K, run: (signal: AbortSignal, inside: boolean) => Promise<Answers[K]>, probeFirst = true): Promise<Answers[K] | undefined> {
        const key = resolve(folder)
        while (!this.closed && !this.delayed.has(key)) {
            const completed = this.late.get(key)
            if (completed?.check === check) {
                this.late.delete(key)
                return completed.value as Answers[K]
            }
            const pending = this.active.get(key)
            if (pending) {
                if (pending.check === check) return pending.answer as Promise<Answers[K] | undefined>
                await pending.answer.catch(() => undefined)
                continue
            }

            const controller = new AbortController()
            const { signal } = controller
            let timer: NodeJS.Timeout
            let isProbing = false
            const delay = () => {
                if (!this.delayed.has(key)) appLog.event('workspace-read-late', { kind: check, probing: isProbing, late: this.delayed.size + 1 })
                this.delayed.add(key)
                this.reachable.delete(key)
                this.insideUntil.delete(key)
                if (!this.warned.has(key)) {
                    this.warned.set(key, check)
                    this.notify(folder, false)
                }
            }
            const deadline = new Promise<undefined>(done => {
                timer = setTimeout(() => {
                    delay()
                    done(undefined)
                }, this.timeoutMs)
            })
            // A slow answer is still useful. Only stop an unresponsive child at the longer deadline.
            const stop = setTimeout(() => controller.abort(), this.killMs)
            const job = Promise.resolve().then(async () => {
                // A folder that answered once stays reachable until a read stalls.
                // Only a recent positive repository answer can replace one list's rev-parse.
                if (this.probe && check !== 'worktrees' && (probeFirst || this.warned.has(key)) && !this.reachable.has(key)) {
                    isProbing = true
                    const inside = await this.probe(folder, signal)
                    isProbing = false
                    signal.throwIfAborted()
                    if (!this.delayed.has(key)) {
                        this.reachable.add(key)
                        if (inside) this.insideUntil.set(key, Date.now() + INSIDE_TTL_MS)
                    }
                }
                const inside = check === 'worktrees' && (this.insideUntil.get(key) ?? 0) > Date.now()
                if (check === 'worktrees') this.insideUntil.delete(key)
                const value = await run(signal, inside)
                signal.throwIfAborted()
                if (check === 'worktrees' && !this.delayed.has(key)) this.reachable.add(key)
                if (this.warned.get(key) === check) this.warned.delete(key)
                if (this.delayed.has(key) && check !== 'worktrees' && check !== 'identity' && check !== 'owner' && check !== 'worktreeFile') this.late.set(key, { check, value })
                return value
            })
            const finish = (answered: boolean) => {
                clearTimeout(timer)
                clearTimeout(stop)
                this.active.delete(key)
                // A failed launch or a signal is no answer about the Home directory.
                if (!answered && !this.closed && check === 'home') delay()
                if (this.closed || !this.delayed.has(key)) return
                const resume = () => {
                    this.delayed.delete(key)
                    if (!this.closed) this.notify(folder, true, answered && check === 'worktrees')
                }
                if (answered) resume()
                else setTimeout(resume, this.retryMs).unref()
            }
            job.then(() => finish(true), () => finish(false))
            const answer = Promise.race([check === 'home' ? job.catch(() => undefined) : job, deadline])
            this.active.set(key, { check, controller, answer })
            return answer
        }
        return undefined
    }
}

// Git can answer even for an absent folder or an unreadable repository. Only a
// running process that has not answered must keep access/realpath out of libuv.
export async function probeFolder(folder: string, signal: AbortSignal): Promise<boolean> {
    try {
        return await insideWorkTree(folder, signal)
    } catch (error) {
        signal.throwIfAborted()
        if (typeof (error as { code?: unknown }).code !== 'number') throw error
        return false
    }
}

async function git(folder: string, signal: AbortSignal, ...args: string[]): Promise<string> {
    signal.throwIfAborted()
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)))
    const output = runGit('git', ['-C', resolve(folder), ...args], { env: { ...env, LC_ALL: 'C' }, maxBuffer: MAX_GIT_OUTPUT })
    const stop = () => output.child.kill('SIGKILL')
    signal.addEventListener('abort', stop, { once: true })
    try {
        return (await output).stdout
    } finally {
        signal.removeEventListener('abort', stop)
    }
}

export async function startupRepository(folder: string, home: string): Promise<string[] | null> {
    try {
        if (!isAbsolute(folder) || !isAbsolute(home)) return null
        const signal = AbortSignal.timeout(FOLDER_TIMEOUT_MS)
        const paths = (await git(folder, signal, 'rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir', '--absolute-git-dir'))
            .replace(/\n$/, '').split('\n')
        if (paths.length !== 3 || !paths.every(path => isAbsolute(path) && !path.includes('\r'))) return null
        const [top, common, local, cwd, user] = await Promise.all([...paths, folder, home].map(dir => realpath(dir)))
        const includesHome = (root: string) => user === root || user.startsWith(join(root, '/'))
        if (signal.aborted || cwd === user || includesHome(top)) return null
        if (common === local) return [top]
        if (basename(common) !== '.git' || includesHome(dirname(common))) return null
        return [top, dirname(common)]
    } catch {
        return null
    }
}

async function insideWorkTree(folder: string, signal: AbortSignal): Promise<boolean> {
    try {
        return (await git(folder, signal, 'rev-parse', '--is-inside-work-tree')).trim() === 'true'
    } catch (error) {
        if ((error as { code?: number }).code === 128 &&
            /not a git repository|cannot change to .*: (No such file or directory|Not a directory)/i.test(String(error))) return false
        throw error
    }
}

export async function listWorktrees(folder: string, signal: AbortSignal, inside: boolean): Promise<string | null> {
    if (!inside && !await insideWorkTree(folder, signal)) return null
    return git(folder, signal, 'worktree', 'list', '--porcelain')
}

export async function currentGitBranch(folder: string, signal: AbortSignal): Promise<string | null> {
    if (!await insideWorkTree(folder, signal)) return null
    const branches = await git(folder, signal, 'branch', '-v', '-a')
    const current = branches.split('\n').find(line => line.startsWith('* ')) ?? ''
    return /^\* \((?:HEAD )?detached (?:from|at) (\S+)\)\s/.exec(current)?.[1]
        ?? /^\* (\S+)\s+[a-z0-9]+\b/.exec(current)?.[1] ?? ''
}
