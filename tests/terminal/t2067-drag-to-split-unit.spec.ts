import { test, expect } from '@playwright/test'
import { inSameSplitCell, splitAfterDrop, splitBlockedReason, splitCellAt, splitCells } from '../../src/renderer/src/utils/splitLayout'

/** T2067 — the pane a dragged tab lands in is the one marked under the pointer. */

test.describe('T2067 units', () => {
    test('the panes fill the area without overlap, and a point inside one finds it', () => {
        for (const count of [1, 2, 3, 4]) {
            const cells = splitCells(count)
            expect(cells).toHaveLength(count)
            expect(cells.reduce((sum, cell) => sum + cell.width * cell.height, 0)).toBe(1)
            cells.forEach((cell, index) => {
                for (const [dx, dy] of [[0.01, 0.01], [0.5, 0.5], [0.99, 0.99]]) {
                    expect(splitCellAt(count, { x: cell.left + cell.width * dx, y: cell.top + cell.height * dy })).toBe(index)
                }
            })
            // the area's far edge still belongs to the last pane
            expect(splitCellAt(count, { x: 1, y: 1 })).toBe(count - 1)
        }
    })

    test('two points are in the same pane only when they are however many panes there are', () => {
        expect(inSameSplitCell({ x: 0.1, y: 0.1 }, { x: 0.4, y: 0.4 })).toBe(true)
        // one pane of three, two of two
        expect(inSameSplitCell({ x: 0.1, y: 0.8 }, { x: 0.9, y: 0.8 })).toBe(false)
        // one pane of two, two of three
        expect(inSameSplitCell({ x: 0.1, y: 0.1 }, { x: 0.1, y: 0.8 })).toBe(false)
    })

    test('a drop takes the marked place; the others keep their order', () => {
        expect(splitAfterDrop(null, 'a', 'x', 0)).toEqual({ kind: 'layout', sessionIds: ['x', 'a'] })
        expect(splitAfterDrop(null, 'a', 'x', 1)).toEqual({ kind: 'layout', sessionIds: ['a', 'x'] })
        for (const panes of [['a', 'b'], ['a', 'b', 'c']]) {
            for (let at = 0; at <= panes.length; at++) {
                const result = splitAfterDrop(panes, null, 'x', at)
                const ids = result.kind === 'layout' ? result.sessionIds : []
                expect(ids[at]).toBe('x')
                expect(ids.filter((id) => id !== 'x')).toEqual(panes)
            }
        }
        // the menu names no place: last, as before
        expect(splitAfterDrop(['a', 'b'], null, 'x')).toEqual({ kind: 'layout', sessionIds: ['a', 'b', 'x'] })
    })

    test('the limit, a session already in a pane and the one on screen are refused in the menu’s words', () => {
        const reason = (ids: string[] | null, active: string | null, id: string) => splitBlockedReason(splitAfterDrop(ids, active, id, 0), ids !== null)
        expect(reason(['a', 'b', 'c', 'd'], null, 'x')).toBe('Split view holds 4 panes — close one first')
        expect(reason(['a', 'b'], null, 'b')).toBe('Already in split view')
        expect(reason(null, 'a', 'a')).toBe('This is the session on screen')
        expect(reason(null, 'a', 'x')).toBeNull()
    })
})
