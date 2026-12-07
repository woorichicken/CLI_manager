import { test, expect } from '@playwright/test'
import * as hidden from '../../src/renderer/src/components/Map/mapHidden'
import * as store from '../../src/renderer/src/components/Map/mapHiddenStore'
import { sessionForestFor, sessionTreeFor } from '../../src/renderer/src/utils/relatedSessions'
import { aroundMapLayout, forestMapLayout } from '../../src/renderer/src/utils/sessionMap'
import { mapFindMatches } from '../../src/renderer/src/components/Map/mapFindMatch'
import type { SessionRelation, TerminalSession, Workspace } from '../../src/shared/types'

/**
 * T390 — Hide in Map (e1faa547), the pure parts, no Electron.
 *
 * Three units: a project (its worktrees too), a branch (the session and everything under it in the sidebar's tree —
 * `sessionForestFor`), one session. Hidden ids are worked out from everything first, then the Map filters its inputs, so
 * a find, the «+N» notes and the counts never see a hidden session. Named sets are saved, applied and deleted; stored
 * values are read defensively (broken JSON, unknown ids are skipped, nothing is rewritten).
 *
 * Fails on origin/main: components/Map/mapHidden.ts and mapHiddenStore.ts do not exist.
 */

const memory = new Map<string, string>()
test.beforeAll(() => {
    ;(globalThis as unknown as { localStorage: Storage }).localStorage = {
        getItem: (key: string) => memory.get(key) ?? null,
        setItem: (key: string, value: string) => void memory.set(key, value),
        removeItem: (key: string) => void memory.delete(key),
        clear: () => memory.clear(),
        key: () => null,
        get length() { return memory.size }
    }
})

const session = (id: string): TerminalSession => ({ id, name: `S ${id}`, cwd: '/tmp', type: 'regular' }) as TerminalSession
const ws = (id: string, ids: string[], parentWorkspaceId?: string): Workspace =>
    ({ id, name: `W ${id}`, path: `/tmp/${id}`, sessions: ids.map(session), createdAt: 0, ...(parentWorkspaceId ? { parentWorkspaceId } : {}) }) as Workspace
const opened = (from: string, to: string, at: number): SessionRelation => ({ from, to, kind: 'opened', at })

const work = ws('work', ['chief', 'lead-a', 'a1', 'a2', 'lead-b', 'b1'])
const workTree = ws('work-wt', ['wt1'], 'work')
const home = ws('home', ['h1', 'h2', 'loose'])
const workspaces = [work, workTree, home]
const entries = workspaces.flatMap(w => w.sessions.map(s => ({ session: s, workspace: w })))
const relations: SessionRelation[] = [
    opened('chief', 'lead-a', 1), opened('lead-a', 'a1', 2), opened('lead-a', 'a2', 3),
    opened('chief', 'lead-b', 4), opened('lead-b', 'b1', 5), opened('a1', 'wt1', 6), opened('h1', 'h2', 7)
]
const hide = (part: Partial<hidden.MapHide>): hidden.MapHide => ({ ...hidden.NO_HIDE, ...part })
const ids = (set: Set<string>): string[] => [...set].sort()

test.describe('T390 which sessions are hidden', () => {
    test('nothing hidden: the empty set', () => {
        expect(hidden.hiddenSessionIds(hidden.NO_HIDE, workspaces, entries, relations).size).toBe(0)
    })

    test('a project hides its sessions and its worktrees\' sessions, nothing else', () => {
        expect(ids(hidden.hiddenSessionIds(hide({ projects: ['work'] }), workspaces, entries, relations)))
            .toEqual(['a1', 'a2', 'b1', 'chief', 'lead-a', 'lead-b', 'wt1'])
        expect(ids(hidden.hiddenSessionIds(hide({ projects: ['work-wt'] }), workspaces, entries, relations))).toEqual(['wt1'])
        expect(hidden.projectOf(workspaces, 'work-wt')?.id).toBe('work')
    })

    test('a branch hides the session and everything under it in the sidebar tree, across projects', () => {
        expect(ids(hidden.hiddenSessionIds(hide({ branches: ['lead-a'] }), workspaces, entries, relations)))
            .toEqual(['a1', 'a2', 'lead-a', 'wt1'])
        expect(ids(hidden.hiddenSessionIds(hide({ branches: ['b1'] }), workspaces, entries, relations))).toEqual(['b1'])
    })

    test('a branch is read from the tree now: a session opened later under a hidden lead is hidden too', () => {
        const later = ws('work', [...work.sessions.map(s => s.id), 'a3'])
        const more = [later, workTree, home]
        const moreEntries = more.flatMap(w => w.sessions.map(s => ({ session: s, workspace: w })))
        expect(hidden.hiddenSessionIds(hide({ branches: ['lead-a'] }), more, moreEntries, [...relations, opened('lead-a', 'a3', 8)]).has('a3')).toBe(true)
    })

    test('one session hides only itself', () => {
        expect(ids(hidden.hiddenSessionIds(hide({ sessions: ['lead-b'] }), workspaces, entries, relations))).toEqual(['lead-b'])
    })

    test('the three units add up', () => {
        expect(ids(hidden.hiddenSessionIds(hide({ projects: ['home'], branches: ['lead-b'], sessions: ['a2'] }), workspaces, entries, relations)))
            .toEqual(['a2', 'b1', 'h1', 'h2', 'lead-b', 'loose'])
    })

    test('closed sessions and deleted workspaces in the stored value are skipped', () => {
        expect(hidden.hiddenSessionIds(hide({ projects: ['gone'], branches: ['closed'], sessions: ['nope'] }), workspaces, entries, relations).size).toBe(0)
    })

    test('the Around centre is kept; the rest goes', () => {
        const set = hidden.hiddenSessionIds(hide({ branches: ['lead-a'] }), workspaces, entries, relations)
        const shown = hidden.withoutHiddenSessions(workspaces, set, 'lead-a')
        const left = shown.flatMap(w => w.sessions.map(s => s.id))
        expect(left).toContain('lead-a')
        expect(left).not.toContain('a1')
        expect(left).not.toContain('wt1')
        expect(hidden.withoutHiddenSessions(workspaces, new Set(), null)).toBe(workspaces)
    })

    test('the forest drawn without them: no hidden pill, every line ends on a drawn pill, a find never counts them', () => {
        const set = hidden.hiddenSessionIds(hide({ branches: ['lead-a'] }), workspaces, entries, relations)
        const kept = entries.filter(entry => !set.has(entry.session.id))
        const forest = sessionForestFor(relations, kept)
        const layout = forestMapLayout(forest.rows.map(row => ({ id: row.session.id, depth: row.depth })), forest.unlinked.map(e => e.session.id), relations)
        const drawn = new Set(layout.nodes.map(n => n.id))
        for (const id of set) expect(drawn.has(id)).toBe(false)
        for (const edge of layout.edges) {
            expect(drawn.has(edge.from), `${edge.from} → ${edge.to}`).toBe(true)
            expect(drawn.has(edge.to), `${edge.from} → ${edge.to}`).toBe(true)
        }
        const names = new Map(entries.map(e => [e.session.id, e.session.name]))
        expect(mapFindMatches(layout.nodes, names, 'S a1')).toEqual([])
        expect(mapFindMatches(layout.nodes, names, 'S b1')).toEqual(['b1'])
    })
})

test.describe('T390 Around counts', () => {
    test('«+N below» and «+N above» do not count hidden sessions', () => {
        const deep = ws('deep', ['top', 'mid', 'centre', 'kid', 'g1', 'g2'])
        const rel = [opened('top', 'mid', 1), opened('mid', 'centre', 2), opened('centre', 'kid', 3), opened('kid', 'g1', 4), opened('kid', 'g2', 5)]
        const deepEntries = deep.sessions.map(s => ({ session: s, workspace: deep }))
        const around = (hiddenPart: Partial<hidden.MapHide>) => {
            const set = hidden.hiddenSessionIds(hide(hiddenPart), [deep], deepEntries, rel)
            const bridged = new Set(set)
            bridged.delete('centre')
            const tree = sessionTreeFor(hidden.bridgedRelations(rel, bridged, new Set(deep.sessions.map(s => s.id))), 'centre', hidden.withoutHiddenSessions([deep], set, 'centre'))
            return aroundMapLayout(tree, 'centre', 'all', 1000)
        }
        const plain = around({})
        expect(plain.belowNotes.map(n => [n.id, n.count])).toEqual([['kid', 2]])
        expect(plain.aboveNote?.count).toBe(1)
        expect(around({ sessions: ['g1'] }).belowNotes.map(n => [n.id, n.count])).toEqual([['kid', 1]])
        expect(around({ branches: ['g1'], sessions: ['g2'] }).belowNotes).toEqual([])
        expect(around({ sessions: ['top'] }).aboveNote).toBeNull()
        const skipKid = around({ sessions: ['kid'] })
        expect(skipKid.nodes.map(n => n.id).sort()).toEqual(['centre', 'g1', 'g2', 'mid'])
        expect(skipKid.belowNotes).toEqual([])
        const skipMid = around({ sessions: ['mid'] })
        expect(skipMid.nodes.map(n => n.id).sort()).toEqual(['centre', 'kid', 'top'])
        expect(skipMid.aboveNote).toBeNull()
        const hiddenCentre = around({ projects: ['deep'] })
        expect(hiddenCentre.nodes.map(n => n.id)).toEqual(['centre'])
    })
})

test.describe('T390 one session hidden in a chain: what is under it moves up to the nearest shown session', () => {
    const present = new Set(entries.map(e => e.session.id))
    const bridge = (ids: string[]) => hidden.bridgedRelations(relations, new Set(ids), present)

    test('All: lead A hidden alone — its workers sit under the chief, their own child stays under them', () => {
        const kept = entries.filter(e => e.session.id !== 'lead-a')
        const forest = sessionForestFor(bridge(['lead-a']), kept)
        const depth = new Map(forest.rows.map(row => [row.session.id, row.depth]))
        expect(depth.get('chief')).toBe(0)
        expect(depth.get('a1')).toBe(1)
        expect(depth.get('a2')).toBe(1)
        expect(depth.get('wt1')).toBe(2)
        expect(forest.unlinked.map(e => e.session.id)).not.toContain('a1')
    })

    test('All: two in a row hidden (lead A and a1) — wt1 goes up to the chief', () => {
        const kept = entries.filter(e => !['lead-a', 'a1'].includes(e.session.id))
        const depth = new Map(sessionForestFor(bridge(['lead-a', 'a1']), kept).rows.map(row => [row.session.id, row.depth]))
        expect(depth.get('wt1')).toBe(1)
        expect(depth.get('a2')).toBe(1)
    })

    test('Around a1 with lead A hidden: the chief above, a2 beside, wt1 below', () => {
        const set = new Set(['lead-a'])
        const tree = sessionTreeFor(bridge(['lead-a']), 'a1', hidden.withoutHiddenSessions(workspaces, set, 'a1'))
        expect(tree.ancestors.map(e => [e.session.id, e.depth])).toEqual([['chief', 1]])
        expect(tree.siblings.map(e => e.session.id).sort()).toEqual(['a2', 'lead-b'])
        expect(tree.descendants.map(e => [e.session.id, e.depth])).toEqual([['wt1', 1]])
    })

    test('nothing hidden: the relations as they were', () => {
        expect(hidden.bridgedRelations(relations, new Set(), present)).toBe(relations)
    })

    test('the count: listed hidden sessions and hidden single sessions now alive, the centre left out, dead ids none', () => {
        const set = hidden.hiddenSessionIds(hide({ branches: ['lead-a'], sessions: ['gone'] }), workspaces, entries, relations)
        expect(hidden.countHidden(set, hide({ branches: ['lead-a'], sessions: ['gone'] }), entries, null)).toBe(4)
        expect(hidden.countHidden(set, hide({ branches: ['lead-a'] }), entries, 'lead-a')).toBe(3)
        const dead = hide({ projects: ['ws-gone'], sessions: ['gone'] })
        expect(hidden.countHidden(hidden.hiddenSessionIds(dead, workspaces, entries, relations), dead, entries, null)).toBe(0)
    })
})

test.describe('T390 named sets', () => {
    test('saved, found by its value (any order), replaced by the same name, deleted', () => {
        const a = hide({ projects: ['work'], sessions: ['h2'] })
        let sets = hidden.savedFocusSets([], '  집  ', a)
        expect(sets).toEqual([{ name: '집', hide: a }])
        expect(hidden.focusSetFor(sets, hide({ sessions: ['h2'], projects: ['work'] }))?.name).toBe('집')
        expect(hidden.focusSetFor(sets, hide({ projects: ['work'] }))).toBeUndefined()
        expect(hidden.focusSetFor(sets, hidden.NO_HIDE)).toBeUndefined()
        sets = hidden.savedFocusSets(sets, 'Office', hide({ projects: ['home'] }))
        sets = hidden.savedFocusSets(sets, 'office', hide({ branches: ['lead-b'] }))
        expect(sets.map(s => s.name)).toEqual(['집', 'office'])
        expect(sets[1].hide.branches).toEqual(['lead-b'])
        expect(hidden.savedFocusSets(sets, '   ', a)).toEqual(sets)
        expect(hidden.withoutFocusSet(sets, 'OFFICE').map(s => s.name)).toEqual(['집'])
    })

    test('stored values read defensively', () => {
        expect(hidden.readMapHide(null)).toEqual(hidden.NO_HIDE)
        expect(hidden.readMapHide('{not json')).toEqual(hidden.NO_HIDE)
        expect(hidden.readMapHide('[1,2]')).toEqual(hidden.NO_HIDE)
        expect(hidden.readMapHide('{"projects":["a","a",3,""],"branches":"x","sessions":[null,"s"]}'))
            .toEqual({ projects: ['a'], branches: [], sessions: ['s'] })
        expect(hidden.readFocusSets('{"name":"x"}')).toEqual([])
        expect(hidden.readFocusSets('[{"name":"집","hide":{"projects":["w"]}},{"name":""},{"hide":{}},5,{"name":"집","hide":{}},{"name":"b","hide":"bad"}]'))
            .toEqual([{ name: '집', hide: { projects: ['w'], branches: [], sessions: [] } }, { name: 'b', hide: hidden.NO_HIDE }])
    })
})

test.describe('T390 the store (localStorage only)', () => {
    test.beforeEach(() => {
        memory.clear()
        store.reloadMapHiddenForTest()
    })

    test('hide, save as, none, apply again, delete — written to its own two keys', () => {
        let heard = 0
        const stop = store.subscribeMapHidden(() => { heard++ })
        store.hideInMap('branch', 'lead-a')
        store.hideInMap('branch', 'lead-a')
        store.hideInMap('project', 'home')
        expect(store.mapHiddenState().hide).toEqual({ projects: ['home'], branches: ['lead-a'], sessions: [] })
        expect(JSON.parse(memory.get(store.MAP_HIDE_KEY)!)).toEqual({ projects: ['home'], branches: ['lead-a'], sessions: [] })
        store.saveMapFocus('집')
        expect(JSON.parse(memory.get(store.MAP_FOCUS_SETS_KEY)!)).toEqual([{ name: '집', hide: { projects: ['home'], branches: ['lead-a'], sessions: [] } }])
        store.showAllInMap()
        expect(memory.has(store.MAP_HIDE_KEY)).toBe(false)
        expect(hidden.hideIsEmpty(store.mapHiddenState().hide)).toBe(true)
        store.applyMapFocus('집')
        expect(hidden.focusSetFor(store.mapHiddenState().sets, store.mapHiddenState().hide)?.name).toBe('집')
        store.reloadMapHiddenForTest()
        expect(store.mapHiddenState().hide.branches).toEqual(['lead-a'])
        store.deleteMapFocus('집')
        expect(store.mapHiddenState().sets).toEqual([])
        expect(store.mapHiddenState().hide.branches).toEqual(['lead-a'])
        expect([...memory.keys()].sort()).toEqual([store.MAP_FOCUS_SETS_KEY, store.MAP_HIDE_KEY].sort())
        stop()
        expect(heard).toBe(6)
    })

    test('a broken stored value starts empty and is not rewritten until something changes', () => {
        memory.set(store.MAP_HIDE_KEY, '{oops')
        memory.set(store.MAP_FOCUS_SETS_KEY, 'nope')
        expect(store.mapHiddenState()).toEqual({ hide: hidden.NO_HIDE, sets: [] })
        expect(memory.get(store.MAP_HIDE_KEY)).toBe('{oops')
    })
})
