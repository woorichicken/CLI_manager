import { test, expect } from '@playwright/test'
import { HostSessions, readHostSessionsSettings } from '../../src/main/HostSessions'
import type { PtyDaemonTerminalInfo } from '../../src/main/ptyDaemon/protocol'
import { catalogOnlyRows, readHostCatalogRows } from '../../src/shared/hostCatalog'
import type { TerminalSession, Workspace } from '../../src/shared/types'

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
