import { test, expect } from '@playwright/test'
import { SessionRelations, SESSION_RELATIONS_KEY, RelationStore } from '../../src/main/SessionRelations'
import { EventEmitter } from 'events'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import type { SessionRelation } from '../../src/shared/types'

/**
 * T462 — 「1->2->3일때, 2를 지우면 1->3이 되어야하는데, 그게 아니라, 부모 세션이 없어짐」 (fb-1212 39d95d19).
 *
 * A closing session's tree children hang on to its tree parents — the sidebar Tree's rule (`splitTreeRelations`: a
 * hand-added parent beats an opener, removed pairs left out) and the Map's hiding rule (`bridgedRelations`: every
 * parent × every child). The new pair keeps the child pair's kind, time and source, and drops its anchor. A pair the
 * two already have, removed ones too, is left alone. Handing over (`DELETE …?handTo=`) does not bridge: the heir takes
 * the place. No Electron: the store is a plain object, as in T34.
 * Fails on the code before this change: `forget` dropped every pair the closing session was in.
 */

class MemoryStore implements RelationStore {
    readonly data: Record<string, unknown> = {}
    get(key: string): unknown {
        return this.data[key]
    }
    set(key: string, value: unknown): void {
        this.data[key] = JSON.parse(JSON.stringify(value))
    }
}

const seeded = (relations: SessionRelation[]): { store: MemoryStore; relations: SessionRelations } => {
    const store = new MemoryStore()
    store.data[SESSION_RELATIONS_KEY] = relations
    return { store, relations: new SessionRelations(store) }
}
const stored = (store: MemoryStore): SessionRelation[] => store.data[SESSION_RELATIONS_KEY] as SessionRelation[]
const byPair = (list: SessionRelation[]): SessionRelation[] => [...list].sort((a, b) => `${a.from}>${a.to}`.localeCompare(`${b.from}>${b.to}`))

test.describe('T462 a closed session hands its children to its parent (fb-1212 39d95d19)', () => {
    test('1 → 2 → 3: closing 2 leaves 1 → 3, with the time and kind of 2 → 3', () => {
        const { store, relations } = seeded([
            { from: 'one', to: 'two', kind: 'opened', at: 100 },
            { from: 'two', to: 'three', kind: 'opened', at: 200 }
        ])
        relations.forget('two')
        expect(stored(store)).toEqual([{ from: 'one', to: 'three', kind: 'opened', at: 200 }])
        expect(new SessionRelations(store).list()).toEqual([{ from: 'one', to: 'three', kind: 'opened', at: 200 }])
    })

    test('a root that closes leaves its children as roots, as before', () => {
        const { store, relations } = seeded([
            { from: 'one', to: 'two', kind: 'opened', at: 100 },
            { from: 'one', to: 'three', kind: 'manual', at: 110 }
        ])
        relations.forget('one')
        expect(stored(store)).toEqual([])
    })

    test('every tree child goes to every tree parent; the kind, time and source of the child pair are kept', () => {
        const { store, relations } = seeded([
            { from: 'p1', to: 'x', kind: 'opened', at: 10 },
            { from: 'p2', to: 'x', kind: 'connected', at: 20 },
            { from: 'x', to: 'c1', kind: 'opened', at: 30 },
            { from: 'x', to: 'c2', kind: 'manual', at: 40, source: 'api' }
        ])
        relations.forget('x')
        expect(byPair(stored(store))).toEqual([
            { from: 'p1', to: 'c1', kind: 'opened', at: 30 },
            { from: 'p1', to: 'c2', kind: 'manual', at: 40, source: 'api' },
            { from: 'p2', to: 'c1', kind: 'opened', at: 30 },
            { from: 'p2', to: 'c2', kind: 'manual', at: 40, source: 'api' }
        ])
    })

    test('a hand-added parent beats the opener: the children go to it alone', () => {
        const { store, relations } = seeded([
            { from: 'opener', to: 'x', kind: 'opened', at: 10 },
            { from: 'hand', to: 'x', kind: 'manual', at: 20 },
            { from: 'x', to: 'kid', kind: 'opened', at: 30 }
        ])
        relations.forget('x')
        expect(stored(store)).toEqual([{ from: 'hand', to: 'kid', kind: 'opened', at: 30 }])
    })

    test('a child that sits under another hand-added parent is not moved', () => {
        const { store, relations } = seeded([
            { from: 'top', to: 'x', kind: 'opened', at: 10 },
            { from: 'x', to: 'kid', kind: 'opened', at: 20 },
            { from: 'elsewhere', to: 'kid', kind: 'manual', at: 30 }
        ])
        relations.forget('x')
        expect(stored(store)).toEqual([{ from: 'elsewhere', to: 'kid', kind: 'manual', at: 30 }])
    })

    test('a pair removed by hand is neither a parent nor a child, and stays removed', () => {
        const { store, relations } = seeded([
            { from: 'top', to: 'x', kind: 'opened', at: 10 },
            { from: 'gone', to: 'x', kind: 'manual', at: 15, dismissed: true },
            { from: 'x', to: 'kid', kind: 'opened', at: 20 },
            { from: 'x', to: 'cut', kind: 'opened', at: 25, dismissed: true },
            { from: 'top', to: 'kid', kind: 'manual', at: 5, dismissed: true }
        ])
        relations.forget('x')
        // top ↔ kid was removed by the person: not brought back, not doubled
        expect(stored(store)).toEqual([{ from: 'top', to: 'kid', kind: 'manual', at: 5, dismissed: true }])
        expect(relations.list()).toEqual([])
    })

    test('a pair the two already have, in either direction, is left as it is', () => {
        const { store, relations } = seeded([
            { from: 'top', to: 'x', kind: 'opened', at: 10 },
            { from: 'x', to: 'kid', kind: 'opened', at: 20 },
            { from: 'kid', to: 'top', kind: 'manual', at: 5 }
        ])
        relations.forget('x')
        expect(stored(store)).toEqual([{ from: 'kid', to: 'top', kind: 'manual', at: 5 }])
    })

    test('a reply thread loses its anchor when it moves up, and the API still may not take it apart (#356 review 2)', () => {
        const { store, relations } = seeded([
            { from: 'top', to: 'parent', kind: 'opened', at: 10 },
            { from: 'parent', to: 'thread', kind: 'opened', at: 20, anchor: { turnTs: '2026-12-12T00:00:00.000Z', turnIndex: 3 } }
        ])
        relations.forget('parent')
        expect(stored(store)).toEqual([{ from: 'top', to: 'thread', kind: 'opened', at: 20, fromReplyThread: true }])
        expect(relations.deleteFromApi('top', 'thread')).toBe('reply_thread')
        // moved up once more, still the person's
        relations.recordOpened('root', 'top', 5)
        relations.forget('top')
        expect(relations.deleteFromApi('root', 'thread')).toBe('reply_thread')
        // a pair the API opened moves up as the API's
        const api = seeded([
            { from: 'lead', to: 'mid', kind: 'opened', at: 1 },
            { from: 'mid', to: 'worker', kind: 'opened', at: 2 }
        ]).relations
        api.forget('mid')
        expect(api.deleteFromApi('lead', 'worker')).toBe('removed')
        // a dragged pair moves up as the person's
        const hand = seeded([
            { from: 'lead', to: 'mid', kind: 'opened', at: 1 },
            { from: 'mid', to: 'kid', kind: 'manual', at: 2 }
        ]).relations
        hand.forget('mid')
        expect(hand.deleteFromApi('lead', 'kid')).toBe('added_by_user')
    })

    test('a parent that no longer exists is not one', () => {
        const { store, relations } = seeded([
            { from: 'dead', to: 'x', kind: 'manual', at: 30 },
            { from: 'live', to: 'x', kind: 'opened', at: 10 },
            { from: 'x', to: 'kid', kind: 'opened', at: 20 }
        ])
        relations.forget('x', { present: new Set(['x', 'live', 'kid']) })
        // the dead hand-added parent would win the tree; gone, the opener is the parent
        expect(stored(store)).toEqual([{ from: 'live', to: 'kid', kind: 'opened', at: 20 }])
    })

    test('handing over does not bridge: the heir took the place', () => {
        const { store, relations } = seeded([
            { from: 'top', to: 'x', kind: 'opened', at: 10 },
            { from: 'x', to: 'kid', kind: 'opened', at: 20 }
        ])
        expect(relations.inherit('x', 'heir')).toBe(2)
        relations.forget('x', { bridge: false })
        expect(byPair(stored(store))).toEqual([
            { from: 'heir', to: 'kid', kind: 'opened', at: 20 },
            { from: 'top', to: 'heir', kind: 'opened', at: 10 }
        ])
    })

    test('End All, top first or bottom first: no pair names a closed session, the rest hang under the top', () => {
        const chain = (): SessionRelation[] => [
            { from: 'one', to: 'two', kind: 'opened', at: 1 },
            { from: 'two', to: 'three', kind: 'opened', at: 2 },
            { from: 'three', to: 'four', kind: 'opened', at: 3 },
            { from: 'two', to: 'side', kind: 'manual', at: 4 }
        ]
        for (const order of [['two', 'three', 'four', 'side'], ['side', 'four', 'three', 'two'], ['three', 'two', 'side', 'four']]) {
            const { store, relations } = seeded(chain())
            for (const id of order) relations.forget(id)
            expect(stored(store), order.join(',')).toEqual([])
        }
        // part of a chain ended: what is left hangs under one, once
        const { store, relations } = seeded(chain())
        relations.forget('two')
        relations.forget('three')
        expect(byPair(stored(store))).toEqual([
            { from: 'one', to: 'four', kind: 'opened', at: 3 },
            { from: 'one', to: 'side', kind: 'manual', at: 4 }
        ])
    })

    test('a ring does not loop or double: closing one of a → b → c → a leaves c → a … a, b gone', () => {
        const { store, relations } = seeded([
            { from: 'a', to: 'b', kind: 'opened', at: 1 },
            { from: 'b', to: 'c', kind: 'opened', at: 2 },
            { from: 'c', to: 'a', kind: 'opened', at: 3 }
        ])
        relations.forget('b')
        // a → c would pair a and c twice: c → a is there already
        expect(stored(store)).toEqual([{ from: 'c', to: 'a', kind: 'opened', at: 3 }])
    })

    test('closing through the service reads the stored sessions a fixed number of times, however many pairs there are (#356 review 1)', () => {
        const reads = (pairs: number): number => {
            const sessions = Array.from({ length: pairs + 2 }, (_, i) => ({ id: `s${i}`, name: `S${i}`, cwd: '/w' }))
            const data: Record<string, unknown> = {
                workspaces: [{ id: 'w1', name: 'W1', path: '/w', sessions }],
                [SESSION_RELATIONS_KEY]: [
                    { from: 's0', to: 's1', kind: 'opened', at: 1 },
                    ...Array.from({ length: pairs }, (_, i) => ({ from: 's1', to: `s${i + 2}`, kind: 'opened', at: i + 2 }))
                ]
            }
            let workspaceReads = 0
            const store = {
                get: (key: string) => {
                    if (key === 'workspaces') workspaceReads++
                    return JSON.parse(JSON.stringify(data[key] ?? null)) ?? undefined
                },
                set: (key: string, value: unknown) => void (data[key] = value)
            }
            const quiet = new Proxy({}, { get: () => () => false })
            const service = new ControlApiService({
                store,
                terminals: new Proxy({ events: new EventEmitter() }, { get: (t, k) => (k in t ? (t as Record<string | symbol, unknown>)[k] : () => false) }),
                mirror: quiet,
                broadcast: () => {},
                hookStatus: () => null,
                relations: new SessionRelations(store),
                sessionFolders: { list: () => [] },
                inbox: quiet,
                checklists: quiet
            } as unknown as ControlApiDeps)
            const before = workspaceReads
            service.closeSession('s1')
            const closing = workspaceReads - before
            const pairsLeft = (data[SESSION_RELATIONS_KEY] as SessionRelation[]).filter(r => r.from === 's0').length
            expect(pairsLeft).toBe(pairs)
            const forgetBefore = workspaceReads
            service.forgetSession('s2')
            return closing + (workspaceReads - forgetBefore)
        }
        expect(reads(56)).toBe(reads(2))
        expect(reads(56)).toBeLessThanOrEqual(8)
    })

    test('nothing to bridge or forget writes nothing', () => {
        const { store, relations } = seeded([{ from: 'one', to: 'two', kind: 'opened', at: 1 }])
        let writes = 0
        const set = store.set.bind(store)
        store.set = (key, value) => {
            writes++
            set(key, value)
        }
        relations.forget('nobody')
        expect(writes).toBe(0)
    })
})
