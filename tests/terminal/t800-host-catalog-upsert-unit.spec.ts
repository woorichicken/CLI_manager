import { test, expect } from '@playwright/test'
import { HOST_CATALOG_FORWARD_STALE_MS, HOST_CATALOG_TOMBSTONE_MS, type CatalogRecord } from '../../src/shared/hostCatalog'
import { CatalogStore } from '../../src/main/hostCatalogStore'
import { BASE_TIME, CatalogNet, sessionRows } from './fixtures/host-catalog-net'

/**
 * T800 — decision 0030 slice 5 (the person's upsert, 2026-12-22): rows keyed (owner Mac, session id), versioned by the
 * owner's counter; «gone» marks; only changes travel (`since`); received rows are passed on. No Electron: each Mac is a
 * real HostCatalog, calls go through JSON (fixtures/host-catalog-net.ts). Fails on slice 1: the store does not exist.
 */

const DAY = 24 * 60 * 60 * 1000

function store(id: string, now = BASE_TIME): CatalogStore {
    const s = new CatalogStore({ me: { id, name: id }, seq: 0, macs: [], rows: [] })
    s.pulse(now)
    return s
}

const ids = (rows: Array<{ id: string }> | undefined): string[] => (rows ?? []).map((row) => row.id).sort()

test.describe('T800 the store', () => {
    test('a received row wins only with a higher version; the same or an older one changes nothing', () => {
        const owner = store('mac-c')
        owner.setOwn(sessionRows('c', 2), BASE_TIME)
        const first = owner.delta(0, null)
        owner.setOwn(sessionRows('c', 2, 1), BASE_TIME + 1000)
        const second = owner.delta(0, null)

        const a = store('mac-a')
        expect(a.merge(second, 'mac-b', BASE_TIME).rowsChanged).toBe(true)
        expect(a.liveRows('mac-c')[0].lastLine).toContain('step 1')
        // an older copy passed on late (another Mac had it) does not undo the newer one
        const stale = a.merge(first, 'mac-d', BASE_TIME)
        expect(stale.rowsChanged).toBe(false)
        expect(a.liveRows('mac-c')[0].lastLine).toContain('step 1')
        // the same version again: nothing changes, nothing to pass on
        const seq = a.seq
        expect(a.merge(second, 'mac-d', BASE_TIME).changed).toBe(false)
        expect(a.seq).toBe(seq)
    })

    test('a passed-on row never beats the owner: a row about this Mac from another is ignored, and higher versions only come from the owner', () => {
        const a = store('mac-a')
        a.setOwn(sessionRows('a', 1), BASE_TIME)
        const forged: CatalogRecord = { ...sessionRows('a', 1)[0], name: 'forged by b', owner: 'mac-a', version: 9999 }
        a.merge({ macs: [], rows: [forged] }, 'mac-b', BASE_TIME)
        expect(a.liveRows('mac-a')[0].name).not.toBe('forged by b')
    })

    test('an ended session leaves a «gone» mark that travels; the mark is dropped after seven days with purgedUpTo', () => {
        const c = store('mac-c')
        c.setOwn(sessionRows('c', 3), BASE_TIME)
        const a = store('mac-a')
        a.merge(c.delta(0, null), 'mac-c', BASE_TIME)
        expect(ids(a.liveRows('mac-c'))).toEqual(['c-s0000', 'c-s0001', 'c-s0002'])

        const since = c.seq
        c.setOwn(sessionRows('c', 2), BASE_TIME + 1000)
        const change = c.delta(since, null)
        expect(change.rows).toEqual([expect.objectContaining({ id: 'c-s0002', deleted: true })])
        a.merge(change, 'mac-c', BASE_TIME + 1000)
        expect(ids(a.liveRows('mac-c'))).toEqual(['c-s0000', 'c-s0001'])

        // a day short of seven: the mark is kept
        c.setOwn(sessionRows('c', 2), BASE_TIME + HOST_CATALOG_TOMBSTONE_MS - DAY)
        expect(c.toJSON().rows.some((row) => 'deleted' in row)).toBe(true)
        c.setOwn(sessionRows('c', 2), BASE_TIME + 1000 + HOST_CATALOG_TOMBSTONE_MS)
        expect(c.toJSON().rows.some((row) => 'deleted' in row)).toBe(false)
        expect(c.ownMac.purgedUpTo).toBeGreaterThan(0)
        // the live rows were given newer versions: every live row of an owner is newer than its purgedUpTo
        expect(c.toJSON().rows.every((row) => row.version > c.ownMac.purgedUpTo)).toBe(true)
        // the receiver drops its copy of the mark once the owner says it dropped it
        a.merge(c.delta(0, null), 'mac-c', BASE_TIME + HOST_CATALOG_TOMBSTONE_MS + 2000)
        expect(a.toJSON().rows.some((row) => 'deleted' in row)).toBe(false)
    })

    test('an old row does not come back: a Mac that knows the owner up to P refuses an unknown row at or below P', () => {
        const c = store('mac-c')
        c.setOwn(sessionRows('c', 2), BASE_TIME)
        const d = store('mac-d')
        d.merge(c.delta(0, null), 'mac-c', BASE_TIME) // d goes away holding c-s0001 alive
        c.setOwn(sessionRows('c', 1), BASE_TIME + 1000) // c-s0001 ends
        const a = store('mac-a')
        a.merge(c.delta(0, null), 'mac-c', BASE_TIME + 1000)
        expect(ids(a.liveRows('mac-c'))).toEqual(['c-s0000'])
        // eight days later the «gone» mark is dropped everywhere; d comes back and passes its old copy on
        c.setOwn(sessionRows('c', 1), BASE_TIME + 8 * DAY)
        a.merge(c.delta(0, null), 'mac-c', BASE_TIME + 8 * DAY)
        expect(a.toJSON().rows.filter((row) => row.owner === 'mac-c')).toHaveLength(1)
        a.merge(d.delta(0, 'mac-a'), 'mac-d', BASE_TIME + 8 * DAY)
        expect(ids(a.liveRows('mac-c'))).toEqual(['c-s0000'])
        // and d itself: any batch carrying C's newer entry drops its stale row (at or below C's purgedUpTo)
        d.merge(a.delta(0, 'mac-d'), 'mac-a', BASE_TIME + 8 * DAY)
        expect(ids(d.liveRows('mac-c'))).toEqual(['c-s0000'])
    })

    test('a Mac entry dated more than a day ahead of this Mac is not taken (it would never be forgotten)', () => {
        const a = store('mac-a')
        a.merge({ macs: [{ id: 'mac-x', name: 'x', pulse: 5, answeredAt: BASE_TIME + 2 * DAY, purgedUpTo: 0 }], rows: [] }, 'mac-b', BASE_TIME)
        expect(a.mac('mac-x')).toBeUndefined()
    })

    test('the row cap counts live rows only: an owner that ended many sessions still gets new ones through', () => {
        const c = store('mac-c')
        const a = store('mac-a')
        c.setOwn(sessionRows('c', 1200), BASE_TIME)
        a.merge(c.delta(0, null), 'mac-c', BASE_TIME)
        c.setOwn([], BASE_TIME + 1000)
        a.merge(c.delta(0, null), 'mac-c', BASE_TIME + 1000)
        const fresh = sessionRows('n', 1)
        c.setOwn(fresh, BASE_TIME + 2000)
        a.merge(c.delta(0, null), 'mac-c', BASE_TIME + 2000)
        expect(ids(a.liveRows('mac-c'))).toEqual(['n-s0000'])
    })

    test('the owner\'s clock does not order anything: versions do, even with its clock an hour behind', () => {
        const c = store('mac-c', BASE_TIME - 3600_000)
        c.setOwn(sessionRows('c', 1), BASE_TIME - 3600_000)
        const v1 = c.delta(0, null)
        c.setOwn(sessionRows('c', 1, 7), BASE_TIME - 3600_000 + 500)
        const v2 = c.delta(0, null)
        const a = store('mac-a')
        a.merge(v2, 'mac-c', BASE_TIME)
        a.merge(v1, 'mac-b', BASE_TIME)
        expect(a.liveRows('mac-c')[0].lastLine).toContain('step 7')
        // «as of» is the owner's own clock
        expect(a.mac('mac-c')!.answeredAt).toBe(BASE_TIME - 3600_000 + 500)
    })

    test('the counter does not go back over a restart: it jumps past what it may have used unsaved', () => {
        const a = store('mac-a')
        a.setOwn(sessionRows('a', 3), BASE_TIME)
        const saved = a.toJSON()
        const again = new CatalogStore(JSON.parse(JSON.stringify(saved)), { restarted: true })
        expect(again.seq).toBeGreaterThanOrEqual(saved.seq + 1000)
        // what was kept stays sendable from where it was
        expect(again.delta(0, null).rows).toHaveLength(3)
        expect(again.delta(saved.seq, null).rows).toHaveLength(0)
    })
})

test.describe('T800 Macs passing rows on', () => {
    let net: CatalogNet
    test.afterEach(() => net?.close())

    test('A lists only B, B lists C: C\'s sessions show on A, through B; asking again carries only what changed', async () => {
        net = new CatalogNet()
        net.add('a')
        net.add('b', { rows: sessionRows('b', 2) })
        const c = net.add('c', { rows: sessionRows('c', 3) })
        net.link('a', 'b')
        net.link('b', 'c')
        await net.round()
        await net.round()
        const seen = net.view('a', 'c')
        expect(seen).toMatchObject({ passedOn: true, unreachable: false, target: '' })
        expect(ids(seen?.rows)).toEqual(['c-s0000', 'c-s0001', 'c-s0002'])
        // nothing changed: the next round carries no rows at all, only pulses
        net.resetStats()
        const bytesBefore = net.stats.bytesDown
        await net.round()
        expect(net.stats.requests).toBe(2)
        expect(net.stats.bytesDown - bytesBefore).toBeLessThan(2_000)
        // one session's last line changes on C: that row, and only it, reaches A
        c.rows = c.rows.map((row, i) => (i === 1 ? { ...row, lastLine: 'something new' } : row))
        await net.round()
        await net.round()
        expect(net.view('a', 'c')?.rows.find((row) => row.id === 'c-s0001')?.lastLine).toBe('something new')
    })

    test('a hub nobody else is listed by: every Mac lists only the hub, and all see all (the ask pushes)', async () => {
        net = new CatalogNet()
        net.add('hub')
        for (const name of ['m1', 'm2', 'm3']) {
            net.add(name, { rows: sessionRows(name, 2) })
            net.link(name, 'hub')
        }
        await net.round()
        await net.round()
        for (const viewer of ['m1', 'm2', 'm3']) {
            for (const other of ['m1', 'm2', 'm3']) {
                if (other === viewer) continue
                expect(ids(net.view(viewer, other)?.rows), `${viewer} sees ${other}`).toEqual([`${other}-s0000`, `${other}-s0001`])
            }
        }
    })

    test('C goes off: A shows «Can\'t reach» as of C\'s own last answer once its pulse has not risen for a minute', async () => {
        net = new CatalogNet()
        net.add('a')
        net.add('b')
        const c = net.add('c', { rows: sessionRows('c', 2), clockOffset: -90_000 })
        net.link('a', 'b')
        net.link('b', 'c')
        await net.round()
        await net.round()
        // B asked C in this round, at C's clock
        const lastAnswer = net.now + c.clockOffset
        c.down = true
        let rounds = 0
        while (!net.view('a', 'c')?.unreachable && rounds < 20) {
            await net.round()
            rounds += 1
        }
        expect(rounds * 10_000).toBeGreaterThan(HOST_CATALOG_FORWARD_STALE_MS - 10_000)
        expect(rounds * 10_000).toBeLessThanOrEqual(HOST_CATALOG_FORWARD_STALE_MS + 20_000)
        const view = net.view('a', 'c')!
        // C's clock is 90 s behind: «as of» is C's own clock at its last answer, not B's or A's
        expect(view.asOf).toBe(lastAnswer)
        expect(ids(view.rows)).toEqual(['c-s0000', 'c-s0001'])
    })

    test('C ends a session while off from A\'s view and comes back: the row leaves A too', async () => {
        net = new CatalogNet()
        net.add('a')
        net.add('b')
        const c = net.add('c', { rows: sessionRows('c', 2) })
        net.link('a', 'b')
        net.link('b', 'c')
        await net.round()
        await net.round()
        c.down = true
        for (let i = 0; i < 8; i += 1) await net.round()
        expect(net.view('a', 'c')?.unreachable).toBe(true)
        c.rows = sessionRows('c', 1)
        c.down = false
        let rounds = 0
        while ((net.view('a', 'c')?.unreachable || net.view('a', 'c')?.rows.length !== 1) && rounds < 10) {
            await net.round()
            rounds += 1
        }
        expect(ids(net.view('a', 'c')?.rows)).toEqual(['c-s0000'])
        expect(net.view('a', 'c')?.unreachable).toBe(false)
    })

    test('A and B list each other: once settled a round carries no rows — nothing goes round and round', async () => {
        net = new CatalogNet()
        net.add('a', { rows: sessionRows('a', 5) })
        net.add('b', { rows: sessionRows('b', 5) })
        net.add('c', { rows: sessionRows('c', 5) })
        net.link('a', 'b')
        net.link('b', 'a')
        net.link('b', 'c')
        net.link('c', 'a')
        for (let i = 0; i < 4; i += 1) await net.round()
        expect(ids(net.view('c', 'b')?.rows)).toHaveLength(5)
        net.resetStats()
        for (let i = 0; i < 3; i += 1) await net.round()
        // pulses only: each exchange is a few hundred bytes whatever the sessions
        expect(net.stats.bytesDown / net.stats.requests).toBeLessThan(1_000)
        expect(net.stats.bytesUp / net.stats.requests).toBeLessThan(1_000)
    })

    test('a host on an older build (no exchange) is read whole and its rows are not passed on', async () => {
        net = new CatalogNet()
        net.add('a')
        net.add('b')
        const old = net.add('old', { rows: sessionRows('old', 2) })
        old.catalog.answer = undefined // the exchange route answers 404 there
        net.link('a', 'b')
        net.link('b', 'old')
        await net.round()
        await net.round()
        expect(ids(net.view('b', 'old')?.rows)).toEqual(['old-s0000', 'old-s0001'])
        expect(net.view('a', 'old')).toBeUndefined()
        expect(JSON.stringify(net.macs.get('a')!.catalog.state())).not.toContain('old-s0000')
    })

    test('review 1 — another Mac at a host\'s address (its store lost): both sides get everything, no ghost of the old id', async () => {
        net = new CatalogNet()
        net.add('a', { rows: sessionRows('a', 60) })
        net.add('b', { rows: sessionRows('b', 5) })
        net.link('b', 'a')
        for (let i = 0; i < 3; i += 1) await net.round()
        const oldId = net.macs.get('a')!.catalog.macId
        net.restart('a', { lose: true })
        net.macs.get('a')!.rows = sessionRows('a', 60, 9)
        for (let i = 0; i < 4; i += 1) await net.round()
        expect(net.macs.get('a')!.catalog.macId).not.toBe(oldId)
        expect(net.view('b', 'a')?.rows).toHaveLength(60)
        expect(net.view('b', 'a')?.rows[0].lastLine).toContain('step 9')
        expect(net.view('a', 'b')?.rows).toHaveLength(5)
        expect(net.macs.get('b')!.catalog.state().hosts.filter((host) => host.name === 'a')).toHaveLength(1)
    })

    test('a Mac whose store was lost, listed by several Macs: none of them passes its old id on', async () => {
        net = new CatalogNet()
        const names = ['a', 'b', 'c', 'd']
        for (const name of names) net.add(name, { rows: sessionRows(name, 3) })
        for (const from of names) for (const to of names) if (from !== to) net.link(from, to)
        for (let i = 0; i < 3; i += 1) await net.round()
        const oldId = net.macs.get('a')!.catalog.macId!
        // the last to hear the old id is not the first to hear the new one
        net.macs.get('b')!.down = true
        await net.round()
        net.macs.get('b')!.down = false
        net.restart('a', { lose: true })
        for (let i = 0; i < 6; i += 1) await net.round()
        for (const viewer of ['b', 'c', 'd']) {
            expect(net.macs.get(viewer)!.catalog.state().hosts.map((host) => host.name).sort(), viewer).toEqual(names.filter((name) => name !== viewer))
            expect(net.view(viewer, 'a')?.rows, viewer).toHaveLength(3)
            net.restart(viewer)
        }
        for (let i = 0; i < 3; i += 1) await net.round()
        for (const viewer of ['b', 'c', 'd']) expect(net.snapshot(viewer), viewer).not.toContain(`"id":"${oldId}"`)
    })

    test('an entry that now leads to another Mac: the one it led to is still heard of through the others', async () => {
        net = new CatalogNet()
        for (const name of ['a', 'b', 'c', 'x']) net.add(name, { rows: sessionRows(name, 2) })
        net.link('b', 'a')
        net.link('b', 'c')
        net.link('c', 'a')
        for (let i = 0; i < 3; i += 1) await net.round()
        const entry = net.macs.get('b')!.hosts.find((host) => host.target === 'a')!
        // Settings › Remote hosts, edited: a Mac is shown under its entry's name
        entry.target = 'x'
        entry.name = 'x'
        for (let i = 0; i < 4; i += 1) await net.round()
        expect(net.view('b', 'x')?.rows).toHaveLength(2)
        expect(net.macs.get('b')!.catalog.state().hosts.find((host) => host.name === 'a' && host.passedOn)?.rows).toHaveLength(2)
    })

    test('an entry pointed at another Mac of the same name: the one it led to sleeps, and is still heard of through that one', async () => {
        net = new CatalogNet()
        net.extras = (mac) => (mac.name === 'x' ? { macName: () => 'a' } : {})
        for (const name of ['b', 'a', 'x']) net.add(name, { rows: sessionRows(name, 2) })
        net.link('b', 'a')
        net.link('x', 'a')
        for (let i = 0; i < 3; i += 1) await net.round()
        net.macs.get('a')!.down = true
        net.macs.get('b')!.hosts[0].target = 'x'
        for (let i = 0; i < 4; i += 1) await net.round()
        const { hosts } = net.macs.get('b')!.catalog.state()
        expect(ids(hosts.find((host) => !host.passedOn)?.rows)).toEqual(['x-s0000', 'x-s0001'])
        expect(ids(hosts.find((host) => host.passedOn)?.rows)).toEqual(['a-s0000', 'a-s0001'])
    })

    test('review 2 — a host removed here and learned again through another Mac comes back whole', async () => {
        net = new CatalogNet()
        net.add('a')
        net.add('b')
        net.add('c', { rows: sessionRows('c', 5) })
        net.link('a', 'b')
        net.link('a', 'c')
        net.link('b', 'c')
        for (let i = 0; i < 3; i += 1) await net.round()
        net.macs.get('a')!.hosts = net.macs.get('a')!.hosts.filter((host) => host.target !== 'c')
        for (let i = 0; i < 4; i += 1) await net.round()
        expect(net.view('a', 'c')).toMatchObject({ passedOn: true })
        expect(net.view('a', 'c')?.rows).toHaveLength(5)
        // and a Mac that reads A whole gets them too
        net.add('z')
        net.link('z', 'a')
        for (let i = 0; i < 3; i += 1) await net.round()
        expect(net.view('z', 'c')?.rows).toHaveLength(5)
    })

    test('a host removed here that still lists this Mac: it comes back whole, not only with what changes next', async () => {
        net = new CatalogNet()
        net.add('a', { rows: sessionRows('a', 1) })
        net.add('c', { rows: sessionRows('c', 5) })
        net.link('a', 'c')
        net.link('c', 'a')
        for (let i = 0; i < 3; i += 1) await net.round()
        net.macs.get('a')!.hosts = []
        for (let i = 0; i < 4; i += 1) await net.round()
        expect(net.view('a', 'c')).toMatchObject({ passedOn: true })
        expect(net.view('a', 'c')?.rows).toHaveLength(5)
        // asked for once, not at every exchange
        expect(net.wire.slice(-2).map((call) => call.asked.rows.length)).toEqual([0, 0])
    })

    test('this Mac\'s clock is set back an hour: its changes still go out', async () => {
        net = new CatalogNet()
        const a = net.add('a', { rows: sessionRows('a', 2) })
        net.add('b')
        net.link('b', 'a')
        for (let i = 0; i < 3; i += 1) await net.round()
        a.clockOffset = -3_600_000
        a.rows = sessionRows('a', 2).map((row) => ({ ...row, name: `renamed ${row.id}` }))
        for (let i = 0; i < 2; i += 1) await net.round()
        expect(net.view('b', 'a')?.rows.map((row) => row.name)).toEqual(['renamed a-s0000', 'renamed a-s0001'])
    })

    test('a quiet Mac whose clock is set back still saves its counter', async () => {
        net = new CatalogNet()
        const a = net.add('a', { rows: sessionRows('a', 2) })
        net.add('b')
        net.link('a', 'b')
        for (let i = 0; i < 3; i += 1) await net.round()
        const saved = (): number => JSON.parse(net.snapshot('a')).store.seq
        const before = saved()
        a.clockOffset = -3_600_000
        for (let i = 0; i < 10; i += 1) await net.round()
        expect(saved()).toBeGreaterThan(before)
    })

    test('a quiet Mac whose clock is set back is still reached: one that rests, and one heard of through another', async () => {
        net = new CatalogNet()
        const a = net.add('a', { rows: sessionRows('a', 2) })
        net.add('b')
        net.add('c')
        const resting = net.add('r', { rows: sessionRows('r', 1), visible: false })
        net.link('b', 'a')
        net.link('c', 'b')
        net.link('r', 'b')
        for (let i = 0; i < 3; i += 1) await net.round()
        a.clockOffset = -600_000
        resting.clockOffset = -3_600_000
        for (let i = 0; i < 10; i += 1) await net.round()
        expect(net.view('c', 'a')).toMatchObject({ passedOn: true, unreachable: false })
        for (let i = 0; i < 65; i += 1) await net.round()
        expect(net.view('b', 'r')).toMatchObject({ passedOn: true, unreachable: false })
        // one that is really gone is still told
        resting.down = true
        for (let i = 0; i < 70; i += 1) await net.round()
        expect(net.view('b', 'r')?.unreachable).toBe(true)
    })

    test('the app quits before it read a Mac whole that it learned again: it reads it whole when it starts', async () => {
        net = new CatalogNet()
        net.add('a')
        net.add('b')
        net.add('c', { rows: sessionRows('c', 5) })
        net.link('a', 'b')
        net.link('a', 'c')
        net.link('b', 'c')
        for (let i = 0; i < 3; i += 1) await net.round()
        net.macs.get('a')!.hosts = net.macs.get('a')!.hosts.filter((host) => host.target !== 'c')
        await net.round()
        net.restart('a')
        for (let i = 0; i < 4; i += 1) await net.round()
        expect(net.view('a', 'c')).toMatchObject({ passedOn: true })
        expect(net.view('a', 'c')?.rows).toHaveLength(5)
    })

    test('review 3 — a Mac that only receives pushes, off past the dropped «gone» marks, drops the ended session too', async () => {
        net = new CatalogNet()
        const o = net.add('o', { rows: sessionRows('o', 2) })
        const m = net.add('m')
        net.add('h')
        net.link('h', 'o')
        net.link('h', 'm')
        for (let i = 0; i < 3; i += 1) await net.round()
        expect(net.view('m', 'o')?.rows).toHaveLength(2)
        m.down = true
        o.rows = sessionRows('o', 1)
        for (let i = 0; i < 3; i += 1) await net.round()
        net.now += 8 * DAY
        for (let i = 0; i < 3; i += 1) await net.round()
        m.down = false
        for (let i = 0; i < 4; i += 1) await net.round()
        expect(ids(net.view('m', 'o')?.rows)).toEqual(['o-s0000'])
        net.add('z')
        net.link('z', 'm')
        for (let i = 0; i < 3; i += 1) await net.round()
        expect(ids(net.view('z', 'o')?.rows)).toEqual(['o-s0000'])
    })

    test('review 4 — a Mac whose counter went back (an old store restored) takes a new id and is seen again', async () => {
        net = new CatalogNet()
        const a = net.add('a', { rows: sessionRows('a', 3) })
        net.add('b')
        net.link('a', 'b')
        for (let i = 0; i < 3; i += 1) await net.round()
        const oldId = a.catalog.macId
        // a backup taken now; then a long while of work moves its counter well past the 1000 a restart jumps
        const backup = net.snapshot('a')
        for (let i = 0; i < 400; i += 1) {
            a.rows = sessionRows('a', 3, i)
            await net.round()
        }
        expect(JSON.parse(net.snapshot('a')).store.seq).toBeGreaterThan(JSON.parse(backup).store.seq + 1000)
        net.restart('a', { restore: backup })
        a.rows = sessionRows('a', 4, 3)
        for (let i = 0; i < 4; i += 1) await net.round()
        expect(a.catalog.macId).not.toBe(oldId)
        expect(net.view('b', 'a')?.rows).toHaveLength(4)
        expect(net.macs.get('b')!.catalog.state().hosts.filter((host) => host.name === 'a')).toHaveLength(1)
    })

    test('review 4b — two Macs with one id (a copied userData) part ways and each sees the other', async () => {
        net = new CatalogNet()
        const x = net.add('x', { rows: sessionRows('x', 2) })
        await net.round()
        const y = net.add('y', { rows: sessionRows('y', 3) })
        net.restart('y', { restore: net.snapshot('x') })
        expect(y.catalog.macId).toBe(x.catalog.macId)
        net.link('y', 'x')
        for (let i = 0; i < 5; i += 1) await net.round()
        expect(y.catalog.macId).not.toBe(x.catalog.macId)
        expect(ids(net.view('y', 'x')?.rows)).toEqual(['x-s0000', 'x-s0001'])
        expect(ids(net.view('x', 'y')?.rows)).toEqual(['y-s0000', 'y-s0001', 'y-s0002'])
    })

    test('review 5 — a Mac nobody looks at checks in, resting: not taken for gone; really gone after the resting limit', async () => {
        net = new CatalogNet()
        const a = net.add('a', { rows: sessionRows('a', 2), visible: false })
        net.add('b')
        net.link('a', 'b')
        for (let i = 0; i < 2; i += 1) await net.round()
        await a.catalog.retry() // the first contact
        for (let i = 0; i < 66; i += 1) {
            await net.round()
            expect(net.view('b', 'a')?.unreachable, `round ${i}`).toBe(false)
        }
        a.down = true
        let rounds = 0
        while (!net.view('b', 'a')?.unreachable && rounds < 100) {
            await net.round()
            rounds += 1
        }
        expect(rounds * 10).toBeLessThanOrEqual(11 * 60 + 10)
        expect(net.view('b', 'a')?.unreachable).toBe(true)
    })
})
