import type { ChildProcess } from 'child_process'
import { isAbsolute, resolve } from 'path'
import { FileHelpers, startNode } from './fileHelpers'
import type { FolderWork } from './folderHelper'
import type { BranchFromFiles } from './repositoryFiles'

/** The longest a folder is waited for; WorkspaceReads gives up on its own at the same length. */
const WAIT_MS = 60_000
const LATE_MS = 4_000
/** Half of a helper's file threads: a folder has two files open at once at most before the first of them has answered. */
const FOLDERS_IN_ONE_HELPER = 8

interface FolderReadsOptions {
    /** out/main/folderHelper.js */
    entry: string
    nodeOptions?: string[]
    waitMs?: number
    lateMs?: number
}

/**
 * The person's folders, read in processes of their own, apart from those of `namedFiles`: folders that do not open
 * leave the files named from outside their helpers.
 */
export class FolderReads {
    private readonly pool: FileHelpers

    constructor({ entry, nodeOptions = [], waitMs = WAIT_MS, lateMs = LATE_MS }: FolderReadsOptions) {
        const start = (): ChildProcess => startNode([...nodeOptions, entry])
        this.pool = new FileHelpers({ start, waitMs, lateMs, most: FOLDERS_IN_ONE_HELPER })
    }

    branch(folder: string, signal?: AbortSignal): Promise<BranchFromFiles> {
        return this.ask('branch', { folder: here(folder) }, signal)
    }

    get helpers(): number {
        return this.pool.helpers
    }

    private ask<K extends keyof FolderWork>(name: K, input: Parameters<FolderWork[K]>[0], signal?: AbortSignal): Promise<Awaited<ReturnType<FolderWork[K]>>> {
        return this.pool.ask(name, input, signal)
    }
}

const here = (folder: string): string => (isAbsolute(folder) || !folder ? folder : resolve(folder))
