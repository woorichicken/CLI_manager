import { test, expect } from '@playwright/test'
import { moveInTabRow, showSessionTabs, splitTabRow, tabRow, closeSessionTab, openSessionTab, type PageTabSlot, type SessionTabsState, type TabRowItem } from '../../src/shared/sessionTabs'
import { MAP_ZOOM_MAX, MAP_ZOOM_MIN, nextMapZoom, scrollKeepingPoint, wheelMapZoom } from '../../src/renderer/src/utils/mapZoom'

/**
 * T269 unit — fb-1203 without Electron.
 *
 * d9eeace2: page tabs (Board, Map, System Monitor, Plugins, a plugin's page) can sit anywhere among the session tabs.
 * `tabRow` lays out the row, `moveInTabRow` + `splitTabRow` turn a drop into the session order and the page slots.
 * A slot survives what happens to the session tabs around it: a preview tab replaced in place, a neighbour closed,
 * a new tab opened next to it, session tabs turned off.
 *
 * 942dddd9: the Map's zoom steps, wheel zoom and the scroll that keeps the pointer's point still.
 * The app side is T270 (drag) and T271 (Map zoom).
 */

const ids = (row: TabRowItem[]): string[] => row.map((entry) => (entry.kind === 'page' ? `[${entry.id}]` : entry.id))

/** A page dropped at `toIndex` of the row, the way the tab bar does it. */
function dropPage(sessions: string[], pages: Array<{ id: string; slot?: PageTabSlot }>, id: string, toIndex: number) {
    const next = moveInTabRow(tabRow(sessions, pages), id, toIndex)
    return splitTabRow(next)
}

test.describe('T269 tab row', () => {
    test('page tabs without a slot come after the session tabs, in the order they opened', () => {
        expect(ids(tabRow(['a', 'b'], [{ id: 'app:board' }, { id: 'app:map' }]))).toEqual(['a', 'b', '[app:board]', '[app:map]'])
        expect(ids(tabRow([], [{ id: 'app:board' }]))).toEqual(['[app:board]'])
        expect(ids(tabRow(['a'], []))).toEqual(['a'])
    })

    test('dropping a page tab between session tabs gives it a slot there', () => {
        const pages = [{ id: 'app:board' }]
        const split = dropPage(['a', 'b', 'c'], pages, 'app:board', 1)
        expect(split.sessionIds).toEqual(['a', 'b', 'c'])
        expect(split.pages).toEqual([{ id: 'app:board', slot: { after: 'a', before: 'b', index: 1 } }])
        expect(ids(tabRow(['a', 'b', 'c'], split.pages))).toEqual(['a', '[app:board]', 'b', 'c'])
        // to the very front
        const first = dropPage(['a', 'b'], pages, 'app:board', 0)
        expect(first.pages[0].slot).toEqual({ after: null, before: 'a', index: 0 })
        expect(ids(tabRow(['a', 'b'], first.pages))).toEqual(['[app:board]', 'a', 'b'])
    })

    test('a session tab dragged past a page tab: its own list index, and the page stays where it was', () => {
        const pages = [{ id: 'app:map', slot: { after: 'a', before: 'b', index: 1 } as PageTabSlot }]
        const row = tabRow(['a', 'b', 'c'], pages)
        expect(ids(row)).toEqual(['a', '[app:map]', 'b', 'c'])
        // drag «c» to the row's index 1 (between a and the Map)
        const split = splitTabRow(moveInTabRow(row, 'c', 1))
        expect(split.sessionIds).toEqual(['a', 'c', 'b'])
        expect(split.sessionIds.indexOf('c'), 'session index, not the row index').toBe(1)
        expect(ids(tabRow(split.sessionIds, split.pages))).toEqual(['a', 'c', '[app:map]', 'b'])
    })

    test('two page tabs reorder among themselves; their order is kept for the same place', () => {
        const pages = [{ id: 'app:board' }, { id: 'app:map' }]
        const split = dropPage(['a'], pages, 'app:map', 1)
        expect(split.pages.map((page) => page.id)).toEqual(['app:map', 'app:board'])
        expect(ids(tabRow(['a'], split.pages))).toEqual(['a', '[app:map]', '[app:board]'])
    })

    test('session tabs off: the row is the page tabs alone and they still reorder', () => {
        const pages = [{ id: 'app:board' }, { id: 'app:map' }, { id: 'hello-todos' }]
        const split = dropPage([], pages, 'hello-todos', 0)
        expect(split.sessionIds).toEqual([])
        expect(ids(tabRow([], split.pages))).toEqual(['[hello-todos]', '[app:board]', '[app:map]'])
    })

    test('a preview tab replaced in place by another session: the page keeps its place', () => {
        // a (kept) · b (preview, on screen) · [Board] · c
        let state: SessionTabsState = { ids: ['a', 'b', 'c'], activeId: 'b', previewIds: ['b'] }
        const slot: PageTabSlot = { after: 'b', before: 'c', index: 2 }
        // d comes on screen: it takes b's place (showSessionTabs reuses the preview's slot)
        state = showSessionTabs(state, ['d'], 'd', true)
        expect(state.ids).toEqual(['a', 'd', 'c'])
        expect(ids(tabRow(state.ids, [{ id: 'app:board', slot }]))).toEqual(['a', 'd', '[app:board]', 'c'])
    })

    test('the tab before it closes: it stays before the same next tab; both neighbours gone: by the count', () => {
        const slot: PageTabSlot = { after: 'b', before: 'c', index: 2 }
        expect(ids(tabRow(closeSessionTab(['a', 'b', 'c'], 'b').ids, [{ id: 'app:map', slot }]))).toEqual(['a', '[app:map]', 'c'])
        expect(ids(tabRow(['a', 'x', 'y', 'z'], [{ id: 'app:map', slot }]))).toEqual(['a', 'x', '[app:map]', 'y', 'z'])
        // more than there are tabs: at the end
        expect(ids(tabRow(['a'], [{ id: 'app:map', slot }]))).toEqual(['a', '[app:map]'])
        // placed at the end on purpose: stays after the last tab even when tabs are added later
        const end: PageTabSlot = { after: 'c', before: null, index: 3 }
        expect(ids(tabRow(['a', 'b', 'c', 'd'], [{ id: 'app:map', slot: end }]))).toEqual(['a', 'b', 'c', '[app:map]', 'd'])
    })

    test('a new tab opened right after the tab before the page: the page stays right after that tab', () => {
        // the person is on «b»; a new tab opens right after b (openSessionTab), the page stays right after b
        const slot: PageTabSlot = { after: 'b', before: 'c', index: 2 }
        const opened = openSessionTab(['a', 'b', 'c'], 'n', 'b')
        expect(opened).toEqual(['a', 'b', 'n', 'c'])
        expect(ids(tabRow(opened, [{ id: 'app:board', slot }]))).toEqual(['a', 'b', '[app:board]', 'n', 'c'])
    })

    test('a page tab nobody dragged stays unplaced at the end, so new session tabs still open before it', () => {
        // a session tab is dragged; the Board was never placed
        const row = tabRow(['a', 'b'], [{ id: 'app:board' }])
        const split = splitTabRow(moveInTabRow(row, 'b', 0), new Set(['app:board']))
        expect(split.sessionIds).toEqual(['b', 'a'])
        expect(split.pages).toEqual([{ id: 'app:board' }])
        expect(ids(tabRow([...split.sessionIds, 'n'], split.pages))).toEqual(['b', 'a', 'n', '[app:board]'])
        // an unplaced page before a placed one at the end: both keep their order (the unplaced one gets a slot)
        const two = tabRow(['a'], [{ id: 'app:board' }, { id: 'app:map' }])
        const swapped = splitTabRow(moveInTabRow(two, 'app:map', 1), new Set(['app:board']))
        expect(ids(tabRow(['a'], swapped.pages))).toEqual(['a', '[app:map]', '[app:board]'])
        const moved = splitTabRow(moveInTabRow(two, 'app:board', 2), new Set(['app:map']))
        expect(moved.pages.find((page) => page.id === 'app:board')?.slot, 'the dragged one is placed').toBeDefined()
        expect(ids(tabRow(['a', 'n'], moved.pages))).toEqual(['a', '[app:map]', '[app:board]', 'n'])
    })

    test('a drop on its own place changes nothing', () => {
        const pages = [{ id: 'app:board', slot: { after: 'a', before: 'b', index: 1 } as PageTabSlot }]
        const row = tabRow(['a', 'b'], pages)
        const split = splitTabRow(moveInTabRow(row, 'app:board', 1))
        expect(split.sessionIds).toEqual(['a', 'b'])
        expect(split.pages).toEqual(pages)
        expect(moveInTabRow(row, 'nobody', 0)).toBe(row)
    })
})

test.describe('T269 Map zoom', () => {
    test('keys and buttons step like a browser and stop at the ends; 0 is 100%', () => {
        expect(nextMapZoom(1, '=')).toBe(1.1)
        expect(nextMapZoom(1, '+')).toBe(1.1)
        expect(nextMapZoom(1, '-')).toBe(0.9)
        expect(nextMapZoom(1.37, '0')).toBe(1)
        // a smooth wheel zoom between levels lands on the next level
        expect(nextMapZoom(1.37, '=')).toBe(1.5)
        expect(nextMapZoom(1.37, '-')).toBe(1.25)
        expect(nextMapZoom(MAP_ZOOM_MAX, '=')).toBe(MAP_ZOOM_MAX)
        expect(nextMapZoom(MAP_ZOOM_MIN, '-')).toBe(MAP_ZOOM_MIN)
        expect(nextMapZoom(1, 'x')).toBeNull()
    })

    test('the wheel zooms in on a negative delta, out on a positive one, within the ends', () => {
        expect(wheelMapZoom(1, -100)).toBeGreaterThan(1)
        expect(wheelMapZoom(1, 100)).toBeLessThan(1)
        expect(wheelMapZoom(1, -100)).toBeCloseTo(Math.exp(0.2), 2)
        // a pinch sends small deltas: a small step
        expect(Math.abs(wheelMapZoom(1, -4) - 1)).toBeLessThan(0.02)
        expect(wheelMapZoom(2.9, -1000)).toBe(MAP_ZOOM_MAX)
        expect(wheelMapZoom(0.6, 1000)).toBe(MAP_ZOOM_MIN)
    })

    test('the point under the pointer stays put across a zoom', () => {
        // content point under the pointer: (scroll + pointer) / zoom — the same before and after
        const before = (300 + 200) / 1
        const scroll = scrollKeepingPoint(300, 200, 1, 2)
        expect((scroll + 200) / 2).toBeCloseTo(before)
        expect(scrollKeepingPoint(0, 100, 2, 1)).toBe(0)
    })
})
