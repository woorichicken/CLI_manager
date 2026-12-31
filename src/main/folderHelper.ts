import { listChatCommands, type CommandPlaces } from './chatCommands'
import { filesNamed } from './fileNames'
import { newFileLines } from './newFileLines'
import { branchFromFiles } from './repositoryFiles'

/** What the app has done in a process of its own (`FolderReads`): each reads folders of the person's. */
const work = {
    branch: ({ folder }: { folder: string }) => branchFromFiles(folder),
    newFileLines,
    // these two stop the helper they run in until they are done
    commands: async (asked: CommandPlaces) => listChatCommands(asked),
    filesNamed: async (asked: { folder: string; query: string }) => filesNamed(asked)
}

export type FolderWork = typeof work

process.on('disconnect', () => process.kill(process.pid, 'SIGKILL'))
process.on('message', ({ id, name, input }: { id: number; name: keyof FolderWork; input: never }) => {
    work[name](input).then(
        (value) => process.send?.({ id, value }),
        (error: NodeJS.ErrnoException) => process.send?.({ id, failure: { code: error.code, message: error.message } })
    )
})
