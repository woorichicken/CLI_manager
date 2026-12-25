import { test, expect } from '@playwright/test'
import fs from 'fs'
import { createRequire } from 'module'
import path from 'path'
import type { CronView } from '../../src/shared/autocron'
import { HOST_CATALOG_TOMBSTONE_MS, readHostCatalogRows } from '../../src/shared/hostCatalog'
import { readSharedItem, readSharedKinds, SHARED_ITEMS_MAX, SHARED_KINDS, SHARED_TEXT_MAX, type SharedCron, type SharedItem } from '../../src/shared/sharedWork'
import type { Checklist, InboxRequest, LoopState } from '../../src/shared/types'
import type { HostCatalog } from '../../src/main/HostCatalog'
import { NoticeShare } from '../../src/main/NoticeShare'
import { typedFromHere, type NoticeStore } from '../../src/main/NoticeStore'
import { OwnerCalls } from '../../src/main/OwnerCalls'
import { maskSecretLines } from '../../src/main/maskSecrets'
import { checklistItemRev, checklistRev, cronRev, SHARED_ROWS_REFRESH_MS, SharedWorkRows, type SharedWorkSources } from '../../src/main/sharedWorkRows'
import { BASE_TIME, CatalogNet, sessionRows, sharedItems, type SimMac } from './fixtures/host-catalog-net'

/**
 * T880 — decision 0034 slice 1: one Mac's jobs, checklists, loops and inbox requests travel to the others as copies, in
 * the exchange of decision 0030. No Electron: real HostCatalogs, every call through JSON (fixtures/host-catalog-net.ts).
 */

const catalog = (mac: SimMac): HostCatalog => mac.catalog as unknown as HostCatalog
const jobs = (mac: SimMac): string[] => catalog(mac).items('cron').filter((entry) => !entry.own).map((entry) => `${entry.ownerName}:${entry.item.name}`).sort()
const sent = (net: CatalogNet, field: 'items' | 'rows'): any[] => net.wire.flatMap((call) => [call.asked, call.answered].flatMap((message) => (field === 'rows' ? message.rows : message.shared?.items) ?? []))
const renamed = (items: SharedItem[], id: string, name: string): SharedItem[] => items.map((item) => (item.id === id ? { ...(item as SharedCron), name } : item))

async function rounds(net: CatalogNet, count: number): Promise<void> {
    for (let i = 0; i < count; i += 1) await net.round()
}

test.describe('T880 copies between Macs', () => {
    let net: CatalogNet
    test.beforeEach(() => {
        net = new CatalogNet()
    })
    test.afterEach(() => net.close())

    /** A lists B, B lists C. */
    const chain = (options: { b34?: boolean } = {}): { a: SimMac; b: SimMac; c: SimMac } => {
        const a = net.add('a', { rows: sessionRows('a', 2) })
        const b = net.add('b', { rows: sessionRows('b', 2), before34: options.b34 })
        const c = net.add('c', { rows: sessionRows('c', 2), items: sharedItems('c', { crons: 2, items: 3 }) })
        net.link('a', 'b')
        net.link('b', 'c')
        return { a, b, c }
    }

    test('a job of C reaches A through B; a change sends that one item; a removed one leaves everywhere', async () => {
        const { a, b, c } = chain()
        await rounds(net, 4)
        expect(jobs(a)).toEqual(['c:c job 0 of the morning round', 'c:c job 1 of the morning round'])
        expect(jobs(b)).toHaveLength(2)
        expect(catalog(a).items('checklist-item')).toHaveLength(3)

        net.resetStats()
        await rounds(net, 2)
        expect(sent(net, 'items'), 'nothing changed: no item travels').toEqual([])

        c.items = renamed(c.items, 'c-job-0', 'renamed')
        net.resetStats()
        await rounds(net, 3)
        expect(sent(net, 'items').map((item) => [item.id, item.name])).toEqual([['c-job-0', 'renamed'], ['c-job-0', 'renamed']])
        expect(sent(net, 'rows')).toEqual([])
        expect(jobs(a)).toContain('c:renamed')

        c.items = c.items.filter((item) => item.id !== 'c-job-1')
        await rounds(net, 3)
        expect(jobs(a)).toEqual(['c:renamed'])
        expect(jobs(b)).toEqual(['c:renamed'])
    })

    test('a passed-on item about this Mac is not taken, and items are not sessions', async () => {
        const { a, c } = chain()
        await rounds(net, 4)
        const forged = { ...sharedItems('c', { crons: 1, items: 0 })[0], id: 'forged', owner: catalog(c).macId, version: 99_999 }
        catalog(c).answer({ mac: { id: 'mac-x', name: 'x' }, since: 0, macs: [{ id: 'mac-x', name: 'x', pulse: 1, answeredAt: net.now, purgedUpTo: 0 }], rows: [], shared: { kinds: SHARED_KINDS, holds: {}, owners: { [catalog(c).macId]: { upTo: 99_999, floor: 99_998 } }, items: [forged] } })
        expect(jobs(a)).toHaveLength(2)
        expect(catalog(c).items('cron').map((entry) => entry.item.id)).not.toContain('forged')
        expect(net.view('a', 'c')!.rows.map((row) => row.id).sort()).toEqual(['c-s0000', 'c-s0001'])
        expect(a.sent.at(-1)!.hosts.flatMap((host) => host.rows).every((row) => !row.id.includes('job'))).toBe(true)
    })

    test('an app from before 0034 is sent sessions only; once updated it gets the items, and no session is sent again', async () => {
        const { a, b } = chain({ b34: true })
        await rounds(net, 5)
        expect(net.wire.filter((call) => call.to === 'b').flatMap((call) => call.asked.shared.items)).toEqual([])
        expect(net.view('a', 'c')!.rows).toHaveLength(2)
        expect(jobs(a)).toEqual([])

        // the update: the store as that app left it, without an items' file
        fs.rmSync(path.join(b.dir, 'shared-items.json'), { force: true })
        b.before34 = false
        net.restart('b')
        net.resetStats()
        await rounds(net, 5)
        expect(jobs(a)).toHaveLength(2)
        expect(sent(net, 'rows'), 'the sessions were there already').toEqual([])
    })

    // Opt-in, the app before 0034 itself: esbuild <old checkout>/src/main/HostCatalog.ts --bundle --platform=node --format=cjs --outfile=<x>.cjs
    test('the older app itself between two new ones: sessions only, its update, and back again', async () => {
        test.skip(!process.env.SHARED_WORK_OLD_SRC, 'opt-in: SHARED_WORK_OLD_SRC=<bundle of the older HostCatalog>')
        const older = (createRequire(__filename)(process.env.SHARED_WORK_OLD_SRC!) as { HostCatalog: typeof HostCatalog }).HostCatalog
        const { a, b, c } = chain()
        b.source = older
        net.restart('b', { lose: true })
        await rounds(net, 6)
        expect(net.view('a', 'c')!.rows.map((row) => row.id).sort()).toEqual(['c-s0000', 'c-s0001'])
        expect(jobs(a)).toEqual([])
        b.source = undefined
        net.restart('b')
        await rounds(net, 6)
        expect(jobs(a)).toHaveLength(2)
        // back to the older app for a while; C removes a job meanwhile
        b.source = older
        net.restart('b')
        await rounds(net, 4)
        c.items = c.items.filter((item) => item.id !== 'c-job-1')
        await rounds(net, 4)
        b.source = undefined
        net.restart('b')
        await rounds(net, 6)
        expect(jobs(a)).toEqual(['c:c job 0 of the morning round'])
        expect(net.view('a', 'c')!.rows).toHaveLength(2)
    })

    test('why items travel in a field of their own: an older app reads any row by its id and name', () => {
        expect(readHostCatalogRows(sharedItems('c', { crons: 1, items: 2 })).map((row) => row.name)).toEqual(['c job 0 of the morning round'])
    })

    test('Macs that all list each other: an item travels from its owner to each Mac once, not from everyone to everyone', async () => {
        const names = ['m0', 'm1', 'm2', 'm3', 'm4']
        for (const name of names) net.add(name, { items: sharedItems(name, { crons: 1, items: 0 }) })
        for (const from of names) for (const to of names) if (from !== to) net.link(from, to)
        await rounds(net, 4)
        for (const name of names) expect(jobs(net.macs.get(name)!), name).toHaveLength(4)
        const one = net.macs.get('m1')!
        one.items = renamed(one.items, 'm1-job-0', 'renamed')
        net.resetStats()
        await rounds(net, 3)
        expect(sent(net, 'items')).toHaveLength(4)

        // m1 stops; what it changed just before reaches a Mac that had not asked it again, through one that had
        one.items = renamed(one.items, 'm1-job-0', 'last words')
        catalog(one).ownChanged()
        await catalog(net.macs.get('m2')!).readNow('h-m1')
        one.down = true
        await rounds(net, 3)
        for (const name of ['m0', 'm3', 'm4']) expect(jobs(net.macs.get(name)!), name).toContain('m1:last words')
    })

    test('a Mac that lists one hub, and the hub that lists nobody: both ways, and between two that never meet', async () => {
        net.add('hub', { items: sharedItems('hub', { crons: 1, items: 0 }) })
        const [x, y] = ['x', 'y'].map((name) => net.add(name, { items: sharedItems(name, { crons: 1, items: 0 }) }))
        net.link('x', 'hub')
        net.link('y', 'hub')
        await rounds(net, 4)
        expect(jobs(net.macs.get('hub')!)).toHaveLength(2)
        expect(jobs(x)).toEqual(['hub:hub job 0 of the morning round', 'y:y job 0 of the morning round'])
        y.items = []
        await rounds(net, 3)
        expect(jobs(x)).toEqual(['hub:hub job 0 of the morning round'])
        net.resetStats()
        await rounds(net, 2)
        expect(sent(net, 'items')).toEqual([])
    })

    test('a kind learned later is asked for whole, from a file written before it was known', async () => {
        const { a } = chain()
        await rounds(net, 4)
        const file = path.join(a.dir, 'shared-items.json')
        const kept = JSON.parse(fs.readFileSync(file, 'utf8'))
        fs.writeFileSync(file, JSON.stringify({ ...kept, kinds: ['cron'], items: kept.items.filter((item: any) => item.kind === 'cron') }))
        net.restart('a')
        expect(catalog(a).items('checklist-item')).toHaveLength(0)
        await rounds(net, 3)
        expect(catalog(a).items('checklist-item')).toHaveLength(3)
    })

    test('a restart asks for changes only; items kept in a file of their own (0600), not written while only sessions change', async () => {
        const { a, c } = chain()
        await rounds(net, 4)
        const file = path.join(a.dir, 'shared-items.json')
        expect(fs.statSync(file).mode & 0o777).toBe(0o600)
        const before = fs.statSync(file).mtimeMs
        c.rows = sessionRows('c', 2, 1)
        await rounds(net, 3)
        expect(fs.statSync(file).mtimeMs).toBe(before)
        expect(fs.readFileSync(path.join(a.dir, 'store.json'), 'utf8')).not.toContain('morning round')

        net.restart('a')
        expect(jobs(a), 'shown from disk before anyone answers').toHaveLength(2)
        net.resetStats()
        await rounds(net, 3)
        expect(sent(net, 'items')).toEqual([])
    })

    test('an older app ran in between and a job was removed then: its copy does not live on', async () => {
        const { a, c } = chain()
        await rounds(net, 4)
        expect(jobs(a)).toHaveLength(2)
        // an older app removes files it does not know from the folder
        fs.rmSync(path.join(c.dir, 'shared-items.json'))
        c.items = c.items.filter((item) => item.id !== 'c-job-1')
        net.restart('c')
        await rounds(net, 5)
        expect(jobs(a)).toEqual(['c:c job 0 of the morning round'])
        expect(net.view('a', 'c')!.rows).toHaveLength(2)
    })

    test('the app died after writing the items and before the rows: what it had received is still passed on', async () => {
        const { a, b, c } = chain()
        await rounds(net, 4)
        const old = net.snapshot('b')
        c.items = renamed(c.items, 'c-job-0', 'renamed')
        catalog(b).ownChanged()
        await catalog(b).readNow('h-c')
        net.restart('b', { restore: old })
        await rounds(net, 3)
        expect(jobs(a)).toContain('c:renamed')
    })

    test('«gone» marks of items are dropped after seven days, and an old copy does not bring one back', async () => {
        const { a, c } = chain()
        await rounds(net, 4)
        const owner = catalog(c).macId
        const { items: before } = catalog(a).answer({ mac: { id: 'mac-late', name: 'late' }, since: 0, macs: [], rows: [], shared: { kinds: SHARED_KINDS, holds: { [owner]: 0 } } }).shared
        expect(before.map((item) => item.id)).toContain('c-job-1')
        c.items = c.items.filter((item) => item.id !== 'c-job-1')
        await rounds(net, 3)
        await net.round(HOST_CATALOG_TOMBSTONE_MS + 60_000)
        await rounds(net, 3)
        expect(fs.readFileSync(path.join(c.dir, 'shared-items.json'), 'utf8')).not.toContain('c-job-1')
        catalog(a).answer({ mac: { id: 'mac-late', name: 'late' }, since: 0, macs: [{ id: 'mac-late', name: 'late', pulse: 1, answeredAt: net.now, purgedUpTo: 0 }], rows: [], shared: { kinds: SHARED_KINDS, holds: {}, owners: { [owner]: { upTo: 1_000_000, floor: 0 } }, items: before } })
        expect(jobs(a)).toEqual(['c:c job 0 of the morning round'])
    })

    test('readNow brings an owner\'s edit at once, though it listed its items a moment ago', async () => {
        const { b, c } = chain()
        await rounds(net, 3)
        c.items = renamed(c.items, 'c-job-0', 'renamed')
        catalog(c).ownChanged()
        expect(await catalog(b).readNow('h-c')).toBe(true)
        expect(jobs(b)).toContain('c:renamed')
        expect(catalog(b).hostOf(catalog(c).macId)).toMatchObject({ host: { hostId: 'h-c' }, reachable: true })
        expect(catalog(b).hostOf('mac-nobody')).toBeNull()
    })

    test('an entry pointed at another Mac: an edit for the first one is not sent there while nobody has answered yet', async () => {
        const a = net.add('a')
        for (const name of ['b', 'c']) net.add(name, { items: sharedItems(name, { crons: 1, items: 0 }) })
        net.link('a', 'b')
        await rounds(net, 3)
        const idOf = (name: string): string => catalog(net.macs.get(name)!).macId
        const sentTo: string[] = []
        const calls = new OwnerCalls({
            hostOf: (macId) => catalog(a).hostOf(macId), nameOf: (macId) => catalog(a).nameOf(macId), apiOn: () => true, readAgain: async () => true,
            call: async (host) => { sentTo.push(host.target); return { status: 201, body: Buffer.from('{}') } }
        })
        const make = (name: string) => calls.ask(idOf(name), { method: 'POST', path: '/v1/crons', body: { name: 'new' } })
        expect(await make('b')).toMatchObject({ ok: true })
        expect(sentTo.splice(0)).toEqual(['b'])

        const [entry] = a.hosts
        a.hosts = [{ ...entry, target: 'c' }]
        net.resetStats()
        expect(await make('b')).toMatchObject({ ok: false, why: 'unreachable', message: expect.stringContaining('nothing was changed') })
        expect(sentTo).toEqual([])
        expect(catalog(a).listedMacs(), 'nor a notice').toMatchObject([{ id: null, reachable: false }])
        expect(catalog(a).otherMacs()).toMatchObject([{ id: idOf('b'), reachable: false }])
        expect(net.stats.requests, 'and nothing more is asked for it').toBe(0)

        // the same Mac under a second entry is still asked there
        a.hosts = [{ ...entry, target: 'c' }, { ...entry, hostId: 'h-second' }]
        await catalog(a).readNow('h-second')
        expect(await make('b')).toMatchObject({ ok: true })
        expect(sentTo.splice(0)).toEqual(['b'])

        await rounds(net, 2)
        expect(await make('c')).toMatchObject({ ok: true })
        expect(sentTo.splice(0)).toEqual(['c'])
        // put back before it was asked again: it is the Mac that answered there
        a.hosts = [{ ...entry, target: 'b' }]
        await rounds(net, 1)
        a.hosts = [{ ...entry, target: 'c' }]
        a.hosts = [{ ...entry, target: 'b' }]
        expect(await make('b')).toMatchObject({ ok: true })
        expect(sentTo.splice(0)).toEqual(['b'])
        // a start does not have to hear from it first
        net.restart('a')
        expect(await make('b')).toMatchObject({ ok: true })
    })

    test('an entry pointed at another Mac: a session at the new address is not said to run on the first one', async () => {
        const a = net.add('a')
        for (const name of ['b', 'c']) net.add(name)
        net.link('a', 'b')
        await rounds(net, 3)
        const runningAt = (host: string) => catalog(a).macRunning({ host, via: 'daemon' })
        expect(runningAt('b')).toBe(catalog(net.macs.get('b')!).macId)

        a.hosts = [{ ...a.hosts[0], target: 'c' }]
        expect(runningAt('c'), 'nobody has answered there yet').toBeUndefined()
        await rounds(net, 2)
        expect(runningAt('c')).toBe(catalog(net.macs.get('c')!).macId)
    })

    test('the same Mac at a new address: when it answers there the windows are told it can be asked again, once', async () => {
        const a = net.add('a')
        const b = net.add('b', { items: sharedItems('b', { crons: 1, items: 0 }) })
        net.link('a', 'b')
        const [exchange, macOf] = [net.exchange.bind(net), net.macOf.bind(net)]
        const known = (target: string): string => target.replace('.local', '')
        net.exchange = (from, host, request) => exchange(from, { ...host, target: known(host.target) }, request)
        net.macOf = (target) => macOf(known(target))
        await rounds(net, 3)
        const stands = () => catalog(a).otherMacs().map((mac) => [mac.id, mac.reachable])
        expect(stands()).toEqual([[catalog(b).macId, true]])

        a.hosts = [{ ...a.hosts[0], target: 'b.local' }]
        const told = () => a.itemsTold + a.sent.length
        const before = told()
        catalog(a).emit()
        expect(stands()).toEqual([[catalog(b).macId, false]])
        const away = told()
        expect(away).toBeGreaterThan(before)
        await net.round()
        expect(stands()).toEqual([[catalog(b).macId, true]])
        expect(told(), 'nothing of its rows or items changed, and still they are told').toBe(away + 1)
        await rounds(net, 3)
        expect(told()).toBe(away + 1)
    })

    test('an entry pointed at a Mac on an app too old to say who it is: a notice for its sessions is typed from here, and the first Mac is gone', async () => {
        const a = net.add('a')
        for (const name of ['b', 'c']) net.add(name, { rows: sessionRows(name, 2), items: sharedItems(name, { crons: 1, items: 0 }) })
        const c = net.macs.get('c')!
        const updated = c.catalog.answer
        net.link('a', 'b')
        await rounds(net, 3)
        expect(jobs(a)).toEqual(['b:b job 0 of the morning round'])

        c.catalog.answer = undefined
        a.hosts = [{ ...a.hosts[0], target: 'c' }]
        await rounds(net, 1)
        expect(catalog(a).listedMacs()).toMatchObject([{ id: null, targets: ['c'], reachable: true, current: false }])
        const share = new NoticeShare({ store: {} as NoticeStore, me: () => ({ id: catalog(a).macId, name: 'a' }), macs: () => catalog(a).listedMacs(), call: async () => ({ status: 404, body: Buffer.from('{}') }) })
        expect(typedFromHere({ macs: 'all' }, { id: 'c-s0000', name: '', workspaceName: '', agent: true, runsOn: 'c' }, share.macs())).toBe(true)
        // five minutes on: not one more Mac in the list, that cannot be reached
        await rounds(net, 30)
        expect(catalog(a).state().hosts.map((host) => [host.hostId, host.unreachable, host.rows.map((row) => row.id)])).toEqual([['h-b', false, ['c-s0000', 'c-s0001']]])
        expect(catalog(a).otherMacs()).toEqual([])
        expect(jobs(a)).toEqual([])

        c.catalog.answer = updated
        await rounds(net, 2)
        expect(catalog(a).listedMacs()).toMatchObject([{ id: catalog(c).macId, reachable: true, current: true }])
        expect(jobs(a)).toEqual(['c:c job 0 of the morning round'])
    })

    test('looking whether the windows are to be told reads the list of hosts once: it is in the settings file', async () => {
        const { a } = chain()
        await rounds(net, 3)
        let { hosts } = a
        let reads = 0
        Object.defineProperty(a, 'hosts', { get: () => { reads += 1; return hosts }, set: (next) => { hosts = next } })
        catalog(a).emit()
        expect(reads).toBe(1)
        hosts = [{ ...hosts[0], target: 'c' }]
        reads = 0
        catalog(a).emit()
        expect(reads, 'also when its address was changed').toBe(1)
    })

    test('pushed against what this Mac held before it lost it: not taken as whole, and all of it comes', async () => {
        for (const loses of ['items', 'store'] as const) {
            net.close()
            net = new CatalogNet()
            // B lists both: A hears of C only from what B pushes
            const a = net.add('a')
            const b = net.add('b')
            const c = net.add('c', { items: sharedItems('c', { crons: 5, items: 0 }) })
            net.link('b', 'a')
            net.link('b', 'c')
            await rounds(net, 4)
            expect(jobs(a), loses).toHaveLength(5)
            if (loses === 'items') fs.rmSync(path.join(a.dir, 'shared-items.json'))
            net.restart('a', { lose: loses === 'store' })
            c.items = renamed(c.items, 'c-job-0', 'renamed')
            catalog(c).ownChanged()
            // B has the edit before it hears that A holds nothing any more
            await catalog(b).readNow('h-c')
            await rounds(net, 6)
            expect(jobs(a), loses).toHaveLength(5)
            expect(jobs(a), loses).toContain('c:renamed')
        }
    })

    test('a Mac not heard of for a month comes back with all its items', async () => {
        const { a, b, c } = chain()
        await rounds(net, 4)
        c.down = true
        await net.round(31 * 86_400_000)
        await rounds(net, 2)
        expect(jobs(b)).toEqual([])
        c.down = false
        await rounds(net, 6)
        expect(jobs(b)).toHaveLength(2)
        expect(jobs(a)).toHaveLength(2)
    })

    test('at the limit: one that falls out and returns is not lost to the others', async () => {
        const { b, c } = chain()
        const full = sharedItems('c', { crons: SHARED_ITEMS_MAX, items: 0 })
        c.items = full
        await rounds(net, 4)
        expect(jobs(b)).toHaveLength(SHARED_ITEMS_MAX)
        c.items = [...full.slice(0, -1), { ...(full[0] as SharedCron), id: 'c-extra' }]
        await rounds(net, 1)
        c.items = full
        await rounds(net, 4)
        expect(jobs(b)).toHaveLength(SHARED_ITEMS_MAX)
        expect(catalog(b).items('cron').map((entry) => entry.item.id)).toContain(full.at(-1)!.id)
    })

    test('a mark nobody could have reached does not shut an owner out', async () => {
        for (const upTo of [Number.MAX_SAFE_INTEGER, 5_000_000]) {
            net.close()
            net = new CatalogNet()
            const { a, b, c } = chain()
            await rounds(net, 4)
            const forged = { shared: { kinds: SHARED_KINDS, holds: {}, owners: { [catalog(c).macId]: { after: 0, upTo, floor: upTo } }, items: [] } }
            catalog(b).answer({ mac: { id: 'mac-late', name: 'late' }, since: 0, macs: [], rows: [], ...forged })
            await rounds(net, 8)
            expect(jobs(b), String(upTo)).toHaveLength(2)
            expect(jobs(a), String(upTo)).toHaveLength(2)
        }
    })

    test('items that cannot be listed do not hold back the sessions', async () => {
        const { b, c } = chain()
        await rounds(net, 3)
        Object.defineProperty(c, 'items', { get: () => { throw new Error('a damaged config') } })
        c.rows = sessionRows('c', 5)
        await rounds(net, 3)
        expect(net.view('b', 'c')!.rows).toHaveLength(5)
        expect(jobs(b), 'the last known ones stay').toHaveLength(2)
    })

    test('killed while another host hangs: a job made and pushed just before does not live on', async () => {
        const a = net.add('a')
        const [kept, made] = sharedItems('b', { crons: 2, items: 0 })
        const b = net.add('b', { items: [kept] })
        net.add('c')
        net.link('b', 'a')
        net.link('b', 'c')
        await rounds(net, 3)
        const exchange = net.exchange.bind(net)
        net.exchange = (from, host, request) => (host.target === 'c' ? new Promise(() => undefined) : exchange(from, host, request))
        b.items = [kept, made]
        catalog(b).ownChanged()
        net.now += 10_000
        void b.catalog.tick()
        await expect.poll(() => jobs(a)).toHaveLength(2)
        net.exchange = exchange
        b.items = [kept]
        net.start(b)
        await rounds(net, 4)
        expect(jobs(a)).toEqual(['b:b job 0 of the morning round'])
    })

    test('an owner back on an older app: its copies go, and it is not asked to change anything', async () => {
        const { b, c } = chain()
        await rounds(net, 3)
        expect(jobs(b)).toHaveLength(2)
        c.before34 = true
        net.restart('c')
        await rounds(net, 3)
        expect(jobs(b)).toEqual([])
        expect(net.view('b', 'c')!.rows).toHaveLength(2)
        expect(catalog(b).hostOf(catalog(c).macId)).toMatchObject({ older: true })
    })

    test('a clock more than a day ahead: its items are not sent again and again', async () => {
        const b = net.add('b')
        net.add('c', { items: sharedItems('c', { crons: 20, items: 0 }), clockOffset: 30 * 3_600_000 })
        net.link('b', 'c')
        await rounds(net, 3)
        net.resetStats()
        await rounds(net, 3)
        expect(sent(net, 'items')).toEqual([])
        expect(jobs(b)).toEqual([])
    })
})

test.describe('T880 what a copy holds', () => {
    const mask = (text: string): string => maskSecretLines(text.split('\n'), { joinLines: false, homeDir: '/Users/someone', username: 'someone' }).lines.join('\n')
    const job = (more: Partial<CronView> = {}): CronView => ({
        id: 'job-1', name: 'Morning', enabled: true, schedule: '0 8 * * *', mode: 'new', agent: 'claude', cwd: '/Users/someone/work/brand', prompt: 'write the list',
        missed: { policy: 'once', withinMinutes: 360 }, createdAt: 1, updatedAt: 1, createdBy: 'app', nextRunAt: 10, lastRun: null, ...more
    })
    const list = (more: Partial<Checklist> = {}): Checklist => ({
        id: 'list-1', title: 'Plan', items: [{ id: 'i1', text: 'first', createdAt: 1 }, { id: 'i2', text: 'second', createdAt: 1, assignee: { kind: 'session', id: 's1' } }],
        createdAt: 1, updatedAt: 1, client: 'clim', workspaceId: 'w1', ...more
    })
    const sources = (more: Partial<SharedWorkSources> = {}): SharedWorkSources => ({
        crons: () => [], checklists: () => [], loops: () => ({ projects: [], sessions: [] }), loopRunning: () => false, inbox: () => [],
        names: () => ({ workspaces: new Map([['w1', 'Brand']]), sessions: new Map([['s1', 'Lead']]) }), mask, homeDir: '/Users/someone', ...more
    })

    test('long and secret texts are cut and masked and say so; no path leaves', () => {
        // built at run time: the secret scan reads test files too
        const key = ['sk', 'ant', 'a'.repeat(30)].join('-')
        const [row] = new SharedWorkRows(sources({ crons: () => [job({ prompt: `use ${key}\nthen ${'x'.repeat(2000)}`, lastRun: { id: 'r', cronId: 'job-1', plannedAt: 1, at: 2, trigger: 'manual', status: 'failed', missedCount: 0, note: 'no folder /Users/someone/work' } })] })).rows(1) as SharedCron[]
        expect(JSON.stringify(row)).not.toContain(key)
        expect(JSON.stringify(row)).not.toContain('/Users/someone')
        expect(row.prompt.length).toBe(SHARED_TEXT_MAX)
        expect(row).toMatchObject({ cut: true, folder: 'brand', runs: 'claude', lastRun: { status: 'failed', note: 'no folder ~/work' } })

        const link = (url: string): SharedItem => new SharedWorkRows(sources({ inbox: () => [{ id: 'q1', sessionId: 's1', kind: 'login', text: 'sign in', url, at: 5, createdAt: 5, client: 'c' } as InboxRequest] })).rows(1)[0]
        expect(link('https://example.com/login')).toMatchObject({ url: 'https://example.com/login', sessionName: 'Lead', wants: 'login' })
        expect(link('https://example.com/login')).not.toHaveProperty('cut')
        expect(link(`https://example.com/?token=${'z'.repeat(24)}`)).toMatchObject({ url: null, cut: true })
    })

    test('a text here that is not the whole one says so: line breaks, a run\'s note; the home folder is not named', () => {
        const row = (more: Partial<CronView>): SharedCron => new SharedWorkRows(sources({ crons: () => [job(more)] })).rows(1)[0] as SharedCron
        const run = { id: 'r', cronId: 'job-1', plannedAt: 1, at: 2, trigger: 'manual', status: 'failed', missedCount: 0 } as const
        expect(row({})).not.toHaveProperty('cut')
        expect(row({ prompt: 'one\ntwo' })).toMatchObject({ prompt: 'one two', cut: true })
        expect(row({ lastRun: { ...run, note: 'n'.repeat(900) } })).toMatchObject({ cut: true })
        expect(row({ cwd: '/Users/someone' }).folder).toBe('~')
        // built at run time: the secret scan reads test files too
        const value = ['hunter', '2'.repeat(12)].join('')
        expect(JSON.stringify(row({ prompt: `password:\n${value}` }))).not.toContain(value)
        // a secret that the cut goes through does not leave its first half
        const key = ['sk', 'ant', 'a'.repeat(40)].join('-')
        expect(row({ prompt: `${'x '.repeat(SHARED_TEXT_MAX / 2 - 6)}${key}` }).prompt).not.toContain('sk-ant-aa')
        // what one Mac read, the next reads the same: it does not travel again
        const cutAtSpace = row({ prompt: `${'y'.repeat(SHARED_TEXT_MAX - 1)} ${'z'.repeat(50)}` })
        expect(readSharedItem(JSON.parse(JSON.stringify(cutAtSpace)), mask)).toEqual(cutAtSpace)
    })

    test('a long text costs no time: 1 MB is read at once', () => {
        const long = 'a-'.repeat(500_000) + ' token'
        const started = performance.now()
        const [row] = new SharedWorkRows(sources({ crons: () => [job({ prompt: long })] })).rows(1) as SharedCron[]
        readSharedItem({ ...row, prompt: long }, mask)
        expect(performance.now() - started).toBeLessThan(1000)
    })

    test('checklists: the project and people by name, items numbered, open lists before finished ones', () => {
        const done = list({ id: 'list-0', title: 'Old', items: [{ id: 'd1', text: 'x', createdAt: 1, doneAt: 9 }] })
        const rows = new SharedWorkRows(sources({ checklists: () => [done, list()] })).rows(1)
        expect(rows.map((row) => row.id)).toEqual(['list-1', 'i1', 'i2', 'list-0', 'd1'])
        expect(rows[0]).toMatchObject({ kind: 'checklist', project: 'Brand' })
        expect(rows[2]).toMatchObject({ n: 2, status: 'planned', assignee: { kind: 'session', id: 's1', name: 'Lead' } })
    })

    test('sources are read again only after a change or a minute, and one Mac shares at most the limit', () => {
        let reads = 0
        const many = list({ items: Array.from({ length: 3000 }, (_, i) => ({ id: `m${i}`, text: `t${i}`, createdAt: 1 })) })
        const rows = new SharedWorkRows(sources({ crons: () => [job()], checklists: () => { reads += 1; return [many] }, loops: (): LoopState => ({ projects: [], sessions: [] }) }))
        const first = rows.rows(1000)
        expect(first).toHaveLength(SHARED_ITEMS_MAX)
        expect(first[0].kind, 'jobs are never the ones cut off').toBe('cron')
        rows.rows(2000)
        rows.changed('cron')
        rows.rows(3000)
        expect(reads).toBe(1)
        rows.changed('checklist')
        rows.rows(4000)
        expect(reads).toBe(2)
        rows.rows(4000 + SHARED_ROWS_REFRESH_MS)
        expect(reads).toBe(3)
    })

    test('rev moves with what a person edits, not with what the app notes', () => {
        const base = job()
        expect(cronRev({ ...base, updatedAt: 99, stoppedReason: 'x', failuresCountFrom: 5 })).toBe(cronRev(base))
        for (const edit of [{ name: 'n' }, { enabled: false }, { schedule: '1 8 * * *' }, { prompt: 'p' }, { cwd: '/x' }, { missed: { policy: 'skip', withinMinutes: 360 } }] as Partial<CronView>[]) {
            expect(cronRev({ ...base, ...edit }), JSON.stringify(edit)).not.toBe(cronRev(base))
        }
        const item = { id: 'i', text: 't', createdAt: 1, ask: { id: 'a', text: 'q', replies: [], at: 1 }, answer: { id: 'b', text: 'yes', at: 2, client: 'c' } }
        expect(checklistItemRev({ ...item, updatedAt: 7, answer: { ...item.answer, wake: { status: 'typed', at: 3 } } })).toBe(checklistItemRev(item))
        expect(checklistItemRev({ ...item, doneAt: 5 })).not.toBe(checklistItemRev(item))
        expect(checklistItemRev({ ...item, answer: { ...item.answer, id: 'c' } })).not.toBe(checklistItemRev(item))
        expect(checklistRev(list({ items: list().items.map((entry) => ({ ...entry, text: 'other', doneAt: 5 })) })), 'an item has its own').toBe(checklistRev(list()))
        expect(checklistRev(list({ items: [] })), 'removing a list removes what is on it').not.toBe(checklistRev(list()))
        expect(checklistRev(list({ due: '2026-12-31' }))).not.toBe(checklistRev(list()))
    })

    test('what arrives is read field by field: bad items are left out, unknown kinds and wild values too', () => {
        const good = sharedItems('c', { crons: 1, items: 1 })
        for (const item of good) expect(readSharedItem(JSON.parse(JSON.stringify(item)))).toEqual(item)
        const [cron] = good as SharedCron[]
        for (const bad of [null, 'x', {}, { ...cron, kind: 'shell' }, { ...cron, kind: 'constructor' }, { ...cron, id: '../x' }, { ...cron, id: 'a\nb' }, { ...cron, rev: 'zz' }, { ...cron, name: '  ' }, { ...cron, schedule: 5 }]) {
            expect(readSharedItem(bad), JSON.stringify(bad)).toBeNull()
        }
        expect(readSharedItem({ ...cron, name: 'a\u0007\n b', lastRun: 'x', nextRunAt: 'soon', extra: 1, runs: { a: 1 } })).toMatchObject({ name: 'a b', lastRun: null, nextRunAt: null, runs: '' })
        expect(readSharedItem({ ...cron, extra: 1 })).not.toHaveProperty('extra')
        expect(readSharedKinds(['cron', 'later-kind', 3])).toEqual(['cron'])
        expect(readSharedKinds('cron')).toEqual([])
    })
})
