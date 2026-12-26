import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, statfsSync } from 'fs'
import path from 'path'
import { dictationLogDay } from './DictationLog'
import { maskSecretLines } from './maskSecrets'

/**
 * The app's own log (Settings › General › App Log, default on — decision 0039).
 *
 *   userData/app-log/YYYY-MM-DD.jsonl   one line per event, then YYYY-MM-DD.2.jsonl … when a day's file is full
 *
 * A line holds what happened, never what was said: an event's name, short session ids, numbers, yes/no, and single
 * plain words such as an error's code. Error messages, typed text, paths and commands have no way in — `event` drops
 * any other string, and a console line is reduced to its `[tag]`, the errors' names and codes, and where in the app's
 * code it was printed. No Electron import: the tests drive it with a temporary folder and their own clock.
 */

export type AppLogValue = number | boolean | string | undefined
export type AppLogFields = Record<string, AppLogValue>

export interface AppLogOptions {
    dir: string
    enabled: boolean
    now?: () => number
    freeBytes?: (dir: string) => number
    append?: (file: string, line: string) => void
}

const FOLDER_MODE = 0o700
const FILE_MODE = 0o600
const FILE_MAX_BYTES = 2 * 1024 * 1024
const FOLDER_MAX_BYTES = 20 * 1024 * 1024
const KEEP_DAYS = 14
const DAY_MS = 24 * 60 * 60 * 1000
const MIN_FREE_BYTES = 500 * 1024 * 1024
/** After a full disk or a failed write, and between two looks at the free space. */
const RETRY_MS = 60_000
/** The same line again is counted, not written, for a minute — then ten, then an hour while it keeps coming. */
const REPEAT_FIRST_MS = 60_000
const REPEAT_MAX_MS = 60 * 60_000
const REPEAT_GROWTH = 10
const REPEAT_KEYS_MAX = 500
const SESSION_ID_CHARS = 8

const LOG_FILE = /^\d{4}-\d{2}-\d{2}(?:\.(\d+))?\.jsonl$/
const WORD = /^[A-Za-z][A-Za-z0-9_.-]{0,31}$/
const SESSION_ID = /^[0-9a-f]{8}(?:-[0-9a-f-]*)?$/i
/** `RemoteHostStore.save@index.js:1234` — a place in the app's own code. */
const PLACE = /^(?:[\w$.<>]{1,60}@)?[\w.-]{1,40}\.[cm]?[jt]s:\d+$/
const TAG = /^\[([A-Za-z][A-Za-z0-9 _-]{0,31})\]/
const FRAME = /^\s+at (?:(?:async )?([\w$.<>]{1,60})(?: \[as [\w$.<>]+\])? \()?(?:file:\/\/)?\/.*?([\w.-]{1,40}\.[cm]?[jt]s):(\d+):\d+\)?$/

interface Repeat {
    event: string
    fields: AppLogFields
    until: number
    window: number
    count: number
}

/** A single plain word (an error's code, a reason); anything else is not for the log. */
function plainWord(value: unknown): string | undefined {
    return typeof value === 'string' && WORD.test(value) && maskSecretLines([value]).masked === 0 ? value : undefined
}

function frameOf(stack: string): string | undefined {
    for (const line of stack.split('\n')) {
        const match = FRAME.exec(line)
        if (match) return `${match[1] ? `${match[1]}@` : ''}${match[2]}:${match[3]}`
    }
    return undefined
}

/** An error without its message: its kind, its code, and where it was made. */
export function errorKind(error: unknown): { error?: string; code?: string | number; from?: string } {
    try {
        if (!(error instanceof Error)) return {}
        const { code } = error as { code?: unknown }
        const stack = String(error.stack ?? '')
        // a message can be written like a stack line: only what follows it is the stack
        const after = error.message ? stack.lastIndexOf(error.message) : 0
        return {
            error: plainWord(error.constructor?.name) ?? 'Error',
            code: typeof code === 'number' ? code : plainWord(code),
            from: after < 0 ? undefined : frameOf(stack.slice(after + error.message.length))
        }
    } catch {
        return { error: 'unreadable' }
    }
}

export class AppLog {
    private options: AppLogOptions | null = null
    private enabled = false
    private part = { day: '', number: 1, bytes: 0 }
    private pausedUntil = 0
    private spaceCheckedAt = 0
    private left = 0
    private readonly repeats = new Map<string, Repeat>()
    private timer: NodeJS.Timeout | null = null

    get on(): boolean {
        return this.enabled && this.options !== null
    }

    get folder(): string | null {
        return this.options?.dir ?? null
    }

    start(options: AppLogOptions): void {
        this.options = options
        this.enabled = options.enabled
        this.part = { day: '', number: 1, bytes: 0 }
        this.pausedUntil = this.spaceCheckedAt = this.left = 0
        this.repeats.clear()
        this.quietly(() => this.prune())
        if (this.timer) clearInterval(this.timer)
        this.timer = setInterval(() => this.quietly(() => this.tellRepeats()), REPEAT_FIRST_MS)
        this.timer.unref?.()
    }

    setEnabled(enabled: boolean): void {
        if (enabled === this.enabled) return
        if (enabled) {
            this.enabled = true
            this.event('log-on')
        } else {
            this.event('log-off')
            this.flush()
            this.enabled = false
        }
    }

    /** `session` is shortened; a string that is not one plain word is left out. Never throws. */
    event(event: string, fields: AppLogFields = {}, numericKeys?: readonly string[]): void {
        if (!this.on || !WORD.test(event)) return
        this.quietly(() => {
            const clean = this.clean(fields)
            const dimensions = Object.entries(clean).filter(([name, value]) => typeof value !== 'number' || numericKeys?.includes(name))
            const key = JSON.stringify([event, ...dimensions])
            const now = this.now()
            const repeat = this.repeats.get(key)
            if (repeat) {
                repeat.count++
                repeat.fields = clean
                if (now >= repeat.until) this.tellRepeats()
                return
            }
            if (this.repeats.size >= REPEAT_KEYS_MAX) this.tellRepeats(true)
            this.repeats.set(key, { event, fields: clean, until: now + REPEAT_FIRST_MS, window: REPEAT_FIRST_MS, count: 0 })
            this.write(event, clean)
        })
    }

    /** What a console.warn / console.error says without its words. `stack`: where the app printed it. */
    console(level: 'warn' | 'error', args: unknown[], stack = ''): void {
        this.quietly(() => {
            const tag = typeof args[0] === 'string' ? TAG.exec(args[0])?.[1] : undefined
            const failed = args.find((arg) => arg instanceof Error)
            this.event(level, { tag: tag?.replace(/ /g, '-'), line: frameOf(stack), ...errorKind(failed) })
        })
    }

    /** Before the process goes: what was counted and not told yet. */
    flush(): void {
        this.quietly(() => this.tellRepeats(true))
    }

    private clean(fields: AppLogFields): AppLogFields {
        const out: AppLogFields = {}
        for (const [name, value] of Object.entries(fields)) {
            if (!WORD.test(name)) continue
            if (typeof value === 'number') {
                if (Number.isFinite(value)) out[name] = Math.round(value)
            } else if (typeof value === 'boolean') out[name] = value
            else if (typeof value !== 'string') continue
            else if (name === 'session') {
                if (SESSION_ID.test(value)) out[name] = value.slice(0, SESSION_ID_CHARS)
            } else if (PLACE.test(value)) out[name] = value
            else if (plainWord(value)) out[name] = value
        }
        return out
    }

    private tellRepeats(all = false): void {
        const now = this.now()
        for (const [key, repeat] of this.repeats) {
            if (!all && now < repeat.until) continue
            if (repeat.count === 0 || all) this.repeats.delete(key)
            if (repeat.count === 0) continue
            this.write(repeat.event, { ...repeat.fields, again: repeat.count })
            repeat.count = 0
            repeat.window = Math.min(repeat.window * REPEAT_GROWTH, REPEAT_MAX_MS)
            repeat.until = now + repeat.window
        }
    }

    private write(event: string, fields: AppLogFields): void {
        const options = this.options
        if (!this.on || !options) return
        const now = this.now()
        if (now < this.pausedUntil) {
            this.left++
            return
        }
        try {
            if (now - this.spaceCheckedAt >= RETRY_MS || now < this.spaceCheckedAt) {
                mkdirSync(options.dir, { recursive: true, mode: FOLDER_MODE })
                chmodSync(options.dir, FOLDER_MODE)
                if ((options.freeBytes ?? freeBytes)(options.dir) < MIN_FREE_BYTES) throw new Error('disk nearly full')
                this.spaceCheckedAt = now
            }
            const line = `${JSON.stringify({ at: new Date(now).toISOString(), event, ...fields, ...(this.left ? { left: this.left } : {}) })}\n`
            const file = this.fileFor(now, Buffer.byteLength(line))
            if (options.append) options.append(file, line)
            else appendFileSync(file, line, { mode: FILE_MODE })
            this.part.bytes += Buffer.byteLength(line)
            this.left = 0
        } catch {
            this.left++
            this.pausedUntil = now + RETRY_MS
            this.spaceCheckedAt = 0
            this.part.day = ''
        }
    }

    /** Today's file with room for the line; a new file is a good moment to drop old ones. */
    private fileFor(now: number, bytes: number): string {
        const { dir } = this.options!
        const day = dictationLogDay(now)
        const named = (number: number): string => path.join(dir, `${day}${number > 1 ? `.${number}` : ''}.jsonl`)
        if (this.part.day !== day) {
            const numbers = readdirSync(dir).filter((name) => name.startsWith(day) && LOG_FILE.test(name)).map((name) => Number(LOG_FILE.exec(name)![1] ?? 1))
            const number = Math.max(1, ...numbers)
            this.part = { day, number, bytes: existsSync(named(number)) ? statSync(named(number)).size : 0 }
            if (this.part.bytes > 0) chmodSync(named(number), FILE_MODE)
            this.prune()
        }
        if (this.part.bytes > 0 && this.part.bytes + bytes > FILE_MAX_BYTES) {
            this.part = { day, number: this.part.number + 1, bytes: 0 }
            this.prune()
        }
        return named(this.part.number)
    }

    /** Files past KEEP_DAYS, then the oldest until the folder holds its size with room for one more. Also while off. */
    private prune(): void {
        const dir = this.options?.dir
        if (!dir || !existsSync(dir)) return
        const oldestDay = dictationLogDay(this.now() - KEEP_DAYS * DAY_MS)
        const files = readdirSync(dir)
            .filter((name) => LOG_FILE.test(name))
            .map((name) => ({ name, day: name.slice(0, 10), number: Number(LOG_FILE.exec(name)![1] ?? 1), size: statSync(path.join(dir, name)).size }))
            .sort((a, b) => a.day.localeCompare(b.day) || a.number - b.number)
        let total = files.reduce((sum, file) => sum + file.size, 0)
        for (const file of files) {
            if (file.day >= oldestDay && total <= FOLDER_MAX_BYTES - FILE_MAX_BYTES) break
            rmSync(path.join(dir, file.name), { force: true })
            total -= file.size
        }
    }

    private now(): number {
        return (this.options?.now ?? Date.now)()
    }

    /** The log is never a reason for the app to stop, and must not print: its own console line would come back here. */
    private quietly(work: () => void): void {
        try {
            work()
        } catch {
            this.left++
        }
    }
}

function freeBytes(dir: string): number {
    const { bavail, bsize } = statfsSync(dir)
    return bavail * bsize
}

/** The one log of this app. Off until `startAppLog` (appLogSetup.ts) starts it, so units write nothing. */
export const appLog = new AppLog()
