import { test, expect } from '@playwright/test'
import { HostSessions } from '../../src/main/HostSessions'
import { ForeignSessions } from '../../src/main/ForeignSessions'
import type { PtyDaemonTerminalInfo } from '../../src/main/ptyDaemon/protocol'
import type { TerminalSession } from '../../src/shared/types'

function viewer(mode: 'host' | 'foreign') {
    const data: Record<string, unknown> = { sessionsFromOtherMacs: { enabled: true } }
    const rows: TerminalSession[] = []
    let live: PtyDaemonTerminalInfo[] | null = []
    let origin = 'mini'
    const shared = {
        store: {
            get: (key: string) => key === 'workspaces' ? [{ sessions: rows }] : data[key],
            set: (key: string, value: unknown) => { data[key] = structuredClone(value) }
        },
        list: async () => live,
        close: (id: string) => {
            const index = rows.findIndex(s => s.id === id)
            watcher.noteForgotten(rows[index])
            rows.splice(index, 1)
        }
    }
    const open = (info: PtyDaemonTerminalInfo, pinned = false) => {
        rows.push({
            id: info.id, name: info.id, cwd: '/', type: 'regular', isPinned: pinned,
            ...(mode === 'host' ? { remote: { host: origin, via: 'daemon', hostOwned: true } } : { fromOtherMac: { from: origin } })
        })
    }
    const make = (): HostSessions | ForeignSessions => mode === 'host'
        ? new HostSessions({
            ...shared, hosts: () => [{ target: origin, hostId: origin, name: origin }],
            open: async (info, _host, pinned?: boolean) => open(info, pinned)
        })
        : new ForeignSessions({ ...shared, open: async (info, pinned?: boolean) => open(info, pinned) })
    let watcher = make()
    return {
        rows,
        restart: () => { watcher = make() },
        closeHere: () => shared.close('lead'),
        look: async (ids: string[] | null, mac = 'mini') => {
            origin = mac
            live = ids?.map(id => ({
                id, pid: 1, cols: 80, rows: 24, exited: null, gen: 'g',
                ...(mode === 'host' ? { hostOwn: true as const } : { meta: { name: id, from: mac } })
            })) ?? null
            await watcher.tick()
        }
    }
}

for (const mode of ['host', 'foreign'] as const) {
    test(`T1920 the pin survives a daemon restart and an app restart, until removed (${mode})`, async () => {
        const v = viewer(mode)
        await v.look(['lead'])
        v.rows[0].isPinned = true
        await v.look(null)
        expect(v.rows[0]?.isPinned).toBe(true)
        await v.look([])
        expect(v.rows).toHaveLength(0)
        v.restart()
        await v.look(['work', 'lead'])
        expect(v.rows.map(s => s.isPinned)).toEqual([false, true])
        delete v.rows[1].isPinned
        await v.look([])
        await v.look(['lead'])
        expect(v.rows[0].isPinned).toBe(false)
    })

    test(`T1920 another Mac cannot take the pin, closing here leaves no pin behind (${mode})`, async () => {
        const v = viewer(mode)
        await v.look(['lead'])
        v.rows[0].isPinned = true
        await v.look([])
        await v.look(['lead'], 'other')
        expect(v.rows[0].isPinned).toBe(false)
        await v.look([], 'other')
        await v.look(['lead'])
        expect(v.rows[0].isPinned).toBe(true)
        v.closeHere()
        await v.look(['lead'])
        expect(v.rows).toHaveLength(0)
        await v.look([])
        await v.look(['lead'])
        expect(v.rows[0].isPinned).toBe(false)
    })
}
