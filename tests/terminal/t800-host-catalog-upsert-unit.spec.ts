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
        // and d itself: told it is behind the dropped marks, a whole read from a current Mac drops its stale row
        const told = d.merge(a.delta(0, 'mac-d'), 'mac-a', BASE_TIME + 8 * DAY, { full: true })
        expect(told.behind).toContain('mac-c')
        expect(ids(d.liveRows('mac-c'))).toEqual(['c-s0000'])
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
})
