import { spawn, type ChildProcess } from 'child_process'

/** A timer this late means the app was busy: an answer may be here and not taken yet. */
const TIMER_LATE_MS = 100
const IDLE_END_MS = 30_000
const HELPER_THREADS = 16
const MOST_HELPERS = 4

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

export interface FileHelpersOptions {
    start: () => ChildProcess
    /** What has not come back by then is refused, and its helper ends. */
    waitMs: number
    /** What has not come back by then gets no company: its helper takes nothing new. `waitMs` when left out. */
    lateMs?: number
    /** One helper works on this many at once; more start another. */
    most?: number
}

/**
 * The app's own executable as Node: a Finder launch has no `node` on PATH. Nothing of the app's environment goes with
 * it: Node would run what NODE_OPTIONS names.
 */
export function startNode(args: string[]): ChildProcess {
    return spawn(process.execPath, args, {
        cwd: '/',
        env: { ELECTRON_RUN_AS_NODE: '1', UV_THREADPOOL_SIZE: String(HELPER_THREADS) },
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        serialization: 'advanced'
    })
}

/**
 * Processes that open files for the app.
 *
 * macOS can hold open() for minutes while a permission window waits. On the main thread that stops the app, and four of
 * them in Node's file threads stop every other file it reads. So they are opened in a process of their own, which is
 * ended when one is late: nothing opens afterwards, and nothing piles up.
 */
export class FileHelpers {
    private readonly alive = new Set<Helper>()
    private asked = 0
    private ended = false

    constructor(private readonly options: FileHelpersOptions) {}

    get helpers(): number {
        return this.alive.size
    }

    /** The app quits: nothing of it stays, also what stands in open(). */
    endAll(): void {
        this.ended = true
        for (const helper of this.alive) this.end(helper)
    }

    /** `signal` gives up on it before `waitMs`: refused then, and its helper ends the same way. */
    async ask<T>(name: string, input: unknown, signal?: AbortSignal): Promise<T> {
        signal?.throwIfAborted()
        const { waitMs, lateMs } = this.options
        const helper = this.ended ? null : this.helper()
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
            const late = lateMs === undefined ? undefined : setTimeout(() => this.retire(helper), lateMs)
            const giveUp = (): void => {
                this.retire(helper)
                settle({ error: signal!.reason })
            }
            signal?.addEventListener('abort', giveUp, { once: true })
            const settle: Waiting['settle'] = (answer) => {
                clearTimeout(look)
                clearTimeout(late)
                signal?.removeEventListener('abort', giveUp)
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
        const open = [...this.alive].filter(({ retired }) => !retired)
        if (!open.some((helper) => this.hasRoom(helper)) && this.alive.size < MOST_HELPERS) return this.started()
        // of those equally full the newest: what stands in open() is more likely in an old one
        return open.reduce<Helper | null>((least, helper) => (least && least.waiting.size < helper.waiting.size ? least : helper), null)
    }

    private hasRoom(helper: Helper): boolean {
        return !helper.retired && helper.waiting.size < (this.options.most ?? HELPER_THREADS)
    }

    private started(): Helper {
        const helper: Helper = { child: this.options.start(), waiting: new Map(), retired: false }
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
    }

    /** It holds nothing: ended now if something in it was late or another has room, else after a while. */
    private rest(helper: Helper): void {
        clearTimeout(helper.idle)
        if (helper.retired || [...this.alive].some((other) => other !== helper && this.hasRoom(other))) return this.end(helper)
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
