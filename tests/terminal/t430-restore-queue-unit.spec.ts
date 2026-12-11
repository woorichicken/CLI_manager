import { test, expect } from '@playwright/test'
import {
    RestoreQueue,
    RESTORE_BATCH_SIZE,
    RESTORE_READY_TIMEOUT_MS,
    RESTORE_TYPED_GRACE_MS
} from '../../src/main/restoreQueue'

/**
 * T430 — restored agents start a few at a time (backlog «세션 복원»).
 * A fake clock and a hand-driven tick: nothing here waits on real time.
 */
function setup(options: { batchSize?: number } = {}) {
    let now = 1_000
    const ready = new Set<string>()
    const readyCalls: Array<{ id: string; since: number }> = []
    let timers = 0
    const queue = new RestoreQueue({
        ...options,
        now: () => now,
        ready: async (id, since) => {
            readyCalls.push({ id, since })
            return ready.has(id)
        },
        startTimer: () => {
            timers++
            return () => { timers-- }
        }
    })
    const started: string[] = []
    const refused: string[] = []
    const request = (id: string): Promise<void> => queue.wait(id).then((go) => { (go ? started : refused).push(id) })
    const settle = () => new Promise((resolve) => setImmediate(resolve))
    return {
        queue, ready, readyCalls, started, refused, request, settle,
        advance: (ms: number) => { now += ms },
        timers: () => timers
    }
}

test.describe('T430 restore queue', () => {
    test('the constants are the batch the brief asked for, with a bounded wait', () => {
        expect(RESTORE_BATCH_SIZE).toBe(4)
        expect(RESTORE_READY_TIMEOUT_MS).toBeGreaterThan(RESTORE_TYPED_GRACE_MS)
        expect(RESTORE_READY_TIMEOUT_MS).toBeLessThanOrEqual(30_000)
    })

    test('four start, the rest wait in the order they asked', async () => {
        const t = setup()
        const ids = Array.from({ length: 9 }, (_, i) => `s${i + 1}`)
        for (const id of ids) void t.request(id)
        await t.settle()
        expect(t.started).toEqual(['s1', 's2', 's3', 's4'])
        expect(t.queue.waitingIds()).toEqual(['s5', 's6', 's7', 's8', 's9'])
        expect(t.timers()).toBe(1)
    })

    test('the next one goes when a started agent shows its input box', async () => {
        const t = setup()
        for (const id of ['a', 'b', 'c', 'd', 'e', 'f']) void t.request(id)
        await t.settle()
        for (const id of ['a', 'b', 'c', 'd']) t.queue.typed(id)

        t.advance(500)
        await t.queue.tick()
        await t.settle()
        expect(t.started).toHaveLength(4)

        t.ready.add('b')
        t.advance(500)
        await t.queue.tick()
        await t.settle()
        expect(t.started).toEqual(['a', 'b', 'c', 'd', 'e'])
        expect(t.queue.startingIds().sort()).toEqual(['a', 'c', 'd', 'e'])
        // readiness is asked with the moment it was let go, so output from before does not count
        expect(t.readyCalls.find((call) => call.id === 'a')?.since).toBe(1_000)
    })

    test('readiness is not asked before the resume command was typed', async () => {
        const t = setup()
        void t.request('a')
        await t.settle()
        t.ready.add('a')
        t.advance(100)
        await t.queue.tick()
        expect(t.readyCalls).toEqual([])
        t.queue.typed('a')
        await t.queue.tick()
        expect(t.queue.startingIds()).toEqual([])
    })

    test('an agent that never shows its box gives its place up after the time limit', async () => {
        const t = setup()
        for (const id of ['a', 'b', 'c', 'd', 'e']) void t.request(id)
        await t.settle()
        for (const id of ['a', 'b', 'c', 'd']) t.queue.typed(id)

        t.advance(RESTORE_READY_TIMEOUT_MS - 1)
        await t.queue.tick()
        await t.settle()
        expect(t.started).toHaveLength(4)

        t.advance(1)
        await t.queue.tick()
        await t.settle()
        expect(t.started).toEqual(['a', 'b', 'c', 'd', 'e'])
        expect(t.queue.startingIds()).toEqual(['e'])
    })

    test('a place whose resume was never typed comes back after the short grace', async () => {
        const t = setup({ batchSize: 1 })
        void t.request('gone')
        void t.request('next')
        await t.settle()
        t.advance(RESTORE_TYPED_GRACE_MS - 1)
        await t.queue.tick()
        await t.settle()
        expect(t.started).toEqual(['gone'])
        t.advance(1)
        await t.queue.tick()
        await t.settle()
        expect(t.started).toEqual(['gone', 'next'])
    })

    test('a session on screen never waits, even past the limit', async () => {
        const t = setup()
        t.queue.setOnScreen(['active'])
        for (const id of ['a', 'b', 'c', 'd', 'active']) void t.request(id)
        await t.settle()
        expect(t.started).toEqual(['a', 'b', 'c', 'd', 'active'])
    })

    test('opening a waiting session starts it at once', async () => {
        const t = setup()
        for (const id of ['a', 'b', 'c', 'd', 'e', 'f', 'g']) void t.request(id)
        await t.settle()
        t.queue.setOnScreen(['f'])
        await t.settle()
        expect(t.started).toEqual(['a', 'b', 'c', 'd', 'f'])
        expect(t.queue.waitingIds()).toEqual(['e', 'g'])
        expect(t.queue.pullForward('g')).toBe(true)
        expect(t.queue.pullForward('g')).toBe(false)
        await t.settle()
        expect(t.queue.waitingIds()).toEqual(['e'])
    })

    test('started but not typed yet is told apart from typed', async () => {
        const t = setup({ batchSize: 1 })
        void t.request('a')
        void t.request('b')
        await t.settle()
        expect(t.queue.isStartingUntyped('a')).toBe(true)
        expect(t.queue.isStartingUntyped('b')).toBe(false)
        expect(t.queue.isWaiting('b')).toBe(true)
        t.queue.typed('a')
        expect(t.queue.isStartingUntyped('a')).toBe(false)
    })

    test('released while waiting: refused, never started', async () => {
        const t = setup({ batchSize: 1 })
        void t.request('a')
        void t.request('b')
        void t.request('c')
        await t.settle()
        t.queue.release('b')
        await t.settle()
        expect(t.refused).toEqual(['b'])
        t.queue.release('a')
        await t.settle()
        expect(t.started).toEqual(['a', 'c'])
    })

    test('asking twice for the same session is one place', async () => {
        const t = setup({ batchSize: 1 })
        void t.request('a')
        void t.request('b')
        void t.request('b')
        await t.settle()
        expect(t.queue.waitingIds()).toEqual(['b'])
        t.queue.release('a')
        await t.settle()
        expect(t.started).toEqual(['a', 'b', 'b'])
        void t.request('b')
        await t.settle()
        expect(t.started).toEqual(['a', 'b', 'b', 'b'])
    })

    test('the poll timer stops once nothing is starting', async () => {
        const t = setup()
        void t.request('a')
        await t.settle()
        expect(t.timers()).toBe(1)
        t.queue.release('a')
        expect(t.timers()).toBe(0)
        void t.request('b')
        await t.settle()
        expect(t.timers()).toBe(1)
        t.queue.dispose()
        expect(t.timers()).toBe(0)
    })
})
