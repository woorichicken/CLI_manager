import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { FINISHED_REQUESTS_KEY, FinishedSessions, type FinishedActivity } from '../../src/main/FinishedSessions'

const START = 1_000_000
const FROZEN = 30_000
const GONE = 'No agent is left in its terminal, only its shell. Last answer: Half way.'

const worlds: { teller: FinishedSessions }[] = []
function world(saved = new Map<string, unknown>(), agents = ['lead', 'worker', 'top', 'leaf']) {
    const w = {
        now: START, gone: new Set<string>(), looks: 0, onLook: undefined as (() => void) | undefined, beforeLine: undefined as (() => void) | undefined, beforeWrite: undefined as (() => void) | undefined,
        states: {} as Record<string, { state: FinishedActivity; changedAt: number }>, told: [] as { to: string; line: string }[],
        show: (state: FinishedActivity, id = 'worker') => void (w.states[id] = { state, changedAt: w.now }),
        look: (ms: number) => ((w.now += ms), w.teller.tick()),
        teller: undefined as unknown as FinishedSessions
    }
    w.teller = new FinishedSessions({
        store: { get: (key) => saved.get(key), set: (key, value) => void saved.set(key, value) },
        enabled: () => true, session: (name) => ({ name, agent: agents.includes(name), local: true }), related: (parent, child) => ['lead>worker', 'worker>leaf', 'top>lead'].includes(`${parent}>${child}`), settle: async () => undefined,
        activity: (id) => w.states[id] ?? { state: 'resting', changedAt: START }, queued: () => (w.beforeLine?.(), false),
        lastWords: async () => ({ text: 'Half way.' }),
        agentGone: async (id) => {
            w.looks++
            const gone = w.gone.has(id)
            w.onLook?.()
            return gone
        },
        attempt: async (to, line, _quiet, allowed) => (w.beforeWrite?.(), allowed() ? (w.told.push({ to, line }), { status: 'sent' }) : { status: 'gone' }), onTyped: () => undefined,
        tickMs: 3_600_000, now: () => w.now
    })
    worlds.push(w)
    if (!saved.size) w.teller.noteInput('worker', 'lead', w.now)
    w.show('busy')
    return w
}
test.afterEach(() => worlds.splice(0).forEach(({ teller }) => teller.stop()))

test.describe('T2167 an agent killed in the middle of its turn leaves its working screen, and the lead hears nothing', () => {
    test('the lead is told once that only the shell is left, and is no longer waiting for it', async () => {
        const w = world()
        w.gone.add('worker')
        expect(await w.look(FROZEN - 1)).toBe(0)
        expect(w.looks).toBe(0)
        expect(await w.look(1)).toBe(1)
        expect(w.told).toEqual([{ to: 'lead', line: expect.stringContaining(GONE) }])
        expect(w.teller.hasDelegatedWork('lead')).toBe(false)
        expect(await w.look(3_600_000)).toBe(0)
    })

    test('an agent at work on a still screen is never told, however long; it is told when it is done', async () => {
        const w = world()
        for (let minute = 0; minute < 120; minute++) expect(await w.look(60_000)).toBe(0)
        w.show('resting')
        expect(await w.look(5000)).toBe(1)
        expect(w.told[0].line).toContain('] Half way. (Sent')
    })

    test('the agent is started again between the look and the line: nothing goes in until that one is done', async () => {
        const w = world()
        w.gone.add('worker')
        w.onLook = () => {
            w.gone.clear()
            w.show('busy')
        }
        expect(await w.look(FROZEN)).toBe(0)
        expect(w.teller.list()).toHaveLength(1)
        w.onLook = undefined
        w.show('resting')
        expect(await w.look(5000)).toBe(1)
        expect(w.told).toHaveLength(1)
        expect(w.told[0].line).not.toContain('No agent is left')
    })

    test('a worker that goes back to work between the look and the line is not told as finished', async () => {
        const w = world()
        w.show('resting')
        w.beforeLine = () => w.show('busy')
        expect(await w.look(5000)).toBe(0)
        w.beforeLine = undefined
        w.show('resting')
        expect(await w.look(5000)).toBe(1)
        expect(w.told).toHaveLength(1)
    })

    test('the agent is started again just before the line goes in: that line stays out, and the next one is true', async () => {
        for (const state of ['busy', 'resting'] as const) {
            const w = world()
            w.show(state)
            w.gone.add('worker')
            w.beforeWrite = () => {
                w.gone.clear()
                w.show('busy')
            }
            expect(await w.look(FROZEN)).toBe(0)
            expect(w.told).toEqual([])
            expect(w.teller.hasDelegatedWork('lead')).toBe(true)
            w.beforeWrite = undefined
            w.show('resting')
            expect(await w.look(5000)).toBe(1)
            expect(w.told).toEqual([{ to: 'lead', line: expect.stringContaining('] Half way. (Sent') }])
        }
    })

    test('after the app restarted, and with the clock moved either way, it is told once', async () => {
        const again = world(new Map([[FINISHED_REQUESTS_KEY, [{ parent: 'lead', child: 'worker', at: START }]]]))
        again.gone.add('worker')
        expect(await again.look(FROZEN)).toBe(1)
        expect(await again.look(60_000)).toBe(0)
        expect(again.told[0].line).toContain(GONE)
        const back = world()
        back.gone.add('worker')
        expect(await back.look(-3_600_000)).toBe(0)
        expect(await back.look(3_600_000 + FROZEN)).toBe(1)
        const ahead = world()
        expect(await ahead.look(3_600_000)).toBe(0)
    })

    test('a worker of a worker frees the one between, and a plain terminal is left alone', async () => {
        const w = world()
        w.teller.noteInput('lead', 'top', w.now)
        w.gone.add('worker')
        expect(await w.look(FROZEN)).toBe(1)
        expect(await w.look(5000)).toBe(1)
        expect(w.told.map(({ to }) => to)).toEqual(['lead', 'top'])
        const plain = world(new Map(), ['lead'])
        plain.gone.add('worker')
        expect(await plain.look(FROZEN)).toBe(0)
        expect(plain.looks).toBe(0)
    })

    test('it was killed with work of its own out: the lead hears of it all the same', async () => {
        const w = world()
        w.show('busy', 'leaf')
        w.teller.noteInput('leaf', 'worker', w.now)
        expect(await w.look(FROZEN)).toBe(0)
        w.gone.add('worker')
        expect(await w.look(3000)).toBe(1)
        expect(w.told).toEqual([{ to: 'lead', line: expect.stringContaining(GONE) }])
        expect(await w.look(3000)).toBe(0)
    })

    for (const [what, state] of [['while it asked', 'asking'], ['at rest over work of its own', 'resting']] as const) {
        test(`only its shell is in front ${what}, as when the script that started it was killed: it is waited for`, async () => {
            const w = world()
            w.show('busy', 'leaf')
            if (state === 'resting') w.teller.noteInput('leaf', 'worker', w.now)
            w.show(state)
            w.gone.add('worker')
            expect(await w.look(3_600_000)).toBe(0)
            expect(w.teller.hasDelegatedWork('lead')).toBe(true)
        })
    }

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
