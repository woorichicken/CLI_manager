import { spawn, type ChildProcess } from 'child_process'
import { PLUGIN_LOG_LINE_MAX, PLUGIN_LOG_LINES } from '../../shared/plugins'

/**
 * One plugin's server process (decision 0016): a child of the app, never code loaded into main — the terminals live in
 * main, and a plugin's busy loop there would freeze typing.
 *
 * It speaks one JSON object per line on stdin/stdout: `{ id, method, params }` in, `{ id, result }` or
 * `{ id, error: { message } }` out. Anything else it prints (stderr, stray stdout) is kept as its log for Settings.
 *
 * No Electron here: the unit test runs it with a fake spawner and a fake clock.
 */

const MAX_LINE = 1024 * 1024
const STOP_GRACE_MS = 2_000

export type Spawner = (entry: string, options: { cwd: string; env: NodeJS.ProcessEnv }) => ChildProcess

/** The app's own executable as Node: a Finder launch has no `node` on PATH (CLAUDE.md 「PATH Issue」). */
export const spawnWithAppNode: Spawner = (entry, { cwd, env }) =>
    spawn(process.execPath, [entry], { cwd, env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['pipe', 'pipe', 'pipe'] })

/**
 * The restart budget: three restarts inside a minute; the next exit turns the plugin off (11-29 decision). Exits
 * older than the window are forgotten, so a plugin that crashes once an hour keeps running.
 */
export class RestartBudget {
    private exits: number[] = []

    constructor(
        private readonly limit: number,
        private readonly windowMs: number,
        private readonly now: () => number = Date.now
    ) {}

    /** Records an exit; true when it may start again. */
    allowRestart(): boolean {
        const at = this.now()
        this.exits = this.exits.filter((time) => at - time < this.windowMs)
        this.exits.push(at)
        return this.exits.length <= this.limit
    }

    reset(): void {
        this.exits = []
    }
}

/** A plugin may answer any JSON as its error, an object that has no text included. */
function errorText(error: unknown): string {
    const message = error && typeof error === 'object' ? (error as { message?: unknown }).message : error
    if (typeof message === 'string') return message
    try {
        return String(error)
    } catch {
        return 'the plugin answered with an error that has no text'
    }
}

interface Pending {
    resolve: (value: unknown) => void
    reject: (error: Error) => void
    timer: ReturnType<typeof setTimeout>
}

export class PluginServer {
    private child: ChildProcess | null = null
    private nextId = 1
    private readonly pending = new Map<number, Pending>()
    private readonly logLines: string[] = []
    private stdoutRest = ''
    private stderrRest = ''
    private stopping = false

    constructor(
        private readonly entry: string,
        private readonly cwd: string,
        private readonly env: NodeJS.ProcessEnv,
        /** an exit the app did not ask for: code or signal, for the log */
        private readonly onExit: (why: string) => void,
        private readonly spawner: Spawner = spawnWithAppNode,
        private readonly onLog?: (line: string) => void
    ) {}

    get running(): boolean {
        return this.child !== null
    }

    get log(): string[] {
        return [...this.logLines]
    }

    start(): void {
        if (this.child) return
        this.stopping = false
        let child: ChildProcess
        try {
            child = this.spawner(this.entry, { cwd: this.cwd, env: this.env })
        } catch (error) {
            this.addLog(`[app] could not start: ${(error as Error).message}`)
            queueMicrotask(() => this.onExit('could not start'))
            return
        }
        this.child = child
        child.stdout?.setEncoding('utf8')
        child.stderr?.setEncoding('utf8')
        child.stdout?.on('data', (chunk: string) => {
            this.stdoutRest = this.lines(this.stdoutRest + chunk, (line) => this.onStdoutLine(line))
        })
        child.stderr?.on('data', (chunk: string) => {
            this.stderrRest = this.lines(this.stderrRest + chunk, (line) => this.addLog(line))
        })
        // a write to a dead pipe is an exit we hear about below, not a throw out of main
        child.stdin?.on('error', () => undefined)
        child.on('error', (error) => {
            this.addLog(`[app] ${error.message}`)
            // Node tells of a process that never came up (its folder is gone, no process is left to be had) by this event alone
            if (child.pid === undefined) this.ended(child, 'could not start')
        })
        child.on('exit', (code, signal) => this.ended(child, signal ? `stopped by ${signal}` : `exited with code ${code ?? '?'}`))
    }

    private ended(child: ChildProcess, why: string): void {
        if (this.child !== child) return
        this.child = null
        if (this.stdoutRest) this.addLog(this.stdoutRest)
        if (this.stderrRest) this.addLog(this.stderrRest)
        this.stdoutRest = ''
        this.stderrRest = ''
        this.failAll(new Error(`the plugin's server ${why}`))
        if (!this.stopping) {
            this.addLog(`[app] ${why}`)
            this.onExit(why)
        }
    }

    /**
     * Stops it on purpose: no restart, waiting calls fail. `now` (the app quitting) kills at once — a timer for a later
     * SIGKILL would not outlive the app, and a server that ignores SIGTERM would be left running.
     */
    stop(now = false): void {
        const child = this.child
        if (!child) return
        this.stopping = true
        this.child = null
        this.failAll(new Error("the plugin's server was stopped"))
        child.stdin?.end()
        if (now) {
            child.kill('SIGKILL')
            return
        }
        child.kill('SIGTERM')
        const timer = setTimeout(() => {
            if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
        }, STOP_GRACE_MS)
        timer.unref?.()
    }

    call(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
        const child = this.child
        if (!child?.stdin) return Promise.reject(new Error("the plugin's server is not running"))
        const id = this.nextId++
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(id)
                reject(new Error(`"${method}" did not answer in ${Math.round(timeoutMs / 100) / 10}s`))
            }, timeoutMs)
            this.pending.set(id, { resolve, reject, timer })
            child.stdin!.write(`${JSON.stringify({ id, method, params: params ?? null })}\n`)
        })
    }

    private lines(buffer: string, each: (line: string) => void): string {
        const parts = buffer.split('\n')
        const rest = parts.pop() ?? ''
        for (const line of parts) if (line.trim()) each(line.replace(/\r$/, ''))
        // a line with no end that keeps growing is not a reply: keep the log, drop the rest
        if (rest.length > MAX_LINE) {
            this.addLog(rest.slice(0, PLUGIN_LOG_LINE_MAX))
            return ''
        }
        return rest
    }

    private onStdoutLine(line: string): void {
        let message: unknown
        try {
            message = line.length <= MAX_LINE ? JSON.parse(line) : null
        } catch {
            message = null
        }
        const reply = message && typeof message === 'object' ? (message as { id?: unknown; result?: unknown; error?: unknown }) : null
        const pending = reply && typeof reply.id === 'number' ? this.pending.get(reply.id) : undefined
        if (!reply || !pending) {
            this.addLog(line)
            return
        }
        this.pending.delete(reply.id as number)
        clearTimeout(pending.timer)
        if (reply.error !== undefined && reply.error !== null) {
            pending.reject(new Error(errorText(reply.error).slice(0, PLUGIN_LOG_LINE_MAX)))
        } else {
            pending.resolve(reply.result ?? null)
        }
    }

    private failAll(error: Error): void {
        for (const [id, pending] of this.pending) {
            clearTimeout(pending.timer)
            pending.reject(error)
            this.pending.delete(id)
        }
    }

    private addLog(line: string): void {
        const clipped = line.slice(0, PLUGIN_LOG_LINE_MAX)
        if (this.onLog) {
            this.onLog(clipped)
            return
        }
        this.logLines.push(clipped)
        if (this.logLines.length > PLUGIN_LOG_LINES) this.logLines.splice(0, this.logLines.length - PLUGIN_LOG_LINES)
    }
}
