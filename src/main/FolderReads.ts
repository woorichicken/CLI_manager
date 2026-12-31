import type { ChildProcess } from 'child_process'
import { isAbsolute, resolve } from 'path'
import type { ChatCommand } from '../shared/conversation'
import { builtinCommands, type CommandPlaces } from './chatCommands'
import { FileHelpers, startNode } from './fileHelpers'
import type { FoundFile } from './fileNames'
import type { FolderWork } from './folderHelper'
import type { NewFileLines } from './newFileLines'
import type { BranchFromFiles } from './repositoryFiles'

/** The longest a folder is waited for; WorkspaceReads gives up on its own at the same length. */
const WAIT_MS = 60_000
const LATE_MS = 4_000
/** Half of a helper's file threads: a folder has two files open at once at most before the first of them has answered. */
const FOLDERS_IN_ONE_HELPER = 8
/** The `/` menu waits no longer for a folder before it shows what it has. */
const COMMANDS_WAIT_MS = 10_000
const COMMANDS_LEFT_OUT = 'Some skills could not be read. macOS may be waiting for an answer in a permission window.'

interface FolderReadsOptions {
    /** out/main/folderHelper.js */
    entry: string
    nodeOptions?: string[]
    waitMs?: number
    lateMs?: number
    commandsWaitMs?: number
}

/**
 * The person's folders, read in processes of their own, apart from those of `namedFiles`: folders that do not open
 * leave the files named from outside their helpers.
 */
export class FolderReads {
    private readonly pool: FileHelpers
    /** For work that stops its helper: one in each, and behind one another only when there are no more helpers to start. */
    private readonly alone: FileHelpers
    private readonly commandsWaitMs: number

    constructor({ entry, nodeOptions = [], waitMs = WAIT_MS, lateMs = LATE_MS, commandsWaitMs = COMMANDS_WAIT_MS }: FolderReadsOptions) {
        const start = (): ChildProcess => startNode([...nodeOptions, entry])
        this.pool = new FileHelpers({ start, waitMs, lateMs, most: FOLDERS_IN_ONE_HELPER })
        this.alone = new FileHelpers({ start, waitMs, lateMs, most: 1 })
        this.commandsWaitMs = commandsWaitMs
    }

    branch(folder: string, signal?: AbortSignal): Promise<BranchFromFiles> {
        return this.ask(this.pool, 'branch', { folder: here(folder) }, signal)
    }

    newFileLines(folder: string, files: string[]): Promise<NewFileLines[]> {
        return this.ask(this.pool, 'newFileLines', { folder: here(folder), files })
    }

    filesNamed(folder: string, query: string, signal?: AbortSignal): Promise<FoundFile[]> {
        return this.ask(this.alone, 'filesNamed', { folder: here(folder), query }, signal)
    }

    /** What the agent offers, as far as its folders open: without the project's, then without any. */
    async commands(asked: CommandPlaces): Promise<ChatCommand[]> {
        const read = (cwd: string | undefined): Promise<ChatCommand[]> =>
            this.ask(this.alone, 'commands', { ...asked, cwd: cwd && here(cwd) }, AbortSignal.timeout(this.commandsWaitMs))
        try {
            return await read(asked.cwd)
        } catch {
            const rest = asked.cwd === undefined ? null : await read(undefined).catch(() => null)
            return [{ name: '', description: COMMANDS_LEFT_OUT, source: 'notice' }, ...(rest ?? builtinCommands(asked.agent))]
        }
    }

    end(): void {
        this.pool.endAll()
        this.alone.endAll()
    }

    get helpers(): number {
        return this.pool.helpers + this.alone.helpers
    }

    private ask<K extends keyof FolderWork>(pool: FileHelpers, name: K, input: Parameters<FolderWork[K]>[0], signal?: AbortSignal): Promise<Awaited<ReturnType<FolderWork[K]>>> {
        return pool.ask(name, input, signal)
    }
}

const here = (folder: string): string => (isAbsolute(folder) || !folder ? folder : resolve(folder))
