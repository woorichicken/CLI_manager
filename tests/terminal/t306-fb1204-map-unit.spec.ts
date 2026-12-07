import { test, expect } from '@playwright/test'
import { stepTabRow, tabRow } from '../../src/shared/sessionTabs'
import { SessionFolders, SESSION_FOLDERS_KEY } from '../../src/main/SessionFolders'
import type { SessionFolder } from '../../src/shared/types'
import { folderDropPlace, moveSessionFolder } from '../../src/renderer/src/components/Sidebar/sessionFolderDrag'
import { MAP_HISTORY_MAX, popMapHistory, pushMapHistory } from '../../src/renderer/src/components/Map/useMapHistory'
import { mapFindMatches, scrollToMapNode, stepMapFind } from '../../src/renderer/src/components/Map/mapFindMatch'

/**
 * T306 — fb-1204 map bundle, the pure parts (no Electron).
 *
 * e4f2392b: ⌘⇧. / ⌘⇧, step over the whole tab row, page tabs included (`stepTabRow`).
 * d1e412b7: a session folder dropped before / after another (`moveSessionFolder`) and main's `reorder`.
 * 71fef679: the Map's centre history (`pushMapHistory` / `popMapHistory`).
 * cc5b1e47: Find in the Map (`mapFindMatches` · `stepMapFind` · `scrollToMapNode`).
 *
 * Fails on the code before this change: none of these exist.
 */

test.describe('T306 stepTabRow (e4f2392b)', () => {
    const row = tabRow(['a', 'b', 'c'], [{ id: 'app:board', slot: { after: 'a', before: 'b', index: 1 } }, { id: 'app:map' }])

    test('the row as drawn: a · Board · b · c · Map', () => {
        expect(row.map(entry => entry.id)).toEqual(['a', 'app:board', 'b', 'c', 'app:map'])
    })

    test('a session tab steps onto a page tab and on', () => {
        expect(stepTabRow(row, 'a', 1)).toEqual({ kind: 'page', id: 'app:board' })
        expect(stepTabRow(row, 'app:board', 1)).toEqual({ kind: 'session', id: 'b' })
        expect(stepTabRow(row, 'c', 1)).toEqual({ kind: 'page', id: 'app:map' })
    })

    test('round the ends both ways', () => {
        expect(stepTabRow(row, 'app:map', 1)).toEqual({ kind: 'session', id: 'a' })
        expect(stepTabRow(row, 'a', -1)).toEqual({ kind: 'page', id: 'app:map' })
        expect(stepTabRow(row, 'b', -1)).toEqual({ kind: 'page', id: 'app:board' })
    })

    test('from outside the row it starts at an end; nothing to step to is null', () => {
        expect(stepTabRow(row, 'zzz', 1)).toEqual({ kind: 'session', id: 'a' })
        expect(stepTabRow(row, null, -1)).toEqual({ kind: 'page', id: 'app:map' })
        expect(stepTabRow([], 'a', 1)).toBeNull()
        expect(stepTabRow(tabRow(['a'], []), 'a', 1)).toBeNull()
    })

    test('session tabs off: page tabs alone still step', () => {
        const pages = tabRow([], [{ id: 'app:board' }, { id: 'app:map' }])
        expect(stepTabRow(pages, 'app:board', 1)).toEqual({ kind: 'page', id: 'app:map' })
        expect(stepTabRow(pages, 'some-session', 1)).toEqual({ kind: 'page', id: 'app:board' })
    })
})

test.describe('T306 moveSessionFolder (d1e412b7)', () => {
    const ids = ['f1', 'f2', 'f3', 'f4']
    test('before / after the target, by its id', () => {
        expect(moveSessionFolder(ids, 'f4', 'f1', 'before')).toEqual(['f4', 'f1', 'f2', 'f3'])
        expect(moveSessionFolder(ids, 'f1', 'f3', 'after')).toEqual(['f2', 'f3', 'f1', 'f4'])
        expect(moveSessionFolder(ids, 'f1', 'f4', 'after')).toEqual(['f2', 'f3', 'f4', 'f1'])
        expect(moveSessionFolder(ids, 'f3', 'f2', 'before')).toEqual(['f1', 'f3', 'f2', 'f4'])
    })
    test('no move returns the same array: itself, unknown ids, the place it holds', () => {
        expect(moveSessionFolder(ids, 'f2', 'f2', 'after')).toBe(ids)
        expect(moveSessionFolder(ids, 'nope', 'f2', 'after')).toBe(ids)
        expect(moveSessionFolder(ids, 'f2', 'nope', 'after')).toBe(ids)
        expect(moveSessionFolder(ids, 'f2', 'f1', 'after')).toBe(ids)
        expect(moveSessionFolder(ids, 'f2', 'f3', 'before')).toBe(ids)
    })
    test('upper half of a heading is before, lower half after', () => {
        expect(folderDropPlace(104, { top: 100, height: 20 })).toBe('before')
        expect(folderDropPlace(110, { top: 100, height: 20 })).toBe('after')
        expect(folderDropPlace(118, { top: 100, height: 20 })).toBe('after')
    })
})

test.describe('T306 SessionFolders.reorder (d1e412b7)', () => {
    const folder = (id: string): SessionFolder => ({ id, name: id.toUpperCase(), isExpanded: true, createdAt: 1 })
    const store = (folders: SessionFolder[]) => {
        const data: Record<string, unknown> = { [SESSION_FOLDERS_KEY]: folders, workspaces: [] }
        let writes = 0
        return {
            get: (key: string) => data[key],
            set: (key: string, value: unknown) => { writes++; data[key] = value },
            writes: () => writes
        }
    }
    test('stores the order named', () => {
        const s = store([folder('a'), folder('b'), folder('c')])
        expect(new SessionFolders(s).reorder(['c', 'a', 'b'])).toBe(true)
        expect((s.get(SESSION_FOLDERS_KEY) as SessionFolder[]).map(f => f.id)).toEqual(['c', 'a', 'b'])
    })
    test('a folder the window did not name stays, after the named ones; gone or repeated ids are skipped', () => {
        const s = store([folder('a'), folder('b'), folder('api-made'), folder('c')])
        expect(new SessionFolders(s).reorder(['c', 'gone', 'a', 'c', 'b'])).toBe(true)
        expect((s.get(SESSION_FOLDERS_KEY) as SessionFolder[]).map(f => f.id)).toEqual(['c', 'a', 'b', 'api-made'])
    })
    test('the same order writes nothing', () => {
        const s = store([folder('a'), folder('b')])
        expect(new SessionFolders(s).reorder(['a', 'b'])).toBe(false)
        expect(s.writes()).toBe(0)
    })
})

test.describe('T306 Map centre history (71fef679)', () => {
    const at = (around: string | null) => ({ around, view: 'map' as const })
    test('push keeps the latest MAP_HISTORY_MAX', () => {
        let stack = [] as ReturnType<typeof pushMapHistory>
        for (let i = 0; i < MAP_HISTORY_MAX + 5; i++) stack = pushMapHistory(stack, at(`s${i}`))
        expect(stack).toHaveLength(MAP_HISTORY_MAX)
        expect(stack[stack.length - 1].around).toBe(`s${MAP_HISTORY_MAX + 4}`)
        expect(stack[0].around).toBe('s5')
    })
    test('pop gives the latest entry still there; All sessions always is', () => {
        const stack = [at(null), at('a'), at('closed')]
        const exists = (id: string) => id !== 'closed'
        const first = popMapHistory(stack, exists)!
        expect(first.to).toEqual(at('a'))
        expect(first.rest).toEqual([at(null)])
        const second = popMapHistory(first.rest, exists)!
        expect(second.to).toEqual(at(null))
        expect(second.rest).toEqual([])
        expect(popMapHistory([], exists)).toBeNull()
        // the centre closed and the Map fell to All sessions: an All sessions entry is no Back
        expect(popMapHistory([at(null), at('closed')], exists, null)).toBeNull()
        expect(popMapHistory([at('a'), at(null), at('closed')], exists, null)!.to).toEqual(at('a'))
        expect(popMapHistory([at('closed')], exists)).toBeNull()
    })
})

test.describe('T306 Find in the Map (cc5b1e47)', () => {
    const nodes = [
        { id: 'n1', x: 400, y: 100, width: 200 },
        { id: 'n2', x: 20, y: 300, width: 200 },
        { id: 'n3', x: 20, y: 100, width: 200 },
        { id: 'n4', x: 400, y: 300, width: 200 }
    ]
    const names = new Map([['n1', '이벤트 팀장'], ['n2', 'Event web'], ['n3', '이벤트 인스타'], ['n4', 'CLI 팀장']])
    test('every word, case ignored, in reading order (top to bottom, then left to right)', () => {
        expect(mapFindMatches(nodes, names, '이벤트')).toEqual(['n3', 'n1'])
        expect(mapFindMatches(nodes, names, '팀장')).toEqual(['n1', 'n4'])
        expect(mapFindMatches(nodes, names, 'EVENT')).toEqual(['n2'])
        expect(mapFindMatches(nodes, names, '이벤트 팀장')).toEqual(['n1'])
        expect(mapFindMatches(nodes, names, '   ')).toEqual([])
        expect(mapFindMatches(nodes, names, 'nothing')).toEqual([])
    })
    test('next and previous go round', () => {
        expect(stepMapFind(3, 0, 1)).toBe(1)
        expect(stepMapFind(3, 2, 1)).toBe(0)
        expect(stepMapFind(3, 0, -1)).toBe(2)
        expect(stepMapFind(0, 0, 1)).toBe(0)
    })
    test('the scroll puts the pill in the middle at the zoom on screen, never below 0', () => {
        const box = { clientWidth: 800, clientHeight: 400 }
        expect(scrollToMapNode({ x: 1000, y: 900, width: 200 }, 1, box)).toEqual({ left: 700, top: 700 })
        expect(scrollToMapNode({ x: 1000, y: 900, width: 200 }, 2, box)).toEqual({ left: 1800, top: 1600 })
        expect(scrollToMapNode({ x: 10, y: 20, width: 100 }, 1, box)).toEqual({ left: 0, top: 0 })
    })
})
