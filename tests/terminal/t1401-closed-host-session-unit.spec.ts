import { test, expect } from '@playwright/test'
import type { HostCatalog } from '../../src/main/HostCatalog'
import { HostSessions, readHostSessionsSettings } from '../../src/main/HostSessions'
import type { PtyDaemonTerminalInfo } from '../../src/main/ptyDaemon/protocol'
import { catalogOnlyRows, readHostCatalogRows } from '../../src/shared/hostCatalog'
import type { TerminalSession, Workspace } from '../../src/shared/types'
import { CatalogNet, sessionRows, type SimMac } from './fixtures/host-catalog-net'

/** T1401 — a session of another Mac that was closed here does not come back: as a list row when its shell ends there, or as a session when that Mac is listed under two names. */

const MINI = { target: 'mini', hostId: 'h', name: 'Mini' }
const pty = (id: string): PtyDaemonTerminalInfo => ({ id, pid: 1, cols: 80, rows: 24, exited: null, gen: 'g', hostOwn: true, meta: { name: id } }) as PtyDaemonTerminalInfo

function world() {
    const data: Record<string, unknown> = { workspaces: [{ id: 'w', name: 'w', path: '/', sessions: [] }] }
    const store = { get: (key: string) => data[key], set: (key: string, value: unknown) => void (data[key] = JSON.parse(JSON.stringify(value))) }
    const sessions = (): TerminalSession[] => (data.workspaces as Workspace[])[0].sessions
    const setSessions = (next: TerminalSession[]): void => void (data.workspaces = [{ ...(data.workspaces as Workspace[])[0], sessions: next }])
    let live: PtyDaemonTerminalInfo[] = []
    let listed: string[] | null = null
    const make = (): HostSessions => new HostSessions({
        store,
        hosts: () => [MINI],
        list: async () => live,
        listed: () => (listed ? new Set(listed) : null),
        open: async (info) => setSessions([...sessions(), { id: info.id, name: info.id, remote: { host: 'mini', via: 'daemon', hostOwned: true } } as TerminalSession]),
        close: (id) => setSessions(sessions().filter((session) => session.id !== id))
    } as ConstructorParameters<typeof HostSessions>[0])
    let looker = make()
    const closedHere = (): string[] => (looker as Partial<HostSessions>).closedHere?.('mini') ?? looker.settings().dismissed.mini ?? []
    return {
        /** What runs in that Mac's daemon, and what its app lists; null: its list was not read. */
        look: async (running: string[], lists: string[] | null) => {
            live = running.map(pty)
            listed = lists
            await looker.tick()
        },
        closeHere: (id: string) => {
            looker.noteForgotten(sessions().find((session) => session.id === id))
            setSessions(sessions().filter((session) => session.id !== id))
        },
        restartApp: () => void (looker = make()),
        here: () => sessions().map((session) => session.id),
        rows: (lists: string[]) => catalogOnlyRows({ readAt: 1, sessions: readHostCatalogRows(lists.map((id) => ({ id, name: id }))) }, new Set(sessions().map((session) => session.id)), closedHere()).map((row) => row.id),
        closedHere
    }
}

test.describe('T1401 a session of another Mac closed here', () => {
    test('its shell ends there and that Mac still lists it: no row for it here, over an app restart too', async () => {
        const w = world()
        await w.look(['a', 'b'], ['a', 'b'])
        w.closeHere('a')
        expect(w.rows(['a', 'b'])).toEqual([])
        await w.look(['b'], ['a', 'b'])
        expect(w.rows(['a', 'b'])).toEqual([])
        w.restartApp()
        await w.look(['b'], null)
        await w.look(['b'], ['a', 'b'])
        expect(w.rows(['a', 'b'])).toEqual([])
        expect(w.here()).toEqual(['b'])
    })

    test('a session that was not closed here still gets its row', async () => {
        const w = world()
        await w.look(['a', 'b'], ['a', 'b'])
        await w.look(['b'], ['a', 'b'])
        expect(w.rows(['a', 'b'])).toEqual(['a'])
    })

    test('a new shell under the same id there shows here again, as before', async () => {
        const w = world()
        await w.look(['a'], ['a'])
        w.closeHere('a')
        await w.look([], ['a'])
        expect(w.here()).toEqual([])
        await w.look(['a'], ['a'])
        expect(w.here()).toEqual(['a'])
        expect(w.closedHere()).toEqual([])
    })

    test('it is forgotten once that Mac lists it no more', async () => {
        const w = world()
        await w.look(['a'], ['a'])
        w.closeHere('a')
        await w.look([], null)
        expect(w.closedHere(), 'that Mac\'s list was not read: not known').toEqual(['a'])
        await w.look([], [])
        expect(w.closedHere()).toEqual([])
    })

    test('stored values that do not read are left out', () => {
        expect(readHostSessionsSettings({ dismissed: { mini: ['a', 1] }, ended: { mini: ['b', '../x'], other: 'no' } })).toEqual({ dismissed: { mini: ['a'] }, ended: { mini: ['b'] } })
        expect(readHostSessionsSettings({ dismissed: { mini: ['a'] } })).toEqual({ dismissed: { mini: ['a'] }, ended: {} })
    })
})

/** A Mac listed here under two names; each is asked on its own, and either can be without an answer. */
function twoNames() {
    const data: Record<string, unknown> = { workspaces: [{ id: 'w', name: 'w', path: '/', sessions: [] }] }
    const store = { get: (key: string) => data[key], set: (key: string, value: unknown) => void (data[key] = JSON.parse(JSON.stringify(value))) }
    const sessions = (): TerminalSession[] => (data.workspaces as Workspace[])[0].sessions
    const setSessions = (next: TerminalSession[]): void => void (data.workspaces = [{ ...(data.workspaces as Workspace[])[0], sessions: next }])
    const w = {
        names: ['alias', 'address'],
        /** Which Mac each name leads to; null: no app there has said. Undefined: not asked yet. */
        macs: {} as Record<string, string | null | undefined>,
        down: new Set<string>(),
        running: ['a', 'b'],
        lists: ['a', 'b'] as string[] | null,
        /** Runs while a session is being opened here. */
        whileOpening: (): void => {},
        looker: null as unknown as HostSessions,
        restartApp: () => void (w.looker = make()),
        look: async (times = 1) => { for (let i = 0; i < times; i++) await w.looker.tick() },
        closeHere: (id: string) => {
            w.looker.noteForgotten(sessions().find((session) => session.id === id))
            setSessions(sessions().filter((session) => session.id !== id))
        },
        here: () => sessions().map((session) => session.id).sort(),
        shownUnder: (id: string) => sessions().find((session) => session.id === id)?.remote?.host,
        namesOf: (target: string): string[] | null => {
            if (!w.names.includes(target)) return [target]
            const mac = (name: string): string | null | undefined => (name in w.macs ? w.macs[name] : 'mini')
            if (mac(target) === undefined) return null
            return mac(target) === null ? [target] : w.names.filter((name) => mac(name) === mac(target))
        },
        rows: (ids: string[]) => catalogOnlyRows({ readAt: 1, sessions: readHostCatalogRows(ids.map((id) => ({ id, name: id }))) }, new Set(w.here()), w.names.flatMap((name) => w.looker.closedHere(name))).map((row) => row.id)
    }
    const make = (): HostSessions => new HostSessions({
        store,
        hosts: () => w.names.map((target) => ({ target, hostId: target, name: target })),
        list: async (target) => {
            if (w.down.has(target)) throw new Error('no answer')
            return w.running.map(pty)
        },
        listed: () => (w.lists ? new Set(w.lists) : null),
        namesOf: (target) => w.namesOf(target),
        lastNamesOf: (target) => w.namesOf(target) ?? [target],
        open: async (info, host) => {
            setSessions([...sessions(), { id: info.id, name: info.id, remote: { host: host.target, via: 'daemon', hostOwned: true } } as TerminalSession])
            w.whileOpening()
        },
        close: (id) => setSessions(sessions().filter((session) => session.id !== id))
    } as ConstructorParameters<typeof HostSessions>[0])
    w.restartApp()
    return w
}

test.describe('T1401 a Mac listed under two names: a session of it closed here', () => {
    for (const [other, removed] of [['address', 'alias'], ['alias', 'address']]) {
        test(`shown under ${removed}: it stays closed under both, over an app restart, and when ${removed} is taken out of the list`, async () => {
            const w = twoNames()
            if (removed === 'address') w.down.add('alias')
            await w.look()
            expect(w.shownUnder('a')).toBe(removed)
            w.down.clear()
            w.closeHere('a')
            await w.look(3)
            expect(w.here()).toEqual(['b'])
            w.restartApp()
            await w.look()
            w.names = [other]
            await w.look(3)
            expect(w.here()).toEqual(['b'])
            expect(w.rows(['a', 'b'])).toEqual([])
        })
    }

    test('the name it was closed under goes before the other one was asked again', async () => {
        const w = twoNames()
        await w.look()
        w.closeHere('a')
        w.names = ['address']
        await w.look(2)
        expect(w.here()).toEqual(['b'])
    })

    test('forgetting one name keeps what the other knows', async () => {
        const w = twoNames()
        await w.look()
        w.closeHere('a')
        await w.look()
        w.names = ['address']
        w.looker.forgetHost('alias')
        await w.look(2)
        expect(w.here()).toEqual(['b'])
        w.looker.forgetHost('address')
        await w.look()
        expect(w.here(), 'no name left that knows: a later entry shows all').toEqual(['a', 'b'])
    })

    test('asked for again, it shows, whichever name answers', async () => {
        for (const [pressed, down] of [['alias', []], ['address', []], ['address', ['alias']], ['alias', ['address']]] as Array<[string, string[]]>) {
            const w = twoNames()
            await w.look()
            w.closeHere('a')
            await w.look(2)
            for (const name of down) w.down.add(name)
            w.looker.reveal(pressed, 'a')
            await expect.poll(() => w.here()).toEqual(['a', 'b'])
            w.down.clear()
            await w.look(2)
            expect(w.here()).toEqual(['a', 'b'])
        }
    })

    test('closed while another session is being opened under the other name', async () => {
        const w = twoNames()
        w.running = ['c']
        await w.look()
        w.running = ['c', 'd', 'a']
        w.whileOpening = () => { if (w.here().includes('d')) w.closeHere('d') }
        await w.look(3)
        expect(w.here()).toEqual(['a', 'c'])
    })

    test('its shell ends there: no row under either name, until that Mac lists it no more', async () => {
        const w = twoNames()
        await w.look()
        w.closeHere('a')
        await w.look()
        w.running = ['b']
        await w.look(2)
        expect(w.rows(['a', 'b'])).toEqual([])
        w.lists = ['b']
        await w.look()
        expect(w.names.flatMap((name) => w.looker.closedHere(name))).toEqual([])
    })

    test('a new shell under the same id there shows again, also while one name does not answer', async () => {
        for (const down of ['', 'alias', 'address']) {
            const w = twoNames()
            await w.look()
            w.closeHere('a')
            await w.look()
            if (down) w.down.add(down)
            w.running = ['b']
            await w.look()
            w.running = ['a', 'b']
            await w.look()
            expect(w.here(), `${down || 'neither'} without an answer`).toEqual(['a', 'b'])
            // and closed once more, it stays closed
            w.down.clear()
            await w.look()
            w.closeHere('a')
            await w.look(3)
            expect(w.here()).toEqual(['b'])
        }
    })

    test('the name it hangs on does not answer and the other does: closing it brings it over to that one', async () => {
        const w = twoNames()
        await w.look()
        w.down.add('alias')
        await w.look()
        w.closeHere('a')
        await w.look()
        expect(w.shownUnder('a')).toBe('address')
        w.down.clear()
        await w.look(2)
        expect(w.shownUnder('a')).toBe('address')
        w.closeHere('a')
        await w.look(3)
        expect(w.here()).toEqual(['b'])
    })

    test('the whole Mac is off: closed then, it is not back when that Mac is', async () => {
        const w = twoNames()
        await w.look()
        w.down = new Set(w.names)
        await w.look()
        w.closeHere('a')
        await w.look()
        w.down.clear()
        await w.look(3)
        expect(w.here()).toEqual(['b'])
    })

    test('its only name is given a new address: one left at the old address and closed is shown at the new one', async () => {
        const w = twoNames()
        w.names = ['old address']
        await w.look()
        w.names = ['new address']
        await w.look()
        w.closeHere('a')
        await w.look()
        expect([w.shownUnder('a'), w.shownUnder('b')]).toEqual(['new address', 'old address'])
    })

    test('closed under a name that is deleted, then that Mac is taken out and added again: all of it shows', async () => {
        const w = twoNames()
        await w.look()
        w.closeHere('a')
        await w.look()
        w.names = ['address']
        await w.look()
        w.names = []
        w.looker.forgetHost('address')
        w.names = ['address']
        await w.look()
        expect(w.here()).toEqual(['a', 'b'])
    })

    test('two Macs with the same ids (one is a copy of the other): closing one leaves the other', async () => {
        const w = twoNames()
        w.macs = { alias: 'one', address: 'two' }
        await w.look()
        w.closeHere('a')
        await w.look(2)
        expect(w.shownUnder('a')).toBe('address')
        w.closeHere('a')
        await w.look(2)
        expect(w.here()).toEqual(['b'])
        w.looker.reveal('address', 'a')
        await expect.poll(() => w.shownUnder('a')).toBe('address')
    })

    test('a name is added: what was closed waits until that Mac has said who it is, and stays closed', async () => {
        const w = twoNames()
        w.names = ['alias']
        await w.look()
        w.closeHere('a')
        w.names = ['alias', 'address']
        w.macs = { address: undefined }
        await w.look(2)
        expect(w.here(), 'not asked yet').toEqual(['b'])
        w.macs = {}
        await w.look(3)
        expect(w.here()).toEqual(['b'])
    })

    test('a Mac that does not say who it is: each name by itself, and what shows does not go when it says so later', async () => {
        const w = twoNames()
        w.macs = { alias: null, address: null }
        await w.look()
        w.closeHere('a')
        await w.look()
        expect(w.shownUnder('a')).toBe('address')
        w.macs = {}
        await w.look(3)
        expect(w.here()).toEqual(['a', 'b'])
        w.closeHere('a')
        await w.look(3)
        expect(w.here()).toEqual(['b'])
    })
})

test.describe('T1401 the names that lead to one Mac', () => {
    /** A lists M as «alias»; `address` leads to it too, and `other` to another Mac. */
    function net() {
        const net = new CatalogNet()
        const a = net.add('A', { rows: sessionRows('A', 1) })
        const m = net.add('M', { rows: sessionRows('M', 1) })
        net.add('N', { rows: sessionRows('N', 1) })
        const exchange = net.exchange.bind(net)
        net.exchange = (from, host, request) => exchange(from, { ...host, target: { alias: 'M', address: 'M', other: 'N' }[host.target] ?? host.target }, request)
        const list = (...targets: string[]): void => void (a.hosts = targets.map((target) => ({ target, hostId: target, name: target })))
        list('alias')
        const catalog = (): HostCatalog => a.catalog as unknown as HostCatalog
        return { net, a, m, list, names: (target: string) => catalog().namesOf(target), last: (target: string) => catalog().lastNamesOf(target), look: () => a.catalog.tick(true) }
    }

    test('each name once it was asked; a name just added is not known until it is', async () => {
        const { net: n, look, list, names } = net()
        expect(names('alias')).toBeNull()
        await look()
        expect(names('alias')).toEqual(['alias'])
        list('alias', 'address', 'other')
        expect(names('address')).toBeNull()
        expect(names('alias')).toEqual(['alias'])
        await look()
        expect([names('alias'), names('address'), names('other'), names('never listed')]).toEqual([['alias', 'address'], ['alias', 'address'], ['other'], ['never listed']])
        n.close()
    })

    test('the app is started again: what they were last, and which answer now once that Mac is asked', async () => {
        const { net: n, look, list, names, last } = net()
        list('alias', 'address')
        await look()
        n.restart('A')
        expect([last('address'), names('address')]).toEqual([['alias', 'address'], null])
        await look()
        expect(names('address')).toEqual(['alias', 'address'])
        n.close()
    })

    test('a Mac whose app does not answer: that name alone, and what they were last', async () => {
        const { net: n, m, look, list, names, last } = net()
        list('alias', 'address')
        m.down = true
        await look()
        expect([names('alias'), names('address'), last('alias')]).toEqual([['alias'], ['address'], ['alias']])
        m.down = false
        await look()
        m.down = true
        await look()
        expect([names('alias'), names('address'), last('alias')]).toEqual([['alias'], ['address'], ['alias', 'address']])
        n.close()
    })

    test('an entry given another address: not known until it answers there', async () => {
        const { net: n, a, look, list, names } = net()
        list('alias', 'address')
        await look()
        a.hosts = [a.hosts[0], { ...a.hosts[1], target: 'other' }]
        expect([names('alias'), names('other')]).toEqual([['alias'], null])
        await look()
        expect([names('alias'), names('other')]).toEqual([['alias'], ['other']])
        n.close()
    })
})

test.describe('T1401 closed here, as that Mac and its app come and go', () => {
    /** One app's catalog and its sessions of other Macs. Each Mac has a terminal daemon, which can answer while its app does not. */
    function app() {
        const net = new CatalogNet()
        const a = net.add('A', { rows: sessionRows('A', 1) })
        const running: Record<string, string[]> = { M: ['a', 'b'], N: ['n'] }
        const rows = sessionRows('X', 2)
        net.add('M', { rows: running.M.map((id, i) => ({ ...rows[i], id })) })
        net.add('N', { rows: running.N.map((id, i) => ({ ...rows[i], id })) })
        const data: Record<string, unknown> = { workspaces: [{ id: 'w', name: 'w', path: '/', sessions: [] }] }
        const store = { get: (key: string) => data[key], set: (key: string, value: unknown) => void (data[key] = JSON.parse(JSON.stringify(value))) }
        const sessions = (): TerminalSession[] => (data.workspaces as Workspace[])[0].sessions
        const setSessions = (next: TerminalSession[]): void => void (data.workspaces = [{ ...(data.workspaces as Workspace[])[0], sessions: next }])
        const w = {
            leads: { alias: 'M', address: 'M' } as Record<string, string>,
            appOff: new Set<string>(),
            off: new Set<string>(),
            looker: null as unknown as HostSessions,
            here: () => sessions().map((session) => session.id).sort(),
            close: (id: string) => {
                w.looker.noteForgotten(sessions().find((session) => session.id === id))
                setSessions(sessions().filter((session) => session.id !== id))
            },
            look: async (times = 1) => {
                for (let i = 0; i < times; i++) {
                    net.now += 10_000
                    await a.catalog.tick(true)
                    await w.looker.tick()
                }
            },
            restart: () => {
                net.restart('A')
                make()
            },
            end: () => net.close()
        }
        a.hosts = Object.keys(w.leads).map((target) => ({ target, hostId: target, name: target }))
        const exchange = net.exchange.bind(net)
        net.exchange = async (from, host, request) => {
            const mac = w.leads[host.target]
            if (w.appOff.has(mac) || w.off.has(mac)) throw new Error('no answer')
            return exchange(from, { ...host, target: mac }, request)
        }
        const catalog = (): HostCatalog => a.catalog as unknown as HostCatalog
        const make = (): void => {
            w.looker = new HostSessions({
                store,
                hosts: () => a.hosts,
                list: async (target) => {
                    if (w.off.has(w.leads[target])) throw new Error('no answer')
                    return running[w.leads[target]].map(pty)
                },
                listed: (host) => catalog().listedIds(host.hostId),
                namesOf: (target) => catalog().namesOf(target),
                lastNamesOf: (target) => catalog().lastNamesOf(target),
                open: async (info, host) => setSessions([...sessions(), { id: info.id, name: info.id, remote: { host: host.target, via: 'daemon', hostOwned: true } } as TerminalSession]),
                close: (id) => setSessions(sessions().filter((session) => session.id !== id))
            } as ConstructorParameters<typeof HostSessions>[0])
        }
        make()
        return w
    }

    for (const isRestarted of [false, true]) {
        test(`that Mac is off${isRestarted ? ' and the app was started again' : ''}: closed then, it is not back, whoever answers first`, async () => {
            const w = app()
            await w.look(2)
            w.off.add('M')
            await w.look(2)
            if (isRestarted) w.restart()
            w.close('a')
            await w.look()
            w.off.clear()
            // its daemon before its app
            await w.looker.tick()
            expect(w.here()).toEqual(['b'])
            await w.look(3)
            expect(w.here()).toEqual(['b'])
            w.end()
        })

        test(`an address leads to another Mac now, whose app does not answer${isRestarted ? ', and the app was started again' : ''}: what is closed of either stays closed`, async () => {
            const w = app()
            await w.look(2)
            w.leads.address = 'N'
            w.appOff.add('N')
            if (isRestarted) w.restart()
            await w.look(2)
            expect(w.here()).toEqual(['a', 'b', 'n'])
            w.close('a')
            w.close('n')
            await w.look(4)
            expect(w.here()).toEqual(['b'])
            w.appOff.clear()
            await w.look(3)
            expect(w.here()).toEqual(['b'])
            w.end()
        })
    }

    test('its app is closed while its terminals run: closed then, it does not come over to the other name', async () => {
        const w = app()
        await w.look(2)
        w.appOff.add('M')
        await w.look(2)
        w.close('a')
        await w.look(3)
        expect(w.here()).toEqual(['b'])
        w.appOff.clear()
        await w.look(3)
        expect(w.here()).toEqual(['b'])
        w.end()
    })
})

test.describe('T1401 a list that has not come whole is not known', () => {
    const DAY = 86_400_000
    const listed = (mac: SimMac, hostId: string): number | null => (mac.catalog as unknown as HostCatalog).listedIds(hostId)?.size ?? null
    /** A looks at M, which has five sessions; `names` are its entries for M. */
    async function pair(names: string[]) {
        const net = new CatalogNet()
        const a = net.add('A', { rows: sessionRows('A', 1) })
        const m = net.add('M', { rows: sessionRows('M', 5) })
        a.hosts.push(...names.map((name) => ({ target: 'M', hostId: name, name })))
        await net.round()
        await net.round()
        expect(names.map((name) => listed(a, name))).toEqual(names.map(() => 5))
        return { net, a, m }
    }

    for (const changed of [false, true]) {
        test(`one of a Mac's two names is removed${changed ? ' while its sessions change' : ''}`, async () => {
            const { net, a, m } = await pair(['one', 'two'])
            a.hosts.shift()
            if (changed) m.rows = [{ ...m.rows[0], lastLine: 'another line' }, ...m.rows.slice(1)]
            const seen: Array<number | null> = []
            for (let look = 0; look < 4; look++) {
                await a.catalog.tick(true)
                seen.push(listed(a, 'two'))
                net.now += 10_000
            }
            net.close()
            expect(seen).toEqual([null, null, 5, 5])
        })
    }

    /** The two list each other, and M looks first: it pushes its changed rows before A asks. */
    async function eachOther() {
        const { net, a, m } = await pair(['one', 'two'])
        m.hosts.push({ target: 'A', hostId: 'a', name: 'A' })
        await net.round()
        await net.round()
        a.hosts.shift()
        await a.catalog.tick(true)
        m.rows = [{ ...m.rows[0], lastLine: 'another line' }, ...m.rows.slice(1)]
        net.now += 10_000
        await m.catalog.tick(true)
        return { net, a, m }
    }

    test('it pushes its changes before this Mac asks: not known, then whole', async () => {
        const { net, a } = await eachOther()
        const pushed = listed(a, 'two')
        await a.catalog.tick(true)
        const asked = listed(a, 'two')
        net.close()
        expect([pushed, asked]).toEqual([null, 5])
    })

    test('and the app is started again in between', async () => {
        const { net, a } = await eachOther()
        ;(a.catalog as unknown as { save(): void }).save()
        net.restart('A')
        await a.catalog.tick(true)
        const asked = listed(a, 'two')
        net.close()
        expect(asked).toBe(5)
    })

    test('it pushes while an answer to this Mac is on its way', async () => {
        const { net, a, m } = await pair(['one', 'two'])
        m.hosts.push({ target: 'A', hostId: 'a', name: 'A' })
        await net.round()
        await net.round()
        const exchange = net.exchange.bind(net)
        let arrive = (): void => {}
        const onItsWay = new Promise<void>((resolve) => (arrive = resolve))
        net.exchange = async (from, host, request) => {
            const answer = await exchange(from, host, request)
            if (from === a) await onItsWay
            return answer
        }
        net.now += 10_000
        const asking = a.catalog.tick(true)
        await new Promise((resolve) => setTimeout(resolve, 20))
        ;(a.catalog as unknown as { forgetGone(ids: Set<string>): void }).forgetGone(new Set(['two']))
        a.hosts.shift()
        m.rows = [{ ...m.rows[0], lastLine: 'another line' }, ...m.rows.slice(1)]
        await m.catalog.tick(true)
        arrive()
        await asking
        const after = listed(a, 'two')
        net.exchange = exchange
        net.now += 10_000
        await a.catalog.tick(true)
        const asked = listed(a, 'two')
        net.close()
        expect([after, asked]).toEqual([null, 5])
    })

    for (const how of ['pushes', 'answers'] as const) {
        test(`a third Mac ${how} what changed there first: not known, then whole`, async () => {
            const { net, a, m } = await pair(['one', 'two'])
            const n = net.add('N', { rows: sessionRows('N', 1) })
            n.hosts.push({ target: 'M', hostId: 'm', name: 'M' }, { target: 'A', hostId: 'a', name: 'A' })
            a.hosts.push({ target: 'N', hostId: 'n', name: 'N' })
            for (let look = 0; look < 3; look++) await net.round()
            a.hosts.shift()
            ;(a.catalog as unknown as { forgetGone(ids: Set<string>): void }).forgetGone(new Set(['two', 'n']))
            m.rows = [{ ...m.rows[0], lastLine: 'another line' }, ...m.rows.slice(1)]
            net.now += 10_000
            const exchange = net.exchange.bind(net)
            // N hears of the change, then tells A before M answers it
            net.exchange = async (from, host, request) => (from === n && host.target === 'A' && how === 'answers' ? Promise.reject(new Error('later')) : exchange(from, host, request))
            await n.catalog.tick(true)
            let arrive = (): void => {}
            const later = new Promise<void>((resolve) => (arrive = resolve))
            net.exchange = async (from, host, request) => {
                if (from === a && host.target === 'M') await later
                return exchange(from, host, request)
            }
            const asking = how === 'answers' ? a.catalog.tick(true) : Promise.resolve()
            await new Promise((resolve) => setTimeout(resolve, 20))
            const rowsHere = (a.catalog as unknown as { store: { liveRows(id: string): unknown[] } }).store.liveRows('mac-Mxxx').length
            const told = listed(a, 'two')
            arrive()
            await asking
            for (let look = 0; look < 2; look++) {
                net.now += 10_000
                await a.catalog.tick(true)
            }
            const asked = listed(a, 'two')
            net.close()
            expect(rowsHere, 'what N passed on is not all of it').toBeLessThan(5)
            expect([told, asked]).toEqual([null, 5])
        })
    }

    test('a Mac heard from again after a month', async () => {
        const { net, a, m } = await pair(['one'])
        m.down = true
        net.now += 31 * DAY
        await net.round()
        m.down = false
        const seen: Array<number | null> = []
        for (let look = 0; look < 3; look++) {
            await net.round()
            seen.push(listed(a, 'one'))
        }
        net.close()
        expect(seen).toEqual([null, 5, 5])
    })

    test('other Macs coming up behind it do not make its list unknown for more than a look', async () => {
        const { net, a, m } = await pair(['one'])
        const seen: Array<number | null> = []
        for (let more = 0; more < 4; more++) {
            const name = `N${more}`
            net.add(name, { rows: sessionRows(name, 2) })
            m.hosts.push({ target: name, hostId: name, name })
            for (let look = 0; look < 3; look++) await net.round()
            seen.push(listed(a, 'one'))
        }
        net.close()
        expect(seen).toEqual([5, 5, 5, 5])
    })

    test('while it is not known, what was closed here is kept, and a session that runs again shows', async () => {
        const w = world()
        await w.look(['a', 'b'], ['a', 'b'])
        w.closeHere('a')
        w.closeHere('b')
        for (let look = 0; look < 3; look++) await w.look([], null)
        expect(w.closedHere()).toEqual(['a', 'b'])
        await w.look(['a'], null)
        expect(w.here()).toEqual(['a'])
        expect(w.closedHere()).toEqual(['b'])
    })
})
