import { type ChildProcess } from 'child_process'
import { isAbsolute, resolve } from 'path'
import { FileHelpers, startNode } from './fileHelpers'

export { FileNotOpenedError } from './fileHelpers'

export const FILE_OPEN_WAIT_MS = 10_000

/**
 * Runs in the helper, as Node's `-e`. What is no file, or too large, is told without opening it (a folder may not be
 * readable); kind and size are then told again from the opened file, so one swapped in after that look is not read.
 */
const HELPER_SCRIPT = `
const { constants, promises: fs, realpath } = require('fs')
const { promisify } = require('util')
const refusal = (stat, { most, headOnly }) =>
    !stat.isFile() ? { kind: 'other' } : stat.size > most && !headOnly ? { kind: 'too_large', size: stat.size } : null
const work = {
    kind: ({ path }) => fs.stat(path).then((stat) => (stat.isFile() ? 'file' : 'other'), () => 'missing'),
    realpath: ({ path }) => promisify(realpath)(path),
    list: async ({ path }) => (await fs.readdir(path, { withFileTypes: true })).map((entry) => ({ name: entry.name, folder: entry.isDirectory() })),
    read: async (asked) => {
        const { path, most, links } = asked
        const refused = refusal(await (links ? fs.stat(path) : fs.lstat(path)), asked)
        if (refused) return refused
        const file = await fs.open(path, constants.O_RDONLY | constants.O_NONBLOCK | (links ? 0 : constants.O_NOFOLLOW))
        try {
            const stat = await file.stat()
            const swapped = refusal(stat, asked)
            if (swapped) return swapped
            const bytes = Buffer.alloc(Math.min(stat.size, most))
            let at = 0
            while (at < bytes.length) {
                const { bytesRead } = await file.read(bytes, at, bytes.length - at, at)
                if (bytesRead === 0) break
                at += bytesRead
            }
            return { kind: 'file', size: stat.size, bytes: bytes.subarray(0, at) }
        } finally {
            await file.close()
        }
    }
}
process.on('disconnect', () => process.kill(process.pid, 'SIGKILL'))
process.on('message', ({ id, name, input }) => {
    work[name](input).then(
        (value) => process.send({ id, value }),
        (error) => process.send({ id, failure: { code: error.code, message: error.message } })
    )
})
`

export type NamedFile = { kind: 'file'; size: number; bytes: Buffer } | { kind: 'too_large'; size: number } | { kind: 'other' }

interface ReadOptions {
    path: string
    most: number
    /** Follow a link at the end of the path. */
    links: boolean
    /** The first `most` bytes of a file of any size. */
    headOnly?: boolean
}

interface NamedFilesOptions {
    waitMs?: number
    start?: () => ChildProcess
}

export const startHelper = (nodeOptions: string[] = []): ChildProcess => startNode([...nodeOptions, '-e', HELPER_SCRIPT])

/** Files and folders named from outside: by the API, MCP, a window or another Mac. */
export class NamedFiles {
    private readonly pool: FileHelpers

    constructor({ waitMs = FILE_OPEN_WAIT_MS, start = startHelper }: NamedFilesOptions = {}) {
        this.pool = new FileHelpers({ waitMs, start: () => start() })
    }

    /** What is there, links followed; it is not opened. */
    kind(path: string): Promise<'file' | 'other' | 'missing'> {
        return this.ask('kind', { path })
    }

    realpath(path: string): Promise<string> {
        return this.ask('realpath', { path })
    }

    list(path: string): Promise<Array<{ name: string; folder: boolean }>> {
        return this.ask('list', { path })
    }

    read(options: ReadOptions): Promise<NamedFile> {
        return this.ask('read', options)
    }

    end(): void {
        this.pool.endAll()
    }

    get helpers(): number {
        return this.pool.helpers
    }

    private ask<T>(name: string, asked: { path: string }): Promise<T> {
        return this.pool.ask(name, { ...asked, path: isAbsolute(asked.path) ? asked.path : resolve(asked.path) })
    }
}

export const namedFiles = new NamedFiles()
