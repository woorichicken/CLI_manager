export const RESTORE_BATCH_SIZE = 4
export const RESTORE_READY_TIMEOUT_MS = 20_000
export const RESTORE_TYPED_GRACE_MS = 10_000
export const RESTORE_POLL_MS = 500

export interface RestoreQueueOptions {
    ready: (id: string, since: number) => Promise<boolean>
    now?: () => number
    batchSize?: number
    readyTimeoutMs?: number
    typedGraceMs?: number
    pollMs?: number
    startTimer?: (tick: () => void, ms: number) => () => void
}

interface Starting {
    since: number
    typed: boolean
}

interface Waiter {
    id: string
    go: (start: boolean) => void
}

export class RestoreQueue {
    private readonly waiting: Waiter[] = []
    private readonly starting = new Map<string, Starting>()
    private readonly onScreen = new Set<string>()
    private readonly now: () => number
    private readonly batchSize: number
    private readonly readyTimeoutMs: number
    private readonly typedGraceMs: number
    private readonly pollMs: number
    private readonly startTimer: (tick: () => void, ms: number) => () => void
    private stopTimer: (() => void) | null = null
    private ticking = false

    constructor(private readonly options: RestoreQueueOptions) {
        this.now = options.now ?? Date.now
        this.batchSize = Math.max(1, options.batchSize ?? RESTORE_BATCH_SIZE)
        this.readyTimeoutMs = options.readyTimeoutMs ?? RESTORE_READY_TIMEOUT_MS
        this.typedGraceMs = options.typedGraceMs ?? RESTORE_TYPED_GRACE_MS
        this.pollMs = options.pollMs ?? RESTORE_POLL_MS
        this.startTimer = options.startTimer ?? ((tick, ms) => {
            const timer = setInterval(tick, ms)
            return () => clearInterval(timer)
        })
    }

    wait(id: string): Promise<boolean> {
        if (this.starting.has(id)) return Promise.resolve(true)
        const queued = this.waiting.find((waiter) => waiter.id === id)
        if (queued) return new Promise((resolve) => {
            const earlier = queued.go
            queued.go = (start) => { earlier(start); resolve(start) }
        })
        if (this.onScreen.has(id) || this.starting.size < this.batchSize) {
            this.begin(id)
            return Promise.resolve(true)
        }
        return new Promise((resolve) => this.waiting.push({ id, go: resolve }))
    }

    isWaiting(id: string): boolean {
        return this.waiting.some((waiter) => waiter.id === id)
    }

    isStartingUntyped(id: string): boolean {
        return this.starting.get(id)?.typed === false
    }

    waitingIds(): string[] {
        return this.waiting.map((waiter) => waiter.id)
    }

    startingIds(): string[] {
        return [...this.starting.keys()]
    }

    pullForward(id: string): boolean {
        const index = this.waiting.findIndex((waiter) => waiter.id === id)
        if (index < 0) return false
        const [waiter] = this.waiting.splice(index, 1)
        this.begin(waiter.id)
        waiter.go(true)
        return true
    }

    setOnScreen(ids: readonly string[]): void {
        this.onScreen.clear()
        for (const id of ids) this.onScreen.add(id)
        for (const id of ids) this.pullForward(id)
    }

    typed(id: string): void {
        const entry = this.starting.get(id)
        if (entry) entry.typed = true
    }

    release(id: string): void {
        const index = this.waiting.findIndex((waiter) => waiter.id === id)
        if (index >= 0) {
            const [waiter] = this.waiting.splice(index, 1)
            waiter.go(false)
        }
        if (this.starting.delete(id)) this.next()
    }

    async tick(): Promise<void> {
        if (this.ticking) return
        this.ticking = true
        try {
            for (const [id, entry] of [...this.starting]) {
                const age = this.now() - entry.since
                if (age >= this.readyTimeoutMs || (!entry.typed && age >= this.typedGraceMs)) {
                    this.release(id)
                    continue
                }
                if (!entry.typed) continue
                let ready = false
                try {
                    ready = await this.options.ready(id, entry.since)
                } catch {
                    ready = false
                }
                if (ready && this.starting.get(id) === entry) this.release(id)
            }
        } finally {
            this.ticking = false
        }
    }

    dispose(): void {
        this.stopTimer?.()
        this.stopTimer = null
        for (const waiter of this.waiting.splice(0)) waiter.go(false)
        this.starting.clear()
    }

    private begin(id: string): void {
        this.starting.set(id, { since: this.now(), typed: false })
        if (!this.stopTimer) this.stopTimer = this.startTimer(() => { void this.tick() }, this.pollMs)
    }

    private next(): void {
        while (this.starting.size < this.batchSize && this.waiting.length > 0) {
            const waiter = this.waiting.shift()!
            this.begin(waiter.id)
            waiter.go(true)
        }
        if (this.starting.size === 0 && this.stopTimer) {
            this.stopTimer()
            this.stopTimer = null
        }
    }
}
