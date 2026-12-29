import { test, expect } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import type { HostCatalog } from '../../src/main/HostCatalog'
import { INBOX_READS_KEY, SharedInbox } from '../../src/main/SharedInbox'
import { readSharedItem, type SharedInbox as InboxItem } from '../../src/shared/sharedWork'
import { GroupSshNet } from './fixtures/group-ssh-net'
import { CatalogNet, sessionRows, sharedItems } from './fixtures/host-catalog-net'

/**
 * T1503 — a Remote hosts entry whose address the person changed is no longer the Mac that answered at the old one: taking
 * that Mac out of the group (decision 0035) leaves the entry, and nothing is told to the machine that is there now.
 */

test.describe('T1503 a member\'s entry', () => {
    let net: GroupSshNet
    test.beforeEach(async () => {
        net = new GroupSshNet()
        for (const name of ['Book', 'Office', 'Studio']) await net.add(name)
        for (const [from, to] of [['Book', 'Office'], ['Office', 'Book'], ['Book', 'Studio'], ['Studio', 'Book'], ['Office', 'Studio'], ['Studio', 'Office']]) net.own(from, to, { defaultCwd: '~/proj' })
        await net.round(3)
        expect(await net.macs.get('Book')!.group.confirm([net.id('Office'), net.id('Studio')])).toEqual({ ok: true })
        await net.round(3)
    })
    test.afterEach(async () => { await net.close() })
    const listed = (): string[] => net.macs.get('Book')!.hosts.list().map((host) => `${host.name}=${host.target}`).sort()
    const move = (target: string): void => {
        const { hosts } = net.macs.get('Book')!
        hosts.update(hosts.list().find((host) => host.name === 'Office')!.id, { target })
    }

    for (const when of ['at the next look', 'at once', 'and the app was started again']) {
        test(`its address was changed to a machine that does not answer (${when}): the entry stays when the old Mac is taken out`, async () => {
            test.setTimeout(90_000)
            const office = net.id('Office')
            const { group } = net.macs.get('Book')!
            move('linux-box')
            if (when === 'at the next look') await net.round(1)
            if (when === 'and the app was started again') net.net.restart('Book')
            expect(group.members()).toContain(office)
            expect(group.removePlan(office)).toMatchObject({ names: 0, off: true })
            expect(group.remove(office)).toEqual({ ok: true })
            await net.round(4)
            expect(listed()).toEqual(['Office=linux-box', 'Studio=Studio'])
            expect(net.macs.get('Book')!.hosts.list().find((host) => host.name === 'Office')!.defaultCwd).toBe('~/proj')
            // it has no way there from here, and hears from the other member
            expect(net.macs.get('Office')!.group.group).toBeNull()
            expect(net.macs.get('Studio')!.group.members()).toHaveLength(2)
        })
    }

    test('an entry that was not changed goes with its Mac, also when that Mac is off; one changed to the same Mac is found again', async () => {
        test.setTimeout(90_000)
        const { group } = net.macs.get('Book')!
        const studio = net.id('Studio')
        net.macs.get('Studio')!.sim.down = true
        await net.round(1)
        expect(group.remove(studio)).toEqual({ ok: true })
        await net.round(2)
        expect(listed()).toEqual(['Office=Office'])
        const { hosts } = net.macs.get('Book')!
        hosts.update(hosts.list()[0].id, { name: 'Desk' })
        await net.round(2)
        expect(group.view().macs!.find((mac) => mac.id === net.id('Office'))).toMatchObject({ name: 'Desk', off: null })
    })

    test('a store kept by the app before this one: its entry has the address the Mac was last asked at', async () => {
        test.setTimeout(90_000)
        const office = net.id('Office')
        const { group, sim } = net.macs.get('Book')!
        net.macs.get('Office')!.sim.down = true
        // written whole, as the app before this one wrote it: no address
        ;(net.catalog('Book') as unknown as { save(): void }).save()
        const file = path.join(sim.dir, 'store.json')
        const kept = JSON.parse(fs.readFileSync(file, 'utf8'))
        for (const peer of Object.values(kept.peers as Record<string, { target?: string }>)) delete peer.target
        net.net.restart('Book', { restore: JSON.stringify(kept) })
        await net.round(1)
        move('linux-box')
        expect(group.remove(office)).toEqual({ ok: true })
        await net.round(2)
        expect(listed()).toEqual(['Office=linux-box', 'Studio=Studio'])
    })
})

test.describe('T1503 what waits for a Mac whose address was changed', () => {
    const moved = async (names: string[], run: (net: CatalogNet, catalog: HostCatalog, item: InboxItem) => Promise<void>): Promise<void> => {
        const net = new CatalogNet()
        const exchange = net.exchange.bind(net)
        net.exchange = async (from, host, request) => exchange(from, { ...host, target: host.target.replace('-moved', '') }, request)
        const item = readSharedItem({ kind: 'inbox', id: 'req-00000001', rev: '0123456789abcdef', sessionId: 'Office-s0000', sessionName: 'lead', wants: 'login', text: 'Sign in', url: null, at: net.now, readAt: null }) as InboxItem
        net.add('Book')
        net.add('Office', { rows: sessionRows('Office', 2), items: [item] })
        net.add('Other', { rows: sessionRows('Other', 1) })
        for (const name of names) net.macs.get('Book')!.hosts.push({ target: name, hostId: `h-${name}`, name })
        await net.round()
        await net.round()
        try {
            await run(net, net.macs.get('Book')!.catalog as unknown as HostCatalog, item)
        } finally {
            net.close()
        }
    }
    const change = (net: CatalogNet, target: string, index = 0): void => {
        const { hosts } = net.macs.get('Book')!
        hosts[index] = { ...hosts[index], target }
    }

    for (const what of ['read', 'cleared'] as const) {
        test(`a request ${what} here while it was off is told when it answers at the new address, and to nobody else`, async () => {
            await moved(['Office'], async (net, catalog, item) => {
                const office = net.macs.get('Office')!
                const id = (office.catalog as unknown as HostCatalog).me.id
                if (what === 'cleared') {
                    office.items = [{ ...item, rev: 'fedcba9876543210', readAt: net.now }]
                    ;(office.catalog as unknown as HostCatalog).ownChanged()
                    await net.round()
                }
                const config = new Map<string, unknown>()
                const asked: string[] = []
                const inbox = new SharedInbox({
                    store: { get: (key: string) => config.get(key), set: (key: string, value: unknown) => void config.set(key, value) } as never,
                    copies: () => catalog.items('inbox').filter((entry) => !entry.own) as Array<{ owner: string; item: InboxItem }>, macs: () => catalog.otherMacs(), now: () => net.now,
                    ask: async (macId) => { asked.push(macId); return { ok: false, why: 'unreachable', message: 'off' } as never }
                })
                office.down = true
                await net.round()
                await net.round()
                expect(what === 'read' ? inbox.markRead(() => true) : inbox.clearRead(() => true) > 0).toBe(true)
                await inbox.tell()
                change(net, 'Office-moved')
                // the entry leads to nobody known: not a word for Office goes there
                expect(catalog.hostOf(id)).toMatchObject({ reachable: false })
                expect(catalog.hostsOf(id)).toEqual([])
                expect(catalog.reached()).toEqual([])
                expect(catalog.listedMacs()).toMatchObject([{ id: null, reachable: false }])
                await net.round()
                await inbox.tell()
                expect(config.get(INBOX_READS_KEY)).toHaveLength(1)
                expect(net.view('Book', 'Office')).toMatchObject({ unreachable: true })
                asked.length = 0
                office.down = false
                await net.round()
                await net.round()
                await inbox.tell()
                expect(asked).toEqual([id])
                expect(catalog.hostsOf(id).map((host) => host.target)).toEqual(['Office-moved'])
                expect(inbox.rows().filter((row) => !row.readAt)).toEqual([])
            })
        })
    }

    test('another Mac answers at the new address: the old one is forgotten then', async () => {
        await moved(['Office'], async (net, catalog) => {
            const id = (net.macs.get('Office')!.catalog as unknown as HostCatalog).me.id
            change(net, 'Other')
            expect(catalog.otherMacs()).toMatchObject([{ id, reachable: false }])
            await net.round()
            await net.round()
            expect(catalog.otherMacs().map((mac) => mac.name)).toEqual(['Other'])
        })
    })

    test('the first question to a changed address is one to a Mac never seen: a healthy Mac there keeps its id, and gets none of the other one\'s items', async () => {
        const net = new CatalogNet()
        let office = ''
        // Book is in a group with Office alone, which does not list Book: what is new for it goes with Book's own question
        net.extras = (sim) => (sim.name === 'Book' ? { group: { shares: (id) => id === office, members: () => ['mac-Book', office], mark: () => 'm' } } : {})
        const book = net.add('Book', { rows: sessionRows('Book', 1), items: sharedItems('Book', { crons: 1, items: 0 }) })
        const cat = (name: string): HostCatalog => net.macs.get(name)!.catalog as unknown as HostCatalog
        net.add('Office', { rows: sessionRows('Office', 1) })
        net.add('Other', { rows: sessionRows('Other', 1) })
        office = cat('Office').me.id
        const other = cat('Other').me.id
        book.hosts.push({ target: 'Office', hostId: 'h-1', name: 'Office' })
        try {
            for (let i = 0; i < 12; i++) await net.round()
            net.macs.get('Office')!.down = true
            await net.round()
            book.items = sharedItems('Book', { crons: 3, items: 2 }, 7)
            cat('Book').ownChanged()
            change(net, 'Other')
            net.wire.length = 0
            await net.round()
            const [{ to, asked }] = net.wire.filter((entry) => entry.from === 'Book')
            expect([to, asked.yourPulse, asked.since, asked.shared.items]).toEqual(['Other', 0, 0, []])
            await net.round()
            expect(cat('Other').me.id).toBe(other)
        } finally {
            net.close()
        }
    })

    test('two names of one Mac, one of them pointed at another Mac: the Mac the other name leads to is not forgotten', async () => {
        await moved(['Office'], async (net, catalog) => {
            const id = (net.macs.get('Office')!.catalog as unknown as HostCatalog).me.id
            net.macs.get('Book')!.hosts.push({ target: 'Office', hostId: 'h-again', name: 'Again' })
            await net.round()
            change(net, 'Other')
            net.macs.get('Office')!.down = true
            await net.round()
            expect(catalog.otherMacs().map((mac) => mac.name).sort()).toEqual(['Office', 'Other'])
            expect(catalog.hostsOf(id).map((host) => host.hostId)).toEqual(['h-again'])
        })
    })

    test('a Mac listed under two names, one of them changed: its sessions stay on the list', async () => {
        await moved(['Office'], async (net, catalog) => {
            const id = (net.macs.get('Office')!.catalog as unknown as HostCatalog).me.id
            net.macs.get('Book')!.hosts.push({ target: 'Office', hostId: 'h-again', name: 'Again' })
            await net.round()
            change(net, 'nobody')
            const shown = (): number | undefined => catalog.listedIds('h-again')?.size
            expect([shown(), catalog.hostOf(id)?.reachable, catalog.otherMacs()[0].reachable]).toEqual([2, true, true])
            await net.round()
            expect([shown(), catalog.hostOf(id)?.host.hostId, catalog.otherMacs()[0].reachable]).toEqual([2, 'h-again', true])
        })
    })
})
