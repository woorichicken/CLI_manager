import { test, expect } from '@playwright/test'
import { botsMaxHeight, DRAGGED_MAX_SHARE, fitBotsHeight } from '../../src/renderer/src/components/Sidebar/useBotsSectionHeight'
import { startRemoteBotsReading } from '../../src/renderer/src/hooks/useRemoteBots'

/**
 * T733 — fb-1220 r2, without Electron.
 *
 * The Bots section's kept height (report b72e10db) is fitted when it is drawn: never taller than its rows (no empty
 * room when bots went), within today's min (heading + a row) and max (70% of the sidebar, and no more than the room
 * the sidebar's other fixed parts — the Playground, the footer — leave).
 *
 * Other Macs' bots (report d703e9e8): the sidebar's section and the Map tab read them through one shared reader — one
 * timer and one focus listener however many places show them, a first read when each starts, nothing once all stop.
 *
 * Fails on the code before r2: the module and `startRemoteBotsReading` do not exist.
 */

test.describe('T733 Bots height fit (unit)', () => {
    test('a kept height is drawn within min, max and the rows', () => {
        const metrics = { min: 80, max: 500, natural: 300 }
        expect(fitBotsHeight(null, metrics)).toBeNull()
        expect(fitBotsHeight(200, null)).toBe(200)
        expect(fitBotsHeight(200, metrics)).toBe(200)
        expect(fitBotsHeight(450, metrics), 'fewer rows than the kept height: as tall as the rows').toBe(300)
        expect(fitBotsHeight(900, { ...metrics, natural: 1200 }), 'the sidebar shrank: today\'s max').toBe(500)
        expect(fitBotsHeight(20, metrics), 'below the heading and a row').toBe(80)
        expect(fitBotsHeight(450, { min: 80, max: 500, natural: 60 }), 'rows shorter than the min: the min').toBe(80)
    })

    test('the max leaves the other fixed parts their room', () => {
        expect(botsMaxHeight(1000, 100, 80)).toBe(Math.floor(1000 * DRAGGED_MAX_SHARE))
        expect(botsMaxHeight(1000, 450, 80), 'the Playground and the header take 450: 550 left').toBe(550)
        expect(botsMaxHeight(400, 380, 80), 'never below the min').toBe(80)
    })
})

interface FakeWindow {
    api: { listRemoteBots: () => Promise<unknown[]> }
    addEventListener: (type: string, listener: () => void) => void
    removeEventListener: (type: string, listener: () => void) => void
}

test.describe('T733 other Macs\' bots: one shared reader (unit)', () => {
    test('two readers share one timer and one focus listener; the last stop ends them', async () => {
        const g = globalThis as unknown as { window?: FakeWindow; document?: unknown; setInterval: typeof setInterval; clearInterval: typeof clearInterval }
        const realSetInterval = g.setInterval
        const realClearInterval = g.clearInterval
        let tick: () => void = () => { throw new Error('No sidebar timer') }
        const requests: unknown[][] = []
        const focus = new Set<() => void>()
        const timers = new Set<number>()
        let nextTimer = 1
        g.window = {
            api: { listRemoteBots: (...args: unknown[]) => { requests.push(args); return Promise.resolve([]) } },
            addEventListener: (type, listener) => { if (type === 'focus') focus.add(listener) },
            removeEventListener: (type, listener) => { if (type === 'focus') focus.delete(listener) }
        }
        g.document = { visibilityState: 'visible', hasFocus: () => true }
        g.setInterval = (((callback: () => void) => { tick = callback; const id = nextTimer++; timers.add(id); return id }) as unknown) as typeof setInterval
        g.clearInterval = ((id: number) => { timers.delete(id) }) as unknown as typeof clearInterval
        try {
            const stopSidebar = startRemoteBotsReading()
            await Promise.resolve()
            await new Promise(resolve => setTimeout(resolve, 0))
            const stopMap = startRemoteBotsReading()
            await new Promise(resolve => setTimeout(resolve, 0))
            expect(timers.size, 'one timer for both').toBe(1)
            expect(focus.size, 'one focus listener for both').toBe(1)
            expect(requests, 'each start asks once').toHaveLength(2)
            tick()
            await new Promise(resolve => setTimeout(resolve, 0))
            for (const onFocus of focus) onFocus()
            await new Promise(resolve => setTimeout(resolve, 0))
            expect(requests.slice(2), 'timer and focus both request a normal desktop refresh').toEqual([[], []])
            stopSidebar()
            stopSidebar()
            expect(timers.size, 'the Map still reads').toBe(1)
            expect(focus.size).toBe(1)
            stopMap()
            expect(timers.size, 'nobody reads: no timer').toBe(0)
            expect(focus.size).toBe(0)
        } finally {
            g.setInterval = realSetInterval
            g.clearInterval = realClearInterval
            delete g.window
            delete g.document
        }
    })
})
