import { spawn, type ChildProcess } from 'child_process'
import { existsSync } from 'fs'
import { createInterface } from 'readline'
import { HelperLines, type HelperTick } from './helperLines'

export const TICK_MS = 15_000
/** Other users' programs (ps, about 20 ms) once a minute; their footprints (top, 0.3–2 s) every ten. */
export const OTHERS_EVERY = 4
const FOOTPRINTS_EVERY = 40
const RESTART_MS = 10_000
const RESTARTS_MAX = 3
const RESTARTS_WINDOW_MS = 10 * 60_000

export interface ResourceHelperOptions {
    path: string
    tickMs?: number
    footprintsEvery?: number
    onTick: (tick: HelperTick) => void
    /** It ended by itself; `gaveUp`: too often, and it is not started again. */
    onEnd: (gaveUp: boolean) => void
}

/** Runs native/resources/main.swift and starts it again when it dies — not without end. */
export class ResourceHelper {
    private child: ChildProcess | null = null
    private restart: ReturnType<typeof setTimeout> | null = null
    private ended: number[] = []

    constructor(private readonly options: ResourceHelperOptions) {}

    static available(path: string | null): path is string {
        return process.platform === 'darwin' && path !== null && existsSync(path)
    }

    get pid(): number | undefined {
        return this.child?.pid
    }

    start(): void {
        if (this.child) return
        const { path, tickMs = TICK_MS, footprintsEvery = FOOTPRINTS_EVERY } = this.options
        const child = spawn(path, ['watch', '--tick-ms', String(tickMs), '--others-every', String(OTHERS_EVERY), '--footprint-every', String(footprintsEvery)], { stdio: ['pipe', 'pipe', 'ignore'] })
        this.child = child
        const lines = new HelperLines()
        createInterface({ input: child.stdout! }).on('line', (line) => {
            const tick = this.child === child ? lines.take(line) : null
            if (tick) this.options.onTick(tick)
        })
        child.stdin!.on('error', () => undefined)
        const gone = (): void => {
            if (this.child !== child) return
            this.child = null
            const now = Date.now()
            this.ended = [...this.ended.filter((at) => now - at < RESTARTS_WINDOW_MS), now]
            const gaveUp = this.ended.length > RESTARTS_MAX
            this.options.onEnd(gaveUp)
            if (!gaveUp) this.restart = setTimeout(() => this.start(), RESTART_MS)
        }
        child.on('error', gone)
        child.on('exit', gone)
    }

    stop(): void {
        if (this.restart) clearTimeout(this.restart)
        this.restart = null
        const child = this.child
        this.child = null
        // it ends when its stdin closes; the signal is for one that is waiting for top
        child?.stdin?.end()
        child?.kill('SIGTERM')
    }
}
