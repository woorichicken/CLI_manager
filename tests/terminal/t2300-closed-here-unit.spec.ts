import { test, expect } from '@playwright/test'
import { HostSessions } from '../../src/main/HostSessions'
import { ForeignSessions } from '../../src/main/ForeignSessions'
import type { PtyDaemonTerminalInfo } from '../../src/main/ptyDaemon/protocol'
import type { Workspace } from '../../src/shared/types'
import { followSessionLink } from '../../src/renderer/src/utils/sessionLink'
import { memory } from './fixtures/owner-mac'

const id = '1234abcd-0000-0000-0000-000000000001'
const names = ['cedar', 'alias']
const hosts = names.map(target => ({ target, name: 'Cedar', hostId: target }))
const nextTurn = () => new Promise(resolve => setImmediate(resolve))

for (const foreign of [false, true]) {
    test(`T2300 ${foreign ? 'from another Mac' : 'two aliases'} · dismiss, restore once, close again, ordinary exit`, async () => {
        const store = memory({ workspaces: [{ sessions: [] }], sessionsFromOtherMacs: { enabled: true } })
        const sessions = () => (store.get('workspaces') as Workspace[])[0].sessions
        const info = { id, hostOwn: !foreign, meta: { name: 'Sketches', from: foreign ? 'Cedar' : undefined } } as PtyDaemonTerminalInfo
        const calls: string[] = []
        let mode = 'live'
        const list = async (host = 'here') => {
            calls.push(host)
            if (mode === 'offline' || (mode === 'retry' && host === 'cedar')) throw Error('offline')
            return mode === 'ended' ? [] : [info]
        }
        const set = (sessions: unknown[]) => store.set('workspaces', [{ sessions }])
        const open = async (host = 'here') => {
            if (mode === 'refuse') return
            set([{ id, ...(foreign ? { fromOtherMac: { from: 'Cedar' } } : { remote: { hostOwned: true, host } }) }])
            if (mode === 'retry') mode = 'ended'
        }
        const deps = { store, list, close: () => set([]) }
        const local = new ForeignSessions({ ...deps, open: () => open(), me: () => ({ id: 'local', name: 'Studio' }) })
        const remote = new HostSessions({ ...deps, hosts: () => hosts, namesOf: () => names, lastNamesOf: () => names,
            macOf: () => 'one', listedNames: () => new Map([[id, 'Renamed']]), open: (_, host) => open(host.target) })
        const watch = foreign ? local : remote
        const restore = () => foreign ? local.restore(id) : remote.restore('cedar', id)
        const dismiss = () => {
            watch.noteForgotten(sessions()[0])
            set([])
        }
        await watch.tick()
        dismiss()
        expect(watch.runningClosed()).toMatchObject([foreign ? { host: 'Studio · from Cedar' } : { name: 'Renamed' }])
        mode = 'offline'
        expect(await restore()).toBe(false)
        expect(watch.runningClosed()).toHaveLength(0)
        if (!foreign) expect(remote.multipleOwners(id, ['another-mac'])).toBe(true)
        mode = 'refuse'
        await watch.tick()
        expect(await restore()).toBe(false)
        expect(watch.runningClosed()).toHaveLength(1)
        mode = 'retry'
        calls.length = 0
        expect(await restore()).toBe(true)
        expect(calls).toEqual(foreign ? ['here'] : names)
        expect(sessions()).toHaveLength(1)
        expect(watch.runningClosed()).toHaveLength(0)
        await watch.tick()
        expect(sessions()).toHaveLength(0)
        mode = 'live'
        await watch.tick()
        dismiss()
        mode = 'ended'
        expect(await restore()).toBe(false)
        expect(watch.runningClosed()).toHaveLength(0)
    })
}

test('T2300 a retry sees the newly registered Mac, restoration need not wait for it', async () => {
    let entries = hosts.slice(0, 1)
    const seen: string[] = []
    const store = memory({ workspaces: [], hostSessions: { dismissed: { cedar: [id] } } })
    let release!: () => void
    let mac: string | undefined = 'one'
    const stalled = new Promise<void>(resolve => { release = resolve })
    const watch = new HostSessions({
        store, hosts: () => entries, close() {}, macOf: () => mac,
        list: async target => {
            seen.push(target)
            if (target === 'alias') await stalled
            return [{ id, hostOwn: true } as PtyDaemonTerminalInfo]
        },
        open: async () => { store.set('workspaces', [{ sessions: [{ id }] }]) }
    })
    const first = watch.tick()
    entries = hosts
    await Promise.all([first, watch.tick()])
    await nextTurn()
    expect(seen).toEqual(['cedar', ...names])
    expect(watch.multipleOwners(id, ['saved-offline-mac'])).toBe(true)
    expect(watch.multipleOwners(id, ['one'])).toBe(false)
    const result = await Promise.race([watch.restore('cedar', id), nextTurn()])
    release()
    await watch.tick(false)
    expect(result).toBe(true)
    mac = undefined
    expect(watch.multipleOwners(id, [])).toBe(false)
})

test('T2300 only opened sessions count toward four panes and success needs no offline notice', async () => {
    const four = ['aaa11111', 'bbb22222', 'ccc33333', 'ddd44444']
    const ids = [id, ...four, 'eee55555']
    const lookup = { ids, waiting: [id], incomplete: true }
    const open = async () => true
    expect(await followSessionLink(four, lookup, open)).toEqual({ ids: four, notice: null })
    const split = await followSessionLink(ids.slice(0, 5), lookup, open)
    expect(split.ids).toEqual(four)
    expect(split.notice).toBe('Choose Undo to bring this session back.')
    expect((await followSessionLink(['00000000'], lookup, open)).notice).toContain('did not answer')
    expect((await followSessionLink(four.slice(0, 1), lookup, async () => 'duplicate')).notice).toBe('More than one Mac has this session id')
})
