import { test, expect } from '@playwright/test'
import { liveRows, mergeRows, type GroupRow } from '../../src/shared/macGroup'
import { GroupNet } from './fixtures/group-net'

/**
 * T2245 — A Mac that the person took out of the group stays out also when it has another id by then, and one that was added
 * again since stays in. `T2245_RUNS=<n>` runs more orders, `T2245_SEED=<n>` one of them, both: that many from there.
 */

const MACS = ['Book', 'Desk', 'Office', 'June'] as const
type Mac = (typeof MACS)[number]

/** mulberry32: the same order for the same seed. */
function random(seed: number): () => number {
    let a = seed >>> 0
    return () => {
        a = (a + 0x6d2b79f5) >>> 0
        let t = Math.imul(a ^ (a >>> 15), a | 1)
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
}
const orders = <T,>(all: readonly T[]): T[][] => (all.length < 2 ? [[...all]] : all.flatMap((one, i) => orders(all.filter((_, at) => at !== i)).map((rest) => [one, ...rest])))

const row = (id: string, version: number, more: Partial<GroupRow> = {}): GroupRow => ({ id, name: id, version, at: version, by: 'desk', ...more })
const out = (id: string, version: number): GroupRow => row(id, version, { removed: true })
const moved = (id: string, now: string, version: number): GroupRow => row(id, version, { removed: true, now, by: now })

test('T2245 what is known of a Mac under two ids is one thing, in whatever order it is heard', () => {
    const cases: Array<[string, GroupRow[][], string[]]> = [
        ['a new id', [[row('book', 1)], [moved('book', 'book-2', 1), row('book-2', 1, { by: 'book-2' })]], ['book-2']],
        ['taken out under the old one', [[out('book', 2)], [moved('book', 'book-2', 1), row('book-2', 1)]], []],
        ['the same with an app that counted the new id one up', [[out('book', 2)], [moved('book', 'book-2', 2), row('book-2', 2)]], []],
        ['taken out under the first of three', [[out('book', 2)], [moved('book', 'book-2', 1), moved('book-2', 'book-3', 1), row('book-3', 1)]], []],
        ['in again since, under the new one', [[out('book', 2)], [moved('book', 'book-2', 1), row('book-2', 3)]], ['book-2']],
        ['in again since, under the old one', [[row('book', 3)], [moved('book', 'book-2', 1), row('book-2', 1)], [out('book', 2)]], ['book-2']],
        ['in again, and the id changed after', [[out('book', 2)], [moved('book', 'book-2', 3), row('book-2', 3)]], ['book-2']],
        ['another Mac has the first id now', [[moved('book', 'book-2', 1), row('book-2', 1)], [row('book', 2, { again: true }), row('book-2', 1)]], ['book', 'book-2']],
        ['that one is taken out', [[moved('book', 'book-2', 1), row('book-2', 1)], [row('book', 2, { again: true })], [{ ...out('book', 3), again: true }]], ['book-2']],
        ['that one has yet another id, and is taken out under the one before', [[moved('book', 'book-2', 1), row('book-2', 1)], [{ ...moved('book', 'book-3', 2), again: true }, row('book-3', 2)], [{ ...out('book', 3), again: true }]], ['book-2']],
        ['the first id came back', [[moved('book', 'book-2', 1), row('book-2', 1)], [moved('book-2', 'book', 2), row('book', 2, { by: 'book', again: true })]], ['book']],
        ['the first id came back, and it was taken out meanwhile', [[out('book', 2)], [moved('book', 'book-2', 1), row('book-2', 1)], [moved('book-2', 'book', 2), row('book', 2, { by: 'book', again: true })]], []]
    ]
    for (const [what, heard, expected] of cases) for (const order of orders(heard)) {
        const rows = order.reduce((known, said) => mergeRows(known, said), [] as GroupRow[])
        expect(liveRows({ id: 'group', rows }).map((one) => one.id), what).toEqual(expected)
        expect(mergeRows(rows, rows), what).toEqual(rows)
    }
})

test('T2245 Macs that heard the same have the same group', () => {
    for (let seed = 1; seed <= 3_000; seed++) {
        const rnd = random(seed)
        const pick = <T,>(from: readonly T[]): T => from[Math.floor(rnd() * from.length)]
        const known = Array.from({ length: 3 }, () => mergeRows([], ['a', 'b', 'c'].map((id) => row(id, 1))))
        // only the Mac itself has another id, once it has one
        const ids = ['a', 'b', 'c']
        for (let at = 2; at < 14; at++) {
            const mac = Math.floor(rnd() * known.length)
            const rows = known[mac]
            const live = rows.filter((one) => !one.removed)
            const change = pick(['id', 'out', 'in', 'hear', 'hear'])
            const one = change === 'id' ? live.find((mine) => mine.id === ids[mac]) : live.length ? pick(live) : undefined
            if (change === 'id' && one) ids[mac] = `${one.id[0]}${at}`
            const said: GroupRow[] = change === 'hear' ? pick(known)
                : change === 'in' ? rows.filter((gone) => gone.removed && !gone.now).slice(0, 1).map((gone) => row(gone.id, Math.max(...rows.filter((other) => other.removed).map((other) => other.version)) + 1, { at, by: `mac-${mac}` }))
                : !one ? [] : change === 'out' ? [{ ...out(one.id, one.version + 1), at, by: `mac-${mac}` }]
                : [{ ...moved(one.id, ids[mac], one.version), at }, { ...one, id: ids[mac], at, by: ids[mac] }]
            known[mac] = mergeRows(rows, said)
        }
        const ends = orders(known).map((order) => order.reduce((all, rows) => mergeRows(all, rows), [] as GroupRow[]))
        for (const end of ends) expect(end.map(({ id, version, removed, now }) => ({ id, version, removed, now })), `seed ${seed}`).toEqual(ends[0].map(({ id, version, removed, now }) => ({ id, version, removed, now })))
    }
})

/** Everyone is on, and each has been told again what it was not there for. */
async function settle(net: GroupNet, macs: readonly Mac[]): Promise<void> {
    for (const mac of macs) net.macs.get(mac)!.sim.down = false
    for (let i = 0; i < 3; i++) {
        net.net.now += 11 * 60_000
        await net.round(5)
    }
}

for (const isOfficeOn of [false, true]) test(`T2245 a Mac that was taken out answers at a member's address: that member stays (${isOfficeOn ? 'on elsewhere' : 'off'})`, async () => {
    const net = new GroupNet()
    try {
        for (const mac of MACS) net.add(mac)
        net.linkAll(...MACS)
        await net.round(2)
        expect(await net.confirm('Desk', 'Book', 'Office', 'June')).toEqual({ ok: true })
        await net.round(4)
        expect(net.macs.get('Desk')!.group.remove(net.id('June'))).toEqual({ ok: true })
        await net.round(6)
        net.macs.get('Office')!.sim.down = !isOfficeOn
        await net.round(3)
        net.lead('Desk', 'Office', 'June')
        await net.round(6)
        const expectAll = (): void => {
            for (const mac of ['Book', 'Desk', 'Office']) {
                expect(net.members(mac), mac).toEqual(['Book', 'Desk', 'Office'])
                expect(net.macs.get(mac)!.names, mac).toHaveLength(2)
            }
            expect(net.members('June')).toBeNull()
        }
        expectAll()
        net.lead('Desk', 'Office')
        await settle(net, MACS)
        expectAll()
    } finally {
        net.close()
    }
})

for (const isBefore of [true, false]) test(`T2245 a Mac whose id changed ${isBefore ? 'before' : 'after'} it was taken out has heard: nothing waits for it`, async () => {
    const macs = MACS.slice(0, 3)
    const net = new GroupNet()
    try {
        for (const mac of macs) net.add(mac)
        net.linkAll(...macs)
        await net.round(2)
        expect(await net.confirm('Desk', 'Book', 'Office')).toEqual({ ok: true })
        await net.round(4)
        const id = net.id('Book')
        net.macs.get('Book')!.sim.down = true
        await net.round(1)
        if (isBefore) await net.restart('Book', { lose: true })
        expect(net.macs.get('Desk')!.group.remove(id)).toEqual({ ok: true })
        await net.round(2)
        if (!isBefore) await net.restart('Book', { lose: true })
        expect(net.view('Desk').leaving.map(({ id: of }) => of)).toEqual([id])
        await settle(net, macs)
        expect(net.members('Book')).toBeNull()
        expect(net.view('Desk').leaving).toEqual([])
    } finally {
        net.close()
    }
})

for (const first of ['Book', 'Desk', 'Office'] as const) for (const isBackIn of [false, true]) {
    test(`T2245 a Mac whose id changed is taken out${isBackIn ? ' and added again: it is in, once' : ': it is out everywhere'} (${first} is on first)`, async () => {
        const macs = MACS.slice(0, 3)
        const net = new GroupNet()
        const only = (...on: Mac[]): void => { for (const mac of macs) net.macs.get(mac)!.sim.down = !on.includes(mac) }
        try {
            for (const mac of macs) net.add(mac)
            net.linkAll(...macs)
            await net.round(2)
            expect(await net.confirm('Desk', 'Book', 'Office')).toEqual({ ok: true })
            await net.round(3)
            only('Desk')
            await net.restart('Book', { lose: true })
            await net.round(2)
            const { group } = net.macs.get('Desk')!
            expect(group.remove(group.group!.rows.find((one) => one.name === 'Book')!.id)).toEqual({ ok: true })
            if (isBackIn) {
                only('Desk', 'Book')
                net.linkMissing('Desk')
                await net.round(2)
                expect(await net.confirm('Desk', 'Book')).toEqual({ ok: true })
            }
            only(first)
            await net.round(2)
            only('Book', 'Office')
            await net.round(3)
            await settle(net, macs)
            const members = isBackIn ? ['Book', 'Desk', 'Office'] : ['Desk', 'Office']
            for (const mac of macs) expect(net.members(mac), mac).toEqual(members.includes(mac) ? members : null)
        } finally {
            net.close()
        }
    })
}

interface Step { kind: 'newId' | 'takeOut' | 'addBack' | 'power' | 'restart' | 'all'; by: Mac; other: Mac; on: Mac[]; rounds: number }

/** The same steps twice: with new ids, and with a plain restart in their place. */
function plan(seed: number): { macs: readonly Mac[]; isGroup: boolean; steps: Step[] } {
    const rnd = random(seed)
    const pick = <T,>(from: readonly T[]): T => from[Math.floor(rnd() * from.length)]
    const macs = MACS.slice(0, 2 + Math.floor(rnd() * 3))
    const steps = Array.from({ length: 4 + Math.floor(rnd() * 8) }, (): Step => ({
        kind: pick(['newId', 'newId', 'takeOut', 'takeOut', 'addBack', 'addBack', 'power', 'power', 'restart', 'all']), by: pick(macs), other: pick(macs), on: macs.filter(() => rnd() < 0.55), rounds: pick([0, 0, 1, 2, 6])
    }))
    return { macs, isGroup: rnd() < 0.67, steps }
}

async function play({ macs, isGroup, steps }: ReturnType<typeof plan>, hasNewIds: boolean): Promise<{ did: string; members: Record<string, string[]>; taken: string[]; isPlain: boolean }> {
    const net = new GroupNet()
    const did: boolean[] = []
    const [acted, taken] = [new Set<Mac>(), new Set<Mac>()]
    const note = (by: Mac, isDone: boolean, out?: Mac): void => {
        did.push(isDone)
        if (isDone) acted.add(by)
        if (isDone && out) taken.add(out)
    }
    try {
        for (const mac of macs) net.add(mac)
        net.linkAll(...macs)
        await net.round(2)
        if (isGroup) await net.confirm(macs[0], ...macs.slice(1))
        await net.round(3)
        for (const { kind, by, other, on, rounds } of steps) {
            const { sim, group } = net.macs.get(by)!
            const outside = (): Mac[] => macs.filter((mac) => mac !== by && !net.members(by)?.includes(mac))
            if (kind === 'power') for (const mac of macs) net.macs.get(mac)!.sim.down = !on.includes(mac)
            else if (kind === 'newId') await net.restart(by, { lose: hasNewIds })
            else if (kind === 'restart') await net.restart(by)
            else if (!sim.down && kind === 'takeOut' && by !== other) {
                const member = liveRows(group.group).find((one) => one.name === other)
                note(by, !!member && group.remove(member.id).ok, other)
            } else if (!sim.down && (kind === 'all' || outside().includes(other))) {
                for (const mac of [by, other]) net.linkMissing(mac)
                await net.round(1)
                note(by, (await net.confirm(by, ...(kind === 'all' ? outside() : [other]))).ok)
            }
            await net.round(rounds)
        }
        await settle(net, macs)
        return { did: did.join(), members: Object.fromEntries(macs.map((mac) => [mac, net.members(mac) ?? []])), taken: [...taken], isPlain: ![...acted].some((mac) => taken.has(mac)) }
    } finally {
        net.close()
    }
}

const RUNS = Number(process.env.T2245_RUNS ?? 60)
const FROM = Number(process.env.T2245_SEED ?? 1)
const seeds = Array.from({ length: process.env.T2245_SEED && !process.env.T2245_RUNS ? 1 : RUNS }, (_, i) => FROM + i)
test('T2245 no Mac that was taken out is back because of a new id', async () => {
    test.setTimeout(600_000)
    const wrong: string[] = []
    for (const seed of seeds) {
        const steps = plan(seed)
        const [plain, changed] = [await play(steps, false), await play(steps, true)]
        // the same could be done in both, and not by a Mac that is out itself: its last word may reach nobody
        if (plain.did === changed.did && plain.isPlain) for (const mac of steps.macs) for (const name of plain.taken) if (changed.members[mac].includes(name) && !plain.members[mac].includes(name)) wrong.push(`T2245_SEED=${seed}: ${name} is on ${mac}`)
    }
    expect(wrong).toEqual([])
})
