import { test, expect } from '@playwright/test'
import type { HostCatalog } from '../../src/main/HostCatalog'
import { HostSessions, readHostSessionsSettings } from '../../src/main/HostSessions'
import type { PtyDaemonTerminalInfo } from '../../src/main/ptyDaemon/protocol'
import { catalogOnlyRows, readHostCatalogRows } from '../../src/shared/hostCatalog'
import type { TerminalSession, Workspace } from '../../src/shared/types'
import { CatalogNet, sessionRows, type SimMac } from './fixtures/host-catalog-net'

/** T1401 — a session of another Mac that was closed here does not come back as a list row when its shell ends there. */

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
