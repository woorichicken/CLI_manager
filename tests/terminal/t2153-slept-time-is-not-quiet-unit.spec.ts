import { expect, test } from '@playwright/test'
import { FinishedSessions, type FinishedActivity, type FinishedSessionsDeps } from '../../src/main/FinishedSessions'
import { skipWaits } from './fixtures/skip-waits'

skipWaits()

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
const HOUR = 3_600_000

/** A lead and its worker on a clock that a sleeping Mac moves ahead without running anything. */
function world() {
    const w = {
        ahead: 0,
        worker: { state: 'busy' as FinishedActivity, changedAt: 0 },
        answer: 'half way',
        told: [] as string[]
    }
    const now = (): number => Date.now() + w.ahead
    const show = (state: FinishedActivity): void => { w.worker = { state, changedAt: now() } }
    show('busy')
    const saved = new Map<string, unknown>()
    const deps: FinishedSessionsDeps = {
        store: { get: (key) => saved.get(key), set: (key, value) => void saved.set(key, value) },
        enabled: () => true,
        session: (id) => ({ name: id, agent: true, local: true }),
        related: (parent, child) => parent === 'lead' && child === 'worker',
        settle: async () => undefined,
        activity: (id) => (id === 'worker' ? w.worker : { state: 'resting', changedAt: 0 }),
        lastWords: async () => ({ text: w.answer }),
        attempt: async (_to, line) => {
            w.told.push(line)
            return { status: 'sent' }
        },
        onTyped: () => undefined,
        now
    }
    const teller = new FinishedSessions(deps)
    teller.noteInput('worker', 'lead', now())
    return { w, now, show, teller }
}

test.describe('T2153 a Mac that slept has not watched a session rest', () => {
    test('a worker between two steps when the Mac slept is told when it is done, with its answer', async () => {
        const { w, show, teller } = world()
        await sleep(7000)
        show('resting')
        await sleep(1000)
        w.ahead += HOUR
        await sleep(3500)
        expect(w.told).toEqual([])
        show('busy')
        await sleep(20_000)
        w.answer = 'all of it'
        show('resting')
        await sleep(12_000)
        expect(w.told).toHaveLength(1)
        expect(w.told[0]).toContain('all of it')
        teller.stop()
    })

    test('one that was done is told soon after the Mac wakes, once', async () => {
        const { w, show, teller } = world()
        await sleep(7000)
        w.answer = 'done before'
        show('resting')
        await sleep(1000)
        w.ahead += HOUR
        await sleep(15_000)
        expect(w.told).toHaveLength(1)
        expect(w.told[0]).toContain('done before')
        teller.stop()
    })

    test('a Mac that naps again and again tells it in the first stretch long enough', async () => {
        const { w, show, teller } = world()
        show('resting')
        for (let nap = 0; nap < 4; nap++) {
            await sleep(3100)
            w.ahead += HOUR
        }
        await sleep(12_000)
        expect(w.told).toHaveLength(1)
        teller.stop()
    })

    test('a Mac whose timers all come late still tells it', async () => {
        const { w, show, teller } = world()
        show('resting')
        for (let look = 0; look < 20; look++) {
            await sleep(3000)
            w.ahead += 7000
        }
        expect(w.told).toHaveLength(1)
        teller.stop()
    })

    test('a Mac whose timers come more than a minute late every time still tells it', async () => {
        const { w, show, teller } = world()
        const awake = performance.now
        performance.now = () => awake() + w.ahead
        show('resting')
        for (let look = 0; look < 6; look++) {
            await sleep(2900)
            w.ahead += 65_000
            await sleep(100)
        }
        expect(w.told).toHaveLength(1)
        teller.stop()
    })

    test('a worker between two steps at a second sleep within the same minute is told when it is done', async () => {
        const { w, show, teller } = world()
        await sleep(7000)
        w.ahead += HOUR
        await sleep(15_000)
        show('resting')
        await sleep(1000)
        w.ahead += HOUR
        await sleep(4000)
        expect(w.told).toEqual([])
        show('busy')
        await sleep(20_000)
        w.answer = 'all of it'
        show('resting')
        await sleep(12_000)
        expect(w.told).toHaveLength(1)
        expect(w.told[0]).toContain('all of it')
        teller.stop()
    })

    for (const [name, change] of [['set back', -HOUR], ['set ahead', HOUR]] as const) {
        test(`a clock ${name} holds back nothing given after it for long`, async () => {
            const { w, now, show, teller } = world()
            await sleep(4000)
            w.ahead += change
            teller.noteInput('worker', 'lead', now())
            await sleep(4000)
            show('resting')
            await sleep(15_000)
            expect(w.told).toHaveLength(1)
            teller.stop()
        })
    }

    test('a clock that ran ahead at the wake and is put right holds nothing either', async () => {
        const { w, show, teller } = world()
        await sleep(4000)
        w.ahead += HOUR
        await sleep(3500)
        w.ahead -= HOUR / 2
        await sleep(3000)
        show('resting')
        await sleep(15_000)
        expect(w.told).toHaveLength(1)
        teller.stop()
    })
})
