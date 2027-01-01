import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { FINISHED_REQUESTS_KEY, FinishedSessions, type FinishedActivity } from '../../src/main/FinishedSessions'
import type { NoticeAttempt } from '../../src/main/ConversationService'

const START = 1_000_000
const GONE = 'No agent is left in its terminal, only its shell.'

/** A lead, its worker and the worker's own worker, on a hand-moved clock. */
function world(saved = new Map<string, unknown>()) {
    const w = {
        now: START, far: [] as string[], gone: new Set<string>(), looks: [] as number[], during: undefined as (() => void) | undefined,
        states: {} as Record<string, { state: FinishedActivity; changedAt: number }>,
        lead: { status: 'sent' } as NoticeAttempt, words: { text: 'Fixed the login bug.' } as { text: string; error?: boolean },
        told: [] as string[], saved,
        show: (state: FinishedActivity, id = 'worker') => void (w.states[id] = { state, changedAt: w.now }),
        look: (ms: number) => ((w.now += ms), w.teller.tick()),
        start: () => (w.teller = new FinishedSessions({
            store: { get: (key) => w.saved.get(key), set: (key, value) => void w.saved.set(key, value) },
            enabled: () => true, session: (name) => ({ name, agent: true, local: !w.far.includes(name) }), related: (parent, child) => parent === 'lead' && child === 'worker', settle: async () => undefined,
            activity: (id) => w.states[id] ?? { state: 'resting', changedAt: START },
            lastWords: async () => (w.during?.(), w.words),
            agentGone: async (id, changedAt) => (w.looks.push(w.now - changedAt), w.gone.has(id)),
            attempt: async (_to, line) => (w.lead.status === 'sent' && w.told.push(line), w.lead), onTyped: () => undefined,
            tickMs: 3_600_000, now: () => w.now
        })),
        teller: undefined as unknown as FinishedSessions
    }
    w.start()
    return w
}
const worlds: ReturnType<typeof world>[] = []
const given = (saved?: Map<string, unknown>) => {
    const w = world(saved)
    worlds.push(w)
    if (!saved) w.teller.noteInput('worker', 'lead', w.now)
    return w
}
test.afterEach(() => worlds.splice(0).forEach((w) => w.teller.stop()))

test.describe('T2166 an agent that ended is told as finished work', () => {
    test('the lead hears that only the shell is left, with the last answer, once', async () => {
        const w = given()
        w.show('resting')
        w.gone.add('worker')
        expect(await w.look(5000)).toBe(1)
        expect(w.told[0]).toContain(`${GONE} Last answer: Fixed the login bug.`)
        expect(await w.look(60_000)).toBe(0)
        const failed = given()
        failed.words = { text: '' }
        failed.show('resting')
        failed.gone.add('worker')
        await failed.look(5000)
        expect(failed.told).toEqual([expect.stringContaining(`${GONE} (Sent by`)])
    })

    test('an agent that is there, or cannot be told, keeps its line', async () => {
        const w = given()
        w.show('resting')
        expect(await w.look(5000)).toBe(1)
        expect(w.told).toEqual([expect.stringMatching(/session\/worker\] Fixed the login bug\. \(Sent/)])
    })

    test('it ends while the lead is busy, or is started again meanwhile: the line says what is so when it goes in', async () => {
        const w = given()
        w.show('resting')
        w.lead = { status: 'waiting', reason: 'working' }
        expect(await w.look(5000)).toBe(0)
        w.gone.add('worker')
        w.show('resting')
        expect(await w.look(5000)).toBe(0)
        w.gone.clear()
        w.show('resting')
        w.lead = { status: 'sent' }
        expect(await w.look(5000)).toBe(1)
        expect(w.told).toEqual([expect.not.stringContaining(GONE)])
    })

    test('a session of another Mac gets no line and no look; one that is taken there later is told once', async () => {
        const far = given()
        far.teller.forget('worker')
        far.far = ['worker']
        far.teller.noteInput('worker', 'lead', far.now)
        far.show('busy')
        far.gone.add('worker')
        expect(await far.look(3_600_000)).toBe(0)
        expect([far.teller.list(), far.looks, far.told]).toEqual([[], [], []])
        const moved = given()
        moved.show('resting')
        moved.far = ['worker']
        expect(await moved.look(5000)).toBe(1)
        expect(await moved.look(60_000)).toBe(0)
        expect(moved.told).toEqual([expect.not.stringContaining(GONE)])
    })

    test('after a restart it says so as before; the clock moving either way tells it once', async () => {
        const again = given(new Map([[FINISHED_REQUESTS_KEY, [{ parent: 'lead', child: 'worker', at: START }]]]))
        again.gone.add('worker')
        expect(await again.look(61_000)).toBe(1)
        expect(again.told[0]).toContain('Idle since CLI Manager restarted.')
        const back = given()
        back.show('resting')
        back.gone.add('worker')
        expect(await back.look(-3_600_000)).toBe(0)
        expect(await back.look(3_605_000)).toBe(1)
        expect(await back.look(3_600_000)).toBe(0)
        expect(back.told).toEqual([expect.stringContaining(GONE)])
    })

    test('the app looks at the processes no earlier than the last change of the screen, and at most every 30 seconds', async () => {
        const index = fs.readFileSync(path.resolve(__dirname, '../../src/main/index.ts'), 'utf8')
        const wired = /agentGone: (async \(id, changedAt\) => .*),\n/.exec(index)?.[1]
        const every = /const SHELLS_LOOK_MS = [\d_]+/.exec(index)?.[0]
        expect(wired && every).toBeTruthy()
        const ages: number[] = []
        const look = new Function('terminalManager', 'Date', ts.transpile(`${every}\nreturn ${wired}`, { target: ts.ScriptTarget.ES2022 }))(
            { shellsLeft: async (age: number) => (ages.push(age), new Set(['worker'])) }, { now: () => START }) as (id: string, changedAt: number) => Promise<boolean>
        expect(await look('worker', START - 5000)).toBe(true)
        expect(await look('other', START - 3_600_000)).toBe(false)
        expect(ages).toEqual([5000, 30_000])
    })
})
