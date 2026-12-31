import type { BranchFromFiles, CurrentBranch } from './repositoryFiles'
import { WorkspaceReads } from './workspaceReads'

export interface CurrentBranchDeps {
    /** `branchFromFiles`, where a file that does not open holds nothing of the app's. */
    fromFiles: (folder: string, signal: AbortSignal) => Promise<BranchFromFiles>
    askGit: (folder: string, signal: AbortSignal) => Promise<CurrentBranch>
    onError: (error: unknown) => void
    now?: () => number
    reads?: WorkspaceReads
}

interface GitAnswer {
    state: string | null
    branch: CurrentBranch
    failedAt?: number
}

const FOLDERS_AT_ONCE = 8
const ASK_AGAIN_AFTER_FAILURE_MS = 60_000

/**
 * The branch each folder is on, from the repository's own files: no git process for an ordinary branch. git is asked
 * where the files do not say it (a detached HEAD, a rebase, reftable, a submodule …), and again only after they changed.
 */
export class CurrentBranches {
    private readonly gitAnswers = new Map<string, GitAnswer>()

    private readonly reads: WorkspaceReads

    constructor(private readonly deps: CurrentBranchDeps) {
        this.reads = deps.reads ?? new WorkspaceReads(() => {})
    }

    async read(folders: string[], probeFirst = true): Promise<(CurrentBranch | undefined)[]> {
        const branches: (CurrentBranch | undefined)[] = new Array(folders.length)
        let next = 0
        const readOn = async (): Promise<void> => {
            while (next < folders.length) {
                const at = next++
                const folder = folders[at]
                branches[at] = await this.reads.read(folder, 'branch', signal => this.readOne(folder, signal), probeFirst)
            }
        }
        await Promise.all(Array.from({ length: Math.min(FOLDERS_AT_ONCE, folders.length) }, readOn))
        return branches
    }

    private async readOne(folder: string, signal: AbortSignal): Promise<CurrentBranch> {
        const read = await this.deps.fromFiles(folder, signal).catch((): BranchFromFiles => ({ onlyGitKnows: null }))
        signal.throwIfAborted()
        if ('branch' in read) return read.branch
        const now = this.deps.now ?? Date.now
        const known = this.gitAnswers.get(folder)
        const holds = known?.failedAt === undefined ? read.onlyGitKnows !== null : now() - known.failedAt < ASK_AGAIN_AFTER_FAILURE_MS
        if (known?.state === read.onlyGitKnows && holds) return known.branch
        const answer: GitAnswer = { state: read.onlyGitKnows, branch: null }
        try {
            answer.branch = await this.deps.askGit(folder, signal)
        } catch (error) {
            signal.throwIfAborted()
            answer.failedAt = now()
            this.deps.onError(error)
        }
        signal.throwIfAborted()
        this.gitAnswers.set(folder, answer)
        return answer.branch
    }
}
