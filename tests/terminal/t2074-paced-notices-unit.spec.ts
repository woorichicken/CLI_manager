import { expect, test } from '@playwright/test'
import { NoticeDelivery, NOTICE_LANES } from '../../src/main/NoticeDelivery'
import { NoticeStore, noticeLine, type NoticeSessionInfo } from '../../src/main/NoticeStore'
import type { NoticeAttempt } from '../../src/main/ConversationService'

/** T2074 — a notice for many sessions is typed into a few at a time; each next one is chosen from the sessions and notices as they are then. */

const T0 = new Date(2026, 11, 31, 10).getTime()
const DAY = 86_400_000
const realUptime = performance.now
test.afterEach(() => { performance.now = realUptime })

/** Sessions whose typing ends only when the test says so. */
function setup(count: number, { poked = false } = {}) {
    const values: Record<string, unknown> = {}
    const state = { now: T0, up: 0, open: [] as (NoticeSessionInfo & { agent: boolean })[], reads: 0, holding: false, unreadable: false }
    if (!poked) performance.now = () => state.up
    state.open = Array.from({ length: count }, (_, i) => ({ id: `s${i}`, name: `S${i}`, workspaceName: 'W', agent: true, tags: ['team'] }))
    const store = new NoticeStore({ get: (key: string) => values[key], set: (key: string, value: unknown) => { values[key] = structuredClone(value) } } as never, () => { if (poked) delivery.poke() })
    const typed: { id: string; words: string }[] = []
    const going = new Map<string, (result: NoticeAttempt) => void>()
    let most = 0
    const delivery: NoticeDelivery = new NoticeDelivery({
        store, now: () => new Date(state.now), holding: () => state.holding, tickMs: 20,
        sessions: () => {
            state.reads++
            if (state.unreadable) throw new Error('the settings cannot be read')
            return state.open.slice()
        },
        attempt: (id, words) => new Promise(resolve => {
            typed.push({ id, words })
            going.set(id, resolve)
            most = Math.max(most, going.size)
        })
    })
    const settle = async () => { for (let i = 0; i < 3; i++) await new Promise(resolve => setImmediate(resolve)) }
    /** Ends the typing into `ids` (all that is going on), then lets the next ones begin. */
    const end = async (ids = [...going.keys()], result: NoticeAttempt = { status: 'sent' }) => {
        state.up += 2000
        for (const id of ids) {
            const resolve = going.get(id)!
            going.delete(id)
            resolve(result)
        }
        await settle()
    }
    const endAll = async () => { while (going.size) await end() }
    return { state, store, delivery, typed, going, settle, end, endAll, most: () => most }
}
const words = { text: 'use the work account', until: null, client: 'app' } as const
const first = Array.from({ length: NOTICE_LANES }, (_, i) => `s${i}`)
const ids = (typed: { id: string }[]) => typed.map(({ id }) => id)

test('T2074 thirty sessions are typed into a few at a time, each once', async () => {
    const kit = setup(30)
    const notice = kit.store.create({ ...words, target: { all: true } }, T0)!
    const pass = kit.delivery.tick()
    await kit.settle()
    expect(ids(kit.typed)).toEqual(first)
    await kit.endAll()
    expect(await pass).toBe(30)
    expect(kit.most()).toBe(NOTICE_LANES)
    expect(new Set(ids(kit.typed)).size).toBe(30)
    expect(kit.typed).toHaveLength(30)
    expect(Object.values(kit.store.get(notice.id)!.sessions).every(row => row.sentAt)).toBe(true)
    expect(await kit.delivery.tick()).toBe(0)
})

test('T2074 a session that takes long holds one place, not the others', async () => {
    const kit = setup(20)
    kit.store.create({ ...words, target: { all: true } }, T0)
    const pass = kit.delivery.tick()
    await kit.settle()
    while (kit.going.size > 1) await kit.end([...kit.going.keys()].filter(id => id !== 's0'))
    expect(kit.typed).toHaveLength(20)
    await kit.end()
    expect(await pass).toBe(20)
})

const change: [string, (kit: ReturnType<typeof setup>, id: string) => void][] = [
    ['released', (kit, id) => { kit.store.release(id, { to: [] }, T0) }],
    ['removed', (kit, id) => { kit.store.remove(id) }],
    ['past its last day', kit => { kit.state.now += 3 * DAY }],
    ['the sessions closed', kit => { kit.state.open = kit.state.open.slice(0, NOTICE_LANES) }],
    ['the sessions no longer agents', kit => { kit.state.open = kit.state.open.map(each => ({ ...each, agent: false })) }],
    ['the sessions out of the target', kit => { kit.state.open = kit.state.open.map(each => ({ ...each, tags: [] })) }],
    ['the target changed', (kit, id) => { kit.store.update(id, { target: { sessionIds: first } }, T0) }],
    ['the app stopped', kit => { kit.delivery.stop() }]
]
for (const [what, happen] of change) {
    test(`T2074 not typed into the sessions still waiting their turn: ${what}`, async () => {
        const kit = setup(12)
        const notice = kit.store.create({ ...words, target: { tags: ['team'] }, until: '2027-01-01' }, T0)!
        const pass = kit.delivery.tick()
        await kit.settle()
        happen(kit, notice.id)
        await kit.endAll()
        expect(await pass).toBe(NOTICE_LANES)
        expect(ids(kit.typed)).toEqual(first)
    })
}

test('T2074 the sessions still waiting their turn get the words as they are then', async () => {
    const kit = setup(12)
    const notice = kit.store.create({ ...words, target: { all: true } }, T0)!
    const pass = kit.delivery.tick()
    await kit.settle()
    kit.store.update(notice.id, { text: 'use the home account' }, T0)
    await kit.endAll()
    await pass
    const [before, after] = [noticeLine({ ...words }), noticeLine({ ...words, text: 'use the home account' })]
    expect(kit.typed.map(({ words }) => words)).toEqual([...first.map(() => before), ...Array(12 - NOTICE_LANES).fill(after)])
})

test('T2074 a release line still waiting its turn is not typed once its notice is removed', async () => {
    const kit = setup(12)
    const notice = kit.store.create({ ...words, target: { all: true } }, T0)!
    for (const { id } of kit.state.open) kit.store.noteSent(notice.id, id, T0)
    kit.store.release(notice.id, { to: kit.state.open.map(({ id }) => id) }, T0)
    const pass = kit.delivery.tick()
    await kit.settle()
    kit.store.remove(notice.id)
    await kit.endAll()
    await pass
    expect(kit.typed).toHaveLength(NOTICE_LANES)
})

for (const forgotten of [false, true]) {
    test(`T2074 lines left in the box are tried again a few at a time${forgotten ? ', and no more once the notice is gone' : ''}`, async () => {
        const kit = setup(12)
        const notice = kit.store.create({ ...words, target: { all: true } }, T0)!
        let now = 0, most = 0, tries = 0
        const waiting: (() => void)[] = []
        const retry = () => new Promise<'sent'>(resolve => {
            tries++
            most = Math.max(most, ++now)
            waiting.push(() => { now--; resolve('sent') })
        })
        const pass = kit.delivery.tick()
        await kit.settle()
        while (kit.going.size) await kit.end(undefined, { status: 'left', retry })
        await pass
        const again = kit.delivery.tick()
        await kit.settle()
        expect(tries).toBe(NOTICE_LANES)
        if (forgotten) {
            kit.store.remove(notice.id)
            kit.delivery.poke()
        }
        while (waiting.length) {
            for (const each of waiting.splice(0)) each()
            await kit.settle()
        }
        await again
        expect(most).toBe(NOTICE_LANES)
        expect(tries).toBe(forgotten ? NOTICE_LANES : 12)
    })
}

test('T2074 a tag taken off 200 ms before its turn keeps the line out', async () => {
    const kit = setup(NOTICE_LANES + 1)
    kit.store.create({ ...words, target: { tags: ['team'] } }, T0)
    const pass = kit.delivery.tick()
    await kit.settle()
    kit.state.open = kit.state.open.map(each => ({ ...each, tags: [] }))
    kit.state.up += 200 - 2000
    await kit.endAll()
    await pass
    expect(ids(kit.typed)).toEqual(first)
})

test('T2074 while the app quits nothing new begins; called off, it goes on', async () => {
    const kit = setup(12)
    kit.store.create({ ...words, target: { all: true } }, T0)
    const pass = kit.delivery.tick()
    await kit.settle()
    kit.state.holding = true
    await kit.endAll()
    expect(await pass).toBe(NOTICE_LANES)
    expect(await kit.delivery.tick()).toBe(0)
    kit.state.holding = false
    const rest = kit.delivery.tick()
    await kit.settle()
    await kit.endAll()
    expect(await rest).toBe(12 - NOTICE_LANES)
})

test('T2074 sessions that never answer make room after a while and are not taken again', async () => {
    const kit = setup(12)
    kit.store.create({ ...words, target: { all: true } }, T0)
    void kit.delivery.tick()
    await kit.settle()
    kit.state.up += 14_000
    void kit.delivery.tick()
    await kit.settle()
    expect(ids(kit.typed)).toEqual(first)
    kit.state.up += 1000
    void kit.delivery.tick()
    await kit.settle()
    while (kit.typed.length < 12) await kit.end([...kit.going.keys()].filter(id => !first.includes(id)))
    void kit.delivery.tick()
    await kit.settle()
    expect(ids(kit.typed)).toEqual(kit.state.open.map(({ id }) => id))
})

test('T2074 a notice made while a session never answers reaches a free one at once', async () => {
    const kit = setup(3, { poked: true })
    kit.store.create({ ...words, target: { sessionIds: ['s0'] } }, T0)
    await expect.poll(() => ids(kit.typed)).toEqual(['s0'])
    kit.store.create({ ...words, text: 'another', target: { sessionIds: ['s2'] } }, T0)
    await kit.settle()
    await kit.settle()
    expect(ids(kit.typed)).toEqual(['s0', 's2'])
    kit.delivery.stop()
})

test('T2074 one session that fails ends only itself', async () => {
    const kit = setup(20)
    let fail = true
    Object.assign((kit.delivery as unknown as { deps: object }).deps, { onTyped: () => { if (fail) { fail = false; throw new Error('it cannot be noted') } } })
    kit.store.create({ ...words, target: { all: true } }, T0)
    const pass = kit.delivery.tick()
    await kit.settle()
    await kit.endAll()
    expect(await pass).toBe(19)
    expect(kit.most()).toBe(NOTICE_LANES)
    expect(new Set(ids(kit.typed)).size).toBe(20)
    expect(kit.typed).toHaveLength(20)
})

test('T2074 sessions that could not be read once are read on the next tick', async () => {
    const kit = setup(3, { poked: true })
    kit.state.unreadable = true
    kit.store.create({ ...words, target: { all: true } }, T0)
    await expect.poll(() => kit.state.reads).toBeGreaterThan(0)
    kit.state.unreadable = false
    await expect.poll(() => kit.typed.length).toBe(3)
    kit.delivery.stop()
})

test('T2074 typing into a session of another Mac is told for that notice and that Mac, until it is noted', async () => {
    const kit = setup(2)
    Object.assign((kit.delivery as unknown as { deps: object }).deps, { macs: () => [{ id: 'b', name: 'B', targets: ['host-b'], takes: 'older' }] })
    kit.state.open[0] = { ...kit.state.open[0], runsOn: 'host-b' }
    const notice = kit.store.create({ ...words, target: { all: true }, macs: 'all' }, T0)!
    const other = kit.store.create({ ...words, text: 'another', target: { sessionIds: [] }, macs: 'all' }, T0)
    const told = () => [kit.delivery.typing(notice.id, ['host-b']), kit.delivery.typing(notice.id, ['host-c']), kit.delivery.typing(other?.id ?? 'none', ['host-b'])]
    expect(told()).toEqual([false, false, false])
    const pass = kit.delivery.tick()
    await kit.settle()
    expect(told()).toEqual([true, false, false])
    kit.store.noteSent(notice.id, 's0', T0)
    expect(told()).toEqual([false, false, false])
    await kit.endAll()
    await pass
})

test('T2074 forty busy sessions are looked at once a tick, whatever is noted meanwhile', async () => {
    const kit = setup(40, { poked: true })
    const looks: string[] = []
    let ticks = 0
    Object.assign((kit.delivery as unknown as { deps: object }).deps, {
        tickMs: 200, attempt: async (id: string) => { looks.push(id); if (id === 's0') ticks++; return { status: 'waiting', reason: looks.length % 2 ? 'working' : 'input_busy' } }
    })
    kit.store.create({ ...words, target: { all: true } }, T0)
    await expect.poll(() => ticks).toBeGreaterThan(2)
    kit.delivery.stop()
    await kit.settle()
    expect(looks.length).toBeGreaterThan((ticks - 1) * 40)
    expect(looks.length).toBeLessThanOrEqual(ticks * 40)
})

test('T2074 sessions that are slow to say «not now» every time do not keep the ones behind them out', async () => {
    const kit = setup(14)
    kit.store.create({ ...words, target: { all: true } }, T0)
    const slow = (id: string) => Number(id.slice(1)) < 10
    for (let tick = 0; tick < 5; tick++) {
        void kit.delivery.tick()
        await kit.settle()
        const going = [...kit.going.keys()]
        await kit.end(going.filter(id => !slow(id)))
        await kit.end(going.filter(slow), { status: 'waiting', reason: 'screen_behind' })
    }
    expect(ids(kit.typed)).toEqual(expect.arrayContaining(['s10', 's11', 's12', 's13']))
    expect(kit.most()).toBe(NOTICE_LANES)
})

test('T2074 a tag taken off a moment before a new notice for it keeps the line out', async () => {
    const kit = setup(1, { poked: true })
    kit.store.create({ ...words, target: { all: true } }, T0)
    await expect.poll(() => kit.typed.length).toBe(1)
    await kit.end()
    await kit.settle()
    kit.state.open = kit.state.open.map(each => ({ ...each, tags: [] }))
    kit.store.create({ ...words, text: 'for the team', target: { tags: ['team'] } }, T0)
    for (let i = 0; i < 5; i++) await kit.settle()
    kit.delivery.stop()
    expect(kit.typed).toHaveLength(1)
})

/** The last seconds of a day, by the clock the notices read. */
function night(count: number, hour: number, minute: number, second: number) {
    const kit = setup(count, { poked: true })
    const at = (offset: number) => { kit.state.now = new Date(2026, 11, 31, hour, minute, second).getTime() + offset * 1000 }
    at(0)
    /** Long enough for what a change starts, shorter than the tick. */
    const settle = () => new Promise(resolve => setTimeout(resolve, 8))
    const make = async (text: string, open: string[], until: string | null = null) => {
        const notice = kit.store.create({ ...words, text, until, target: { sessionIds: open } }, kit.state.now)!
        await settle()
        return notice
    }
    const end = async (open?: string[]) => {
        await kit.end(open)
        await settle()
    }
    return { ...kit, at, settle, make, end, all: ids(kit.state.open) }
}

test('T2074 in the last minutes of a day all that is left goes at once', async () => {
    const kit = night(20, 23, 54, 50)
    await kit.make('for all', kit.all)
    expect(ids(kit.typed)).toEqual(first)
    kit.at(11)
    // the four from before are still being typed
    await expect.poll(() => kit.typed.length).toBe(20)
    await kit.end()
    kit.delivery.stop()
    expect(kit.typed).toHaveLength(20)
})

test('T2074 a notice made seconds before its day ends is not kept out by another one', async () => {
    const kit = night(8, 23, 59, 53)
    const late = kit.all.slice(4)
    await kit.make('for all', kit.all)
    kit.at(4)
    await kit.end()
    kit.at(5)
    const today = await kit.make('only today', late, '2026-12-31')
    kit.delivery.stop()
    expect(kit.typed.slice(8)).toEqual(late.map((id) => ({ id, words: noticeLine(today) })))
})

test('T2074 a notice taken back while others are typed does not keep out one whose day ends', async () => {
    const kit = night(8, 23, 59, 55)
    const late = kit.all.slice(4)
    await kit.make('for the first', first)
    kit.at(1.5)
    const general = await kit.make('general', late)
    kit.at(3)
    const today = await kit.make('only today', late, '2026-12-31')
    kit.store.remove(general.id)
    await kit.settle()
    expect(kit.typed).toHaveLength(4)
    kit.at(4)
    await kit.end()
    kit.delivery.stop()
    expect(kit.typed.slice(4)).toEqual(late.map((id) => ({ id, words: noticeLine(today) })))
})

test('T2074 in the last minutes a second notice for the same sessions follows the first at once', async () => {
    const kit = night(4, 23, 59, 55)
    await kit.make('for all', kit.all)
    await kit.make('only today', kit.all, '2026-12-31')
    expect(kit.typed).toHaveLength(4)
    await kit.end()
    kit.delivery.stop()
    expect(kit.typed).toHaveLength(8)
})

test('T2074 a notice made just before the last minutes is typed at once', async () => {
    const kit = night(1, 23, 54, 59)
    const made = kit.make('for all', kit.all)
    kit.at(1)
    await made
    kit.delivery.stop()
    expect(kit.typed).toHaveLength(1)
})

test('T2074 in the last minutes the lines go in the order of the notices', async () => {
    const kit = night(2, 23, 59, 50)
    kit.store.create({ ...words, target: { sessionIds: ['s1'] } }, kit.state.now)
    await kit.settle()
    await kit.make('only today', ['s1'], '2026-12-31')
    await kit.make('general', ['s0'])
    await kit.end()
    kit.delivery.stop()
    expect(ids(kit.typed)).toEqual(['s1', 's1', 's0'])
})

test('T2074 one look ends when every line is in', async () => {
    const kit = setup(8)
    kit.store.create({ ...words, target: { all: true } }, T0)
    const delivery = new NoticeDelivery({ store: kit.store, sessions: () => kit.state.open, now: () => new Date(T0), attempt: async () => ({ status: 'sent' }) })
    expect(await delivery.tick()).toBe(8)
})

test('T2074 a try that ended does not wait for the ones after it', async () => {
    const kit = setup(30)
    kit.store.create({ ...words, target: { all: true } }, T0)
    const delivery = kit.delivery as unknown as { finish(...args: unknown[]): Promise<unknown> }
    const finish = delivery.finish.bind(delivery)
    let open = 0
    delivery.finish = (...args) => {
        open++
        return finish(...args).finally(() => { open-- })
    }
    const refused = { status: 'waiting', reason: 'working' } as const
    for (let tick = 0; tick < 10; tick++) {
        void kit.delivery.tick()
        await kit.settle()
        for (let i = 0; i < 3; i++) await kit.end(undefined, refused)
    }
    expect(kit.typed.length).toBeGreaterThan(100)
    expect(open).toBeLessThanOrEqual(NOTICE_LANES)
})
