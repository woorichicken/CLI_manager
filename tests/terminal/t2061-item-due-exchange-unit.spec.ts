import { expect, test } from '@playwright/test'
import { createRequire } from 'node:module'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { HostCatalog } from '../../src/main/HostCatalog'
import { SHARED_ITEMS_MAX, readSharedItem, type SharedItem } from '../../src/shared/sharedWork'
import { CatalogNet, sharedItems, type SimMac } from './fixtures/host-catalog-net'

/**
 * T2061 — deadlines of checklist items between Macs of different versions: they travel beside the items and are counted on
 * their own, so an app that does not know them can be the owner, the one in between or the reader, and be updated later.
 * T2061_OLD_SRC=<x>.cjs puts the older app's own code there too: esbuild <1.68.0 checkout>/src/main/HostCatalog.ts --bundle
 * --platform=node --format=cjs --outfile=<x>.cjs. Without it an older app is one that neither sends nor reads `shared.dues`,
 * nor keeps them in its file.
 */

const OLD_SRC = process.env.T2061_OLD_SRC
const older = OLD_SRC ? (createRequire(__filename)(OLD_SRC) as { HostCatalog: typeof HostCatalog }).HostCatalog : null

type Dues = Record<string, string | undefined>
const withDues = (items: SharedItem[], dues: Dues): SharedItem[] => items.map((item) => (item.kind === 'checklist-item' ? { ...item, due: dues[item.id] } : item))
const withoutDues = (body: Buffer | undefined): Buffer => Buffer.from(JSON.stringify(JSON.parse(body!.toString()), (key, value) => (key === 'dues' ? undefined : value)))

class Macs {
    readonly net = new CatalogNet()
    private readonly before = new Set<string>()

    constructor() {
        const exchange = this.net.exchange.bind(this.net)
        this.net.exchange = async (from, host, request) => {
            if (!this.before.has(from.name) && !this.before.has(host.target)) return exchange(from, host, request)
            const answer = await exchange(from, host, { ...request, body: withoutDues(request.body) })
            return { ...answer, body: withoutDues(answer.body) }
        }
    }

    add(name: string, items: SharedItem[] = []): SimMac {
        return this.net.add(name, { items })
    }

    /** Another version of the app is put on that Mac and started on the same files. */
    install(name: string, version: 'older' | 'this'): void {
        const mac = this.net.macs.get(name)!
        ;(mac.catalog as unknown as HostCatalog).stop()
        const file = join(mac.dir, 'shared-items.json')
        if (version === 'this' && !older && existsSync(file)) {
            const { dues: _dues, ...kept } = JSON.parse(readFileSync(file, 'utf8'))
            writeFileSync(file, JSON.stringify(kept))
        }
        if (version === 'older') this.before.add(name)
        else this.before.delete(name)
        mac.source = version === 'older' && older ? older : undefined
        this.net.start(mac)
    }

    async rounds(count: number): Promise<void> {
        for (let i = 0; i < count; i++) await this.net.round()
    }

    items(at: string, of: string) {
        const owner = this.net.macs.get(of)!.catalog.macId
        return (this.net.macs.get(at)!.catalog as unknown as HostCatalog).items('checklist-item').filter((entry) => entry.owner === owner).map((entry) => entry.item)
    }

    dues(at: string, of: string): Dues {
        return Object.fromEntries(this.items(at, of).flatMap((item) => (item.due ? [[item.id, item.due]] : [])))
    }

    /** What was sent since the last look, both ways. */
    sent(): { requests: number; dues: number; items: number } {
        const { wire, stats } = this.net
        const count = (part: { items?: unknown[] } | undefined): number => part?.items?.length ?? 0
        const parts = wire.flatMap((call) => [call.asked.shared, call.answered.shared])
        const sum = { requests: stats.requests, dues: parts.reduce((n, part) => n + count(part?.dues), 0), items: parts.reduce((n, part) => n + count(part), 0) }
        this.net.resetStats()
        return sum
    }
}

let macs: Macs
test.beforeEach(() => { macs = new Macs() })
test.afterEach(() => macs.net.close())

// with the fields this Mac's own rows always have
const PLAN = sharedItems('writer', { crons: 0, items: 4 }).map((item) => readSharedItem({ tags: [], starred: false, ...item })!)
const DUES = { 'writer-item-0': '2027-01-02 09:00', 'writer-item-1': '2027-01-05', 'writer-item-2': '2011-12-30' }
const NAMES = ['reader', 'relay', 'writer'] as const

function chain(): SimMac {
    macs.add('reader')
    macs.add('relay')
    const writer = macs.add('writer', withDues(PLAN, DUES))
    macs.net.link('reader', 'relay')
    macs.net.link('relay', 'writer')
    return writer
}

for (const old of NAMES) test(`T2061 the ${old} on an older app: the items come as before, and its update alone brings the deadlines, once`, async () => {
    const writer = chain()
    macs.install(old, 'older')
    if (old === 'writer') writer.items = PLAN
    await macs.rounds(5)
    for (const at of ['reader', 'relay']) expect(macs.items(at, 'writer').map((item) => item.text), at).toEqual(PLAN.flatMap((item) => (item.kind === 'checklist-item' ? [item.text] : [])))
    expect(macs.dues('reader', 'writer')).toEqual({})
    expect(macs.dues('relay', 'writer')).toEqual(old === 'reader' ? DUES : {})

    macs.sent()
    writer.items = withDues(PLAN, DUES)
    macs.install(old, 'this')
    await macs.rounds(5)
    expect(macs.dues('reader', 'writer')).toEqual(DUES)
    expect(macs.dues('relay', 'writer')).toEqual(DUES)
    expect(macs.sent()).toEqual({ requests: 10, dues: old === 'reader' ? 3 : 6, items: 0 })
    await macs.rounds(5)
    expect(macs.sent(), 'nothing changed').toEqual({ requests: 10, dues: 0, items: 0 })

    writer.items = withDues(PLAN, { ...DUES, 'writer-item-0': undefined, 'writer-item-1': '2027-01-06' })
    ;(writer.catalog as unknown as HostCatalog).ownChanged()
    await macs.rounds(4)
    expect(macs.dues('reader', 'writer')).toEqual({ 'writer-item-1': '2027-01-06', 'writer-item-2': '2011-12-30' })
    expect(macs.sent(), 'the one changed and the one taken off, over two ways').toMatchObject({ dues: 4 })
})

test('T2061 a deadline taken off while an older app ran on any of them does not come back, nor after a restart', async () => {
    const writer = chain()
    await macs.rounds(5)
    let left: Dues = { ...DUES }
    for (const [i, old] of NAMES.entries()) {
        macs.install(old, 'older')
        await macs.rounds(3)
        left = { ...left, [`writer-item-${i}`]: undefined }
        writer.items = withDues(PLAN, left)
        ;(writer.catalog as unknown as HostCatalog).ownChanged()
        await macs.rounds(3)
        macs.install(old, 'this')
        await macs.rounds(5)
        const expected = Object.fromEntries(Object.entries(left).filter(([, due]) => due))
        for (const at of ['reader', 'relay']) expect(macs.dues(at, 'writer'), `${old} updated, seen on ${at}`).toEqual(expected)
        for (const name of NAMES) macs.net.restart(name)
        await macs.rounds(4)
        for (const at of ['reader', 'relay']) expect(macs.dues(at, 'writer'), `after a restart, ${at}`).toEqual(expected)
    }
})

test('T2061 while the owner is on an older app again, the last deadlines heard of stay', async () => {
    chain()
    await macs.rounds(5)
    macs.install('writer', 'older')
    await macs.rounds(5)
    expect(macs.dues('reader', 'writer')).toEqual(DUES)
    macs.install('writer', 'this')
    await macs.rounds(5)
    expect(macs.dues('reader', 'writer')).toEqual(DUES)
})

test('T2061 the owner back on an older app is read directly: its deadlines are asked of the one Mac that has them, the rest of it is', async () => {
    const reader = macs.add('reader')
    const relay = macs.add('relay')
    const writer = macs.add('writer', withDues(PLAN, DUES))
    macs.net.link('relay', 'writer')
    await macs.rounds(3)
    macs.install('writer', 'older')
    macs.net.link('reader', 'writer')
    macs.net.link('reader', 'relay')
    await macs.rounds(3)
    expect(macs.dues('reader', 'writer')).toEqual(DUES)
    const holds = macs.net.wire.filter((call) => call.from === 'reader' && call.to === 'relay').at(-1)!.asked.shared
    expect(Object.keys(holds.holds), 'its items come from itself').toEqual([relay.catalog.macId])
    expect(Object.keys(holds.dues.holds).sort()).toEqual([relay.catalog.macId, writer.catalog.macId].sort())
    macs.sent()
    await macs.rounds(3)
    expect(macs.sent()).toMatchObject({ dues: 0, items: 0 })
    macs.install('writer', 'this')
    await macs.rounds(3)
    expect(macs.dues('reader', 'writer')).toEqual(DUES)
    const after = macs.net.wire.filter((call) => call.from === 'reader' && call.to === 'relay').at(-1)!.asked.shared
    expect(Object.keys(after.dues.holds)).toEqual([relay.catalog.macId])
    expect(reader.itemsTold).toBeGreaterThan(0)
})

const items = (mac: string, count: number, due: (i: number) => string | undefined, from = 0): SharedItem[] => Array.from({ length: count }, (_, n) => readSharedItem({
    kind: 'checklist-item', id: `${mac}-${n + from}`, rev: '0123456789abcdef', checklistId: `${mac}-list`, n: n + 1, text: `Item ${n + from}`, status: 'planned', due: due(n + from)
})!)
const plan = (mac: string, rows: SharedItem[]): SharedItem[] => [readSharedItem({ kind: 'checklist', id: `${mac}-list`, rev: '0123456789abcdef', title: 'Plan', createdAt: 1, tags: [], starred: false })!, ...rows]

test('T2061 more deadlines than one exchange carries: each page goes on from the last, every one is sent once', async () => {
    macs.add('reader')
    macs.add('relay')
    macs.net.link('reader', 'relay')
    const each = 1_500
    const due = (i: number): string => `2027-01-02 ${String(Math.floor(i / 60) % 24).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}`
    for (const name of ['one', 'two', 'three']) {
        macs.add(name, plan(name, items(name, each, due)))
        macs.net.link('relay', name)
    }
    macs.install('relay', 'older')
    await macs.rounds(8)
    macs.sent()
    macs.install('relay', 'this')
    const steps: number[] = []
    const held = (): number => ['one', 'two', 'three'].reduce((n, name) => n + Object.keys(macs.dues('reader', name)).length, 0)
    for (let i = 0; i < 6; i++) {
        await macs.rounds(1)
        steps.push(held())
    }
    expect([...new Set(steps)].filter(Boolean)).toEqual([SHARED_ITEMS_MAX, 2 * SHARED_ITEMS_MAX, 3 * each])
    expect(macs.sent(), 'the relay and the reader get all, each of the three those of the other two').toMatchObject({ dues: (3 + 3 + 3 * 2) * each, items: 0 })
    await macs.rounds(3)
    expect(macs.sent()).toMatchObject({ dues: 0, items: 0 })
})

test('T2061 a full checklist whose items were replaced, first heard of through an older app: the marks of the old ones do not hold the deadlines back', async () => {
    const pack = (due: string): SharedItem => ({ ...items('writer', 1, () => due)[0], id: 'pack' })
    const writer = chain()
    const show = (rows: SharedItem[]): void => {
        writer.items = plan('writer', rows)
        ;(writer.catalog as unknown as HostCatalog).ownChanged()
    }
    macs.install('relay', 'older')
    show([pack('2027-01-01')])
    await macs.rounds(5)
    const rest = SHARED_ITEMS_MAX - 2
    show([pack('2027-01-01'), ...items('writer', rest, () => '2027-01-03')])
    await macs.rounds(3)
    show([pack('2027-01-02'), ...items('writer', rest, () => '2027-01-03', 1_000)])
    await macs.rounds(3)
    macs.net.link('reader', 'writer')
    macs.sent()
    await macs.rounds(6)
    const held = macs.items('reader', 'writer').map((item) => item.id)
    expect(macs.dues('reader', 'writer')).toEqual({ pack: '2027-01-02', ...Object.fromEntries(held.filter((id) => id !== 'pack').map((id) => [id, '2027-01-03'])) })
    // 1.68.0 itself loses rows of a full list that was replaced, and says that it holds them
    if (!older) expect(held).toHaveLength(rest + 1)
    expect(macs.sent().dues, 'the live ones and the marks, once').toBe(rest + 1 + 1_000)
    await macs.rounds(3)
    expect(macs.sent()).toMatchObject({ dues: 0, items: 0 })
})

test('T2061 the deadlines go with their Mac when it leaves the group, and with their items when a list is removed', async () => {
    const left = new Set<string>()
    const inGroup = (a: string, b: string): boolean => !left.has(a) && !left.has(b)
    macs.net.extras = (mac) => ({
        group: {
            members: () => [...macs.net.macs.values()].filter((other) => inGroup(mac.name, other.name)).map((other) => other.catalog?.macId ?? '').filter(Boolean),
            shares: (id: string) => { const other = [...macs.net.macs.values()].find((one) => one.catalog?.macId === id); return !other || other === mac || inGroup(mac.name, other.name) },
            mark: () => 'mark'
        } as never
    })
    const writer = chain()
    await macs.rounds(5)
    expect(macs.dues('reader', 'writer')).toEqual(DUES)
    left.add('writer')
    for (const mac of macs.net.macs.values()) (mac.catalog as unknown as HostCatalog).rangeChanged()
    await macs.rounds(3)
    const file = (name: string): string => { const { catalog, dir } = macs.net.macs.get(name)!; (catalog as unknown as HostCatalog).stop(); return readFileSync(join(dir, 'shared-items.json'), 'utf8') }
    expect(file('relay')).not.toContain('2027-01-05')
    expect(file('reader')).not.toContain('2027-01-05')
    left.clear()
    for (const mac of macs.net.macs.values()) (mac.catalog as unknown as HostCatalog).rangeChanged()
    await macs.rounds(5)
    expect(macs.dues('reader', 'writer')).toEqual(DUES)
    writer.items = []
    ;(writer.catalog as unknown as HostCatalog).ownChanged()
    await macs.rounds(4)
    expect(macs.items('reader', 'writer')).toEqual([])
    expect(file('reader')).not.toContain('2027-01-05')
})
