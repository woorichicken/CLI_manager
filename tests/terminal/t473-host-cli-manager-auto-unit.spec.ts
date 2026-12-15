import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { checkHostEntry, REMOTE_HOSTS_KEY, RemoteHostStore } from '../../src/main/RemoteHostStore'
import { checkRemoteHostInput, cliManagerReadyToTurnOn, readRemoteHosts, type RemoteHostCheckResult } from '../../src/shared/remoteHosts'

/**
 * T473 — a Check that finds CLI Manager ready on a host turns its «Open new sessions in CLI Manager» on, when nobody
 * chose (decision 0024, amended 2026-12-15). `false` (the person or the API turned it off) stays; a Check never turns
 * it off; an edit made while the Check ran wins. Electron-free.
 */

const ready: RemoteHostCheckResult = { connected: true, cliManager: '1.51.0', cliManagerSessions: 'ok', tookMs: 5 }

function keyStore(): { data: Record<string, unknown>; store: { get(key: string): unknown; set(key: string, value: unknown): void } } {
    const data: Record<string, unknown> = { workspaces: [] }
    return { data, store: { get: (key) => data[key], set: (key, value) => void (data[key] = value) } }
}

test.describe('T473 Check turns «Open new sessions in CLI Manager» on', () => {
    test('only an undecided entry, only when the bridge answered ok', () => {
        expect(cliManagerReadyToTurnOn({}, ready)).toBe(true)
        expect(cliManagerReadyToTurnOn({ runsCliManager: false }, ready)).toBe(false)
        expect(cliManagerReadyToTurnOn({ runsCliManager: true }, ready)).toBe(false)
        for (const sessions of ['no-daemon', 'daemon-too-old', 'refused', 'no-answer', 'unknown'] as const) {
            expect(cliManagerReadyToTurnOn({}, { ...ready, cliManagerSessions: sessions })).toBe(false)
        }
        expect(cliManagerReadyToTurnOn({}, { connected: true, cliManager: null, tookMs: 1 })).toBe(false)
        expect(cliManagerReadyToTurnOn({}, { connected: false, error: 'x', tookMs: 1 })).toBe(false)
    })

    test('a stored false is kept apart from «nobody chose»', () => {
        const added = checkRemoteHostInput({ name: 'Mini', target: 'mini' }, [])
        expect(added.ok && 'runsCliManager' in added.fields).toBe(false)
        const off = checkRemoteHostInput({ name: 'Mini', target: 'mini', runsCliManager: false }, [])
        expect(off.ok && off.fields.runsCliManager).toBe(false)
        const current = { id: 'h', name: 'Mini', target: 'mini', enabled: true, createdAt: 1, runsCliManager: false }
        const renamed = checkRemoteHostInput({ name: 'Mini 2' }, [current], current)
        expect(renamed.ok && renamed.fields.runsCliManager).toBe(false)
        expect(readRemoteHosts([{ ...current, runsCliManager: false }])[0].runsCliManager).toBe(false)
        expect(readRemoteHosts([{ id: 'h', name: 'Mini', target: 'mini', enabled: true }])[0].runsCliManager).toBeUndefined()
        expect(readRemoteHosts([{ ...current, runsCliManager: 'yes' }])[0].runsCliManager).toBeUndefined()
    })

    test('checkHostEntry turns it on once, tells the caller, and leaves a person’s off alone', async () => {
        const { data, store: ks } = keyStore()
        const changes: unknown[] = []
        const store = new RemoteHostStore(ks, (hosts) => changes.push(hosts))
        const added = store.add({ name: 'Mini', target: 'bob@mini:2222' })
        if (!added.ok) throw new Error('add')
        const destinations: string[] = []
        const run = async (destination: string): Promise<RemoteHostCheckResult> => (destinations.push(destination), ready)

        const first = await checkHostEntry(store.list()[0], store, run)
        expect(destinations).toEqual(['ssh://bob@mini:2222'])
        expect(first.turnedOnCliManager).toBe(true)
        expect(store.list()[0].runsCliManager).toBe(true)
        expect(changes).toHaveLength(2)

        const again = await checkHostEntry(store.list()[0], store, run)
        expect(again.turnedOnCliManager).toBeUndefined()
        expect(changes).toHaveLength(2)

        store.update(added.host.id, { runsCliManager: false })
        const afterOff = await checkHostEntry(store.list()[0], store, run)
        expect(afterOff.turnedOnCliManager).toBeUndefined()
        expect((data[REMOTE_HOSTS_KEY] as Array<{ runsCliManager?: boolean }>)[0].runsCliManager).toBe(false)

        const notReady = new RemoteHostStore(keyStore().store)
        notReady.add({ name: 'Spark', target: 'spark' })
        const answer = await checkHostEntry(notReady.list()[0], notReady, async () => ({ connected: true, cliManager: null, tookMs: 1 }))
        expect(answer.turnedOnCliManager).toBeUndefined()
        expect(notReady.list()[0].runsCliManager).toBeUndefined()
    })

    test('an edit while the Check runs wins: new target, or the person chose', async () => {
        const store = new RemoteHostStore(keyStore().store)
        const added = store.add({ name: 'Mini', target: 'mini' })
        if (!added.ok) throw new Error('add')
        const moved = await checkHostEntry(store.list()[0], store, async () => {
            store.update(added.host.id, { target: 'mini2' })
            return ready
        })
        expect(moved.turnedOnCliManager).toBeUndefined()
        expect(store.list()[0].runsCliManager).toBeUndefined()

        const chose = await checkHostEntry(store.list()[0], store, async () => {
            store.update(added.host.id, { runsCliManager: false })
            return ready
        })
        expect(chose.turnedOnCliManager).toBeUndefined()
        expect(store.list()[0].runsCliManager).toBe(false)
    })

    test('the Control API check goes the same way and answers the entry as it is now', async () => {
        const { store: ks } = keyStore()
        const store = new RemoteHostStore(ks)
        store.add({ name: 'Mini', target: 'mini' })
        const quiet = new Proxy({}, { get: () => () => false })
        const service = new ControlApiService({
            store: ks,
            terminals: Object.assign(new EventEmitter(), { events: new EventEmitter(), hasTerminal: () => false }),
            mirror: quiet,
            broadcast: () => {},
            hookStatus: () => null,
            relations: quiet,
            sessionFolders: { list: () => [] },
            inbox: quiet,
            checklists: quiet,
            remoteHosts: () => store.list(),
            remoteHostStore: store,
            checkRemoteHost: async () => ready
        } as unknown as ControlApiDeps)
        const answer = await service.checkRemoteHost('Mini')
        expect(answer.check.turnedOnCliManager).toBe(true)
        expect(answer.host.runsCliManager).toBe(true)
        expect(store.list()[0].runsCliManager).toBe(true)
    })
})
