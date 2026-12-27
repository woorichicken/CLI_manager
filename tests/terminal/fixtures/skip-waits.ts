import { test } from '@playwright/test'

/**
 * A clock that does not wait: for unit specs whose time goes to the services' own sleeps. Timers, Date and
 * performance.now() of this process run as usual while there is work, and go on to the next timer once nothing runs — so
 * every wait keeps its length and its order on the clock, and none of it is waited for. A `fetch` holds the clock until
 * its answer is read. Only for specs with no other process and no other socket: what those take is not on this clock. A
 * test's own time limit stays on the real one.
 */
interface Timer { at: number; seq: number; run: () => void; every?: number; ref: boolean }

const real = {
    setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout,
    setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval,
    Date: globalThis.Date, dateNow: Date.now, performanceNow: performance.now, fetch: globalThis.fetch
}
/** Turns of the event loop with nothing but the clock waiting before it moves on. */
const IDLE_TURNS = 3
/** A file read, a program, a lookup: the clock does not pass them. */
const AT_WORK = /^(FSReq|Process|GetAddrInfo|TCPConnect|PipeConnect|Zlib|RandomBytes|Work)/

export function skipWaits(): void {
    let stop = (): void => undefined
    test.beforeEach(() => { stop = install() })
    test.afterEach(() => stop())
}

function install(): () => void {
    const timers = new Map<object, Timer>()
    let skipped = 0
    let seq = 0
    let fetching = 0
    let stopped = false

    const now = (): number => real.performanceNow.call(performance) + skipped
    const dateNow = (): number => Math.floor(real.dateNow() + skipped)
    const add = (callback: (...args: unknown[]) => void, ms: unknown, args: unknown[], repeats: boolean): NodeJS.Timeout => {
        const wait = Math.max(1, Number(ms) || 1)
        const timer: Timer = { at: now() + wait, seq: seq++, run: () => callback(...args), ref: true, ...(repeats ? { every: wait } : {}) }
        const handle = {
            ref: () => { timer.ref = true; return handle },
            unref: () => { timer.ref = false; return handle },
            hasRef: () => timer.ref,
            refresh: () => { timer.at = now() + wait; timers.set(handle, timer); return handle },
            close: () => { timers.delete(handle); return handle },
            [Symbol.dispose]: () => { timers.delete(handle) }
        }
        timers.set(handle, timer)
        return handle as unknown as NodeJS.Timeout
    }
    const clear = (handle: unknown): void => {
        if (!timers.delete(handle as object)) real.clearTimeout(handle as NodeJS.Timeout)
    }
    const setTimeout = (callback: () => void, ms?: number, ...args: unknown[]): NodeJS.Timeout =>
        new Error().stack!.split('\n')[2]?.includes('_updateTimeout') ? real.setTimeout(callback, ms) : add(callback, ms, args, false)
    const fetch: typeof real.fetch = async (...request) => {
        fetching++
        try {
            const response = await real.fetch(...request)
            await response.clone().arrayBuffer()
            return response
        } finally {
            fetching--
        }
    }
    class SkippingDate extends real.Date {
        constructor(...args: unknown[]) {
            super(...(args.length ? args : [dateNow()]) as [number])
        }
        static override now(): number { return dateNow() }
    }

    let idle = 0
    const turn = (): void => {
        if (stopped) return
        setImmediate(turn)
        let next: [object, Timer] | undefined
        for (const entry of timers) if (!next || entry[1].at < next[1].at || (entry[1].at === next[1].at && entry[1].seq < next[1].seq)) next = entry
        if (!next) return
        const [handle, timer] = next
        const early = timer.at - now()
        if (early > 0) {
            idle = fetching > 0 || process.getActiveResourcesInfo().some((name) => AT_WORK.test(name)) ? 0 : idle + 1
            if (idle <= IDLE_TURNS) return
            skipped += early
        }
        idle = 0
        if (timer.every === undefined) timers.delete(handle)
        else Object.assign(timer, { at: now() + timer.every, seq: seq++ })
        timer.run()
    }
    Object.assign(globalThis, { setTimeout, clearTimeout: clear, setInterval: (callback: () => void, ms?: number, ...args: unknown[]) => add(callback, ms, args, true), clearInterval: clear, Date: SkippingDate, fetch })
    performance.now = now
    setImmediate(turn)
    return () => {
        stopped = true
        const { performanceNow, dateNow: _, ...globals } = real
        Object.assign(globalThis, globals)
        performance.now = performanceNow
    }
}
