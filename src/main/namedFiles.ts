import { spawn, type ChildProcess } from 'child_process'
import { isAbsolute, resolve } from 'path'

export const FILE_OPEN_WAIT_MS = 10_000
/** A timer this late means the app was busy: an answer may be here and not taken yet. */
const TIMER_LATE_MS = 100
const IDLE_END_MS = 30_000
const HELPER_THREADS = 16
const MOST_HELPERS = 4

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

/** The file has not opened in the time it was given, or nothing could be started to open it. */
export class FileNotOpenedError extends Error {
    readonly code = 'file_not_opened'

    constructor(readonly why: string) {
        super(`The file ${why}.`)
    }
}

const secondsOf = (ms: number): string => (ms === 1000 ? '1 second' : `${ms / 1000} seconds`)
const lateBy = (ms: number): string =>
    `was not opened within ${secondsOf(ms)}. macOS may be waiting for an answer about this or another file: look for a permission window on the Mac that has the file, then try again`

interface Waiting {
    settle: (answer: { value: unknown } | { error: Error }) => void
}

interface Helper {
    child: ChildProcess
    waiting: Map<number, Waiting>
    /** Something in it did not come back in time: it takes no more and ends with the last it holds. */
    retired: boolean
    idle?: ReturnType<typeof setTimeout>
}

interface NamedFilesOptions {
    waitMs?: number
    start?: () => ChildProcess
}

/**
 * The app's own executable as Node: a Finder launch has no `node` on PATH. Nothing of the app's environment goes with
 * it: Node would run what NODE_OPTIONS names.
 */
export function startHelper(nodeOptions: string[] = []): ChildProcess {
    return spawn(process.execPath, [...nodeOptions, '-e', HELPER_SCRIPT], {
        cwd: '/',
        env: { ELECTRON_RUN_AS_NODE: '1', UV_THREADPOOL_SIZE: String(HELPER_THREADS) },
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        serialization: 'advanced'
    })
}

/**
 * Files and folders named from outside: by the API, MCP, a window or another Mac.
 *
 * macOS can hold open() for minutes while a permission window waits. On the main thread that stops the app, and four of
 * them in Node's file threads stop every other file it reads. So they are opened in a process of their own, which is
 * ended when one is late: nothing opens afterwards, and nothing piles up.
 */
export class NamedFiles {
    private current: Helper | null = null
    private readonly alive = new Set<Helper>()
    private asked = 0

    constructor(private readonly options: NamedFilesOptions = {}) {}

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

    get helpers(): number {
        return this.alive.size
    }

    private async ask<T>(name: string, asked: { path: string }): Promise<T> {
        const input = { ...asked, path: isAbsolute(asked.path) ? asked.path : resolve(asked.path) }
        const waitMs = this.options.waitMs ?? FILE_OPEN_WAIT_MS
        const helper = this.helper()
        if (!helper) throw new FileNotOpenedError('could not be opened: other files are still waiting to open. Look for a permission window on the Mac that has the file, then try again')
        const id = ++this.asked
        clearTimeout(helper.idle)
        return new Promise<T>((done, reject) => {
            const end = performance.now() + waitMs * 1.5
            let isLastLook = false
            let look: ReturnType<typeof setTimeout>
            const refuseIn = (ms: number): void => {
                const due = performance.now() + ms
                look = setTimeout(() => {
                    const now = performance.now()
                    if (now > due + TIMER_LATE_MS && !isLastLook) {
                        isLastLook = now > end
                        return refuseIn(waitMs / 4)
                    }
                    this.retire(helper)
                    settle({ error: new FileNotOpenedError(lateBy(waitMs)) })
                }, ms)
            }
            const settle: Waiting['settle'] = (answer) => {
                clearTimeout(look)
                helper.waiting.delete(id)
                if (helper.waiting.size === 0) this.rest(helper)
                if ('error' in answer) reject(answer.error)
                else done(answer.value as T)
            }
            helper.waiting.set(id, { settle })
            refuseIn(waitMs)
            helper.child.send({ id, name, input }, (error) => {
                if (error) this.lost(helper)
            })
        })
    }

    private helper(): Helper | null {
        const { current } = this
        const full = !current || current.waiting.size >= HELPER_THREADS
        if (full && this.alive.size < MOST_HELPERS) this.current = this.started()
        return this.current
    }

    private started(): Helper {
        const helper: Helper = { child: (this.options.start?.() ?? startHelper()), waiting: new Map(), retired: false }
        this.alive.add(helper)
        helper.child.on('message', (message) => this.answered(helper, message as { id: number; value?: unknown; failure?: { code?: string; message: string } }))
        helper.child.on('error', () => this.lost(helper))
        helper.child.on('exit', () => this.lost(helper))
        helper.child.unref()
        helper.child.channel?.unref()
        return helper
    }

    private answered(helper: Helper, { id, value, failure }: { id: number; value?: unknown; failure?: { code?: string; message: string } }): void {
        helper.waiting.get(id)?.settle(failure ? { error: Object.assign(new Error(failure.message), { code: failure.code }) } : { value })
    }

    private retire(helper: Helper): void {
        helper.retired = true
        if (this.current === helper) this.current = null
    }

    /** It holds nothing: ended now if something in it was late, else after a while. */
    private rest(helper: Helper): void {
        clearTimeout(helper.idle)
        if (helper.retired || this.current !== helper) return this.end(helper)
        helper.idle = setTimeout(() => this.end(helper), IDLE_END_MS)
        helper.idle.unref()
    }

    private end(helper: Helper): void {
        this.retire(helper)
        helper.child.kill('SIGKILL')
    }

    private lost(helper: Helper): void {
        this.retire(helper)
        if (helper.child.exitCode !== null || helper.child.signalCode !== null || helper.child.pid === undefined) this.alive.delete(helper)
        for (const { settle } of [...helper.waiting.values()]) settle({ error: new FileNotOpenedError('could not be opened. Try again') })
    }
}

export const namedFiles = new NamedFiles()
