import { test, expect } from '@playwright/test'
import { SessionRelations, SESSION_RELATIONS_KEY, openersToRelate } from '../../src/main/SessionRelations'
import { HostSessions, type HostSessionsHost } from '../../src/main/HostSessions'
import { ForeignSessions } from '../../src/main/ForeignSessions'
import type { PtyDaemonTerminalInfo } from '../../src/main/ptyDaemon/protocol'
import type { SessionRelation, TerminalSession, Workspace } from '../../src/shared/types'

/**
 * T670 — 「내 이야기는 너가, 연 세션이 안보인다는거야」 (2026-12-18). A lead the MacBook shows from the Mini's daemon
 * opened a work session on the Mini; the Mini's daemon carries `meta.openedBy` with that pty, but the MacBook showed the
 * session only in the host's folder, not under the lead. Now an `opened` pair is recorded here when the opener is a
 * session here too — never over a pair the person removed, once per pair. The same for «From other Macs» (slice 3a).
 * No Electron: the store is a plain object. Fails on the code before this change: no pair is recorded.
 * r2 (review of PR #416): a pair the API took apart stays `dismissed` (not back after a restart; the API may add it
 * again) · no loop · a pty naming itself as its opener is skipped.
 */

class MemoryStore {
    readonly data: Record<string, unknown> = {}
    get(key: string): unknown {
        return this.data[key]
    }
    set(key: string, value: unknown): void {
        this.data[key] = JSON.parse(JSON.stringify(value))
    }
}

const HOST: HostSessionsHost = { target: 'mini', hostId: 'h1', name: 'Mac mini' }

const session = (id: string, extra: Partial<TerminalSession> = {}): TerminalSession => ({ id, name: id, cwd: '/', type: 'regular', ...extra })

const hostPty = (id: string, openedBy?: string): PtyDaemonTerminalInfo => ({
    id,
    pid: 1,
    cols: 80,
    rows: 24,
    exited: null,
    gen: 'g',
    hostOwn: true,
    meta: { name: id, ...(openedBy ? { openedBy: { id: openedBy, name: 'lead' } } : {}) }
})

const foreignPty = (id: string, openedBy?: string): PtyDaemonTerminalInfo => ({
    id,
    pid: 1,
    cols: 80,
    rows: 24,
    exited: null,
    gen: 'g',
    meta: { name: id, from: 'MacBook', ...(openedBy ? { openedBy: { id: openedBy } } : {}) }
})

function setup(local: TerminalSession[], relations: SessionRelation[] = []): { store: MemoryStore; relations: SessionRelations; opened: string[] } {
    const store = new MemoryStore()
    store.data.workspaces = [{ id: 'w', name: 'w', path: '/', sessions: local }] satisfies Partial<Workspace>[]
    store.data[SESSION_RELATIONS_KEY] = relations
    return { store, relations: new SessionRelations(store), opened: [] }
}

function addSession(store: MemoryStore, added: TerminalSession): void {
    const workspaces = store.get('workspaces') as Workspace[]
    workspaces[0].sessions = [...workspaces[0].sessions, added]
    store.set('workspaces', workspaces)
}

function hostSessions(store: MemoryStore, relations: SessionRelations, live: () => PtyDaemonTerminalInfo[]): HostSessions {
    return new HostSessions({
        store,
        hosts: () => [HOST],
        list: async () => live(),
        open: async (info) => addSession(store, session(info.id, { remote: { host: HOST.target, via: 'daemon', hostOwned: true } })),
        close: () => {},
        relateOpener: (openerId, sessionId) => {
            relations.recordOpenedElsewhere(openerId, sessionId, store.get('workspaces') as Workspace[], 1000)
        }
    })
}

const stored = (store: MemoryStore): SessionRelation[] => (store.get(SESSION_RELATIONS_KEY) as SessionRelation[]) ?? []

test.describe('T670 host sessions: drawn under the session that opened them', () => {
    test('a host session opened by a session here hangs under it', async () => {
        const { store, relations } = setup([session('lead', { remote: { host: 'mini', via: 'daemon' } })])
        await hostSessions(store, relations, () => [hostPty('work', 'lead')]).tick()
        expect(stored(store)).toEqual([{ from: 'lead', to: 'work', kind: 'opened', at: 1000, source: 'other-mac' }])
    })

    test('an opener that is not a session here: nothing is recorded', async () => {
        const { store, relations } = setup([session('other')])
        await hostSessions(store, relations, () => [hostPty('work', 'gone')]).tick()
        expect(stored(store)).toEqual([])
        expect((store.get('workspaces') as Workspace[])[0].sessions.map((s) => s.id)).toEqual(['other', 'work'])
    })

    test('a pair the person removed stays removed', async () => {
        const removed: SessionRelation = { from: 'lead', to: 'work', kind: 'opened', at: 5, dismissed: true }
        const { store, relations } = setup([session('lead'), session('work', { remote: { host: 'mini', via: 'daemon', hostOwned: true } })], [removed])
        await hostSessions(store, relations, () => [hostPty('work', 'lead')]).tick()
        expect(stored(store)).toEqual([removed])
        expect(relations.list()).toEqual([])
    })

    test('two looks record one pair', async () => {
        const { store, relations } = setup([session('lead')])
        const host = hostSessions(store, relations, () => [hostPty('work', 'lead')])
        await host.tick()
        await host.tick()
        expect(stored(store)).toHaveLength(1)
    })

    test('a pair already recorded the other way round is left as it is', async () => {
        const manual: SessionRelation = { from: 'work', to: 'lead', kind: 'manual', at: 7 }
        const { store, relations } = setup([session('lead')], [manual])
        await hostSessions(store, relations, () => [hostPty('work', 'lead')]).tick()
        expect(stored(store)).toEqual([manual])
    })

    test('an opener shown later in the same look (both the host’s own) still takes the session under it', async () => {
        const { store, relations } = setup([])
        await hostSessions(store, relations, () => [hostPty('work', 'lead'), hostPty('lead')]).tick()
        expect(relations.list()).toEqual([{ from: 'lead', to: 'work', kind: 'opened', at: 1000, source: 'other-mac' }])
    })

    test('a session shown before this change gets its opener on the next look', async () => {
        const { store, relations } = setup([session('lead'), session('work', { remote: { host: 'mini', via: 'daemon', hostOwned: true } })])
        await hostSessions(store, relations, () => [hostPty('work', 'lead')]).tick()
        expect(relations.list().map((r) => `${r.from}>${r.to}`)).toEqual(['lead>work'])
    })

    test('an opener that shows up later is picked up then', async () => {
        const { store, relations } = setup([])
        const host = hostSessions(store, relations, () => [hostPty('work', 'lead')])
        await host.tick()
        expect(stored(store)).toEqual([])
        addSession(store, session('lead'))
        await host.tick()
        expect(relations.list().map((r) => `${r.from}>${r.to}`)).toEqual(['lead>work'])
    })

    test('r2: a pair the API took apart is not brought back, even after a restart; the API may add it again', async () => {
        const { store, relations } = setup([session('lead')])
        await hostSessions(store, relations, () => [hostPty('work', 'lead')]).tick()
        expect(relations.deleteFromApi('lead', 'work')).toBe('removed')
        expect(stored(store)).toEqual([{ from: 'lead', to: 'work', kind: 'opened', at: 1000, source: 'other-mac', dismissed: true }])
        expect(relations.list()).toEqual([])
        await hostSessions(store, new SessionRelations(store), () => [hostPty('work', 'lead')]).tick()
        expect(relations.list()).toEqual([])
        expect(stored(store)).toHaveLength(1)
        expect(relations.addFromApi('lead', 'work', 2000)).toBe('added')
        expect(stored(store)).toEqual([{ from: 'lead', to: 'work', kind: 'manual', at: 2000, source: 'api' }])
    })

    test('r2: a pair the person removed by hand stays theirs — the API cannot add it back', async () => {
        const { store, relations } = setup([session('lead')])
        await hostSessions(store, relations, () => [hostPty('work', 'lead')]).tick()
        expect(relations.remove('lead', 'work')).toBe(true)
        expect(stored(store)).toEqual([{ from: 'lead', to: 'work', kind: 'opened', at: 1000, dismissed: true }])
        expect(relations.addFromApi('lead', 'work')).toBe('removed_by_user')
        await hostSessions(store, new SessionRelations(store), () => [hostPty('work', 'lead')]).tick()
        expect(relations.list()).toEqual([])
    })

    test('r2: a pair that would close a loop in the tree is not recorded', async () => {
        const chain: SessionRelation[] = [
            { from: 'work', to: 'mid', kind: 'manual', at: 1 },
            { from: 'mid', to: 'lead', kind: 'opened', at: 2 }
        ]
        const { store, relations } = setup([session('lead'), session('mid')], chain)
        await hostSessions(store, relations, () => [hostPty('work', 'lead')]).tick()
        expect(stored(store)).toEqual(chain)
        expect(relations.recordOpenedElsewhere('lead', 'work', store.get('workspaces') as Workspace[])).toBe('would_loop')
    })

    test('r2: a pty naming itself as its opener is skipped', async () => {
        const { store, relations } = setup([session('work', { remote: { host: 'mini', via: 'daemon', hostOwned: true } })])
        await hostSessions(store, relations, () => [hostPty('work', 'work')]).tick()
        expect(stored(store)).toEqual([])
        expect(openersToRelate([hostPty('work', 'work')], new Set(['work']), new Set())).toEqual([])
    })

    test('From other Macs (slice 3a): the same rule', async () => {
        const { store, relations } = setup([session('lead')])
        store.data.sessionsFromOtherMacs = { enabled: true, dismissed: [] }
        const foreign = new ForeignSessions({
            store,
            list: async () => [foreignPty('work', 'lead'), foreignPty('loose', 'elsewhere')],
            open: async (info) => addSession(store, session(info.id, { fromOtherMac: { from: 'MacBook' } })),
            close: () => {},
            relateOpener: (openerId, sessionId) => {
                relations.recordOpenedElsewhere(openerId, sessionId, store.get('workspaces') as Workspace[], 1000)
            }
        })
        await foreign.tick()
        await foreign.tick()
        foreign.stop()
        expect(stored(store)).toEqual([{ from: 'lead', to: 'work', kind: 'opened', at: 1000, source: 'other-mac' }])
    })
})
