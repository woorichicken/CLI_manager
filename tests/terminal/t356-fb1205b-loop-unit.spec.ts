import { test, expect } from '@playwright/test'
import { boardEmptyMessage } from '../../src/renderer/src/utils/board'
import { pressAction } from '../../src/renderer/src/utils/sessionPeek'
import {
    computeLoopLayout,
    LOOP_COMPACT_MIN_WIDTH,
    LOOP_LIST_COMPACT_WIDTH,
    LOOP_LIST_WIDE_WIDTH,
    LOOP_WIDE_MIN_WIDTH
} from '../../src/renderer/src/components/LoopDashboard/loopLayout'

/**
 * T356 — fb-1205b D-loop pure unit tests (no Electron).
 *
 *  - a9c40760: Board empty wording distinguishes unfiltered empty ("No sessions yet.") from filtered empty ("No sessions match.").
 *  - bae0d852: Loop tab layout tiers shrink the left list on medium widths and collapse it into a drawer on narrow widths.
 *  - 6df972f9: pressAction sends primary-modifier clicks (⌘-click / Ctrl-click) straight to the session without waiting.
 */

test.describe('T356 fb-1205b Loop/Board/Map unit', () => {
    test('a9c40760: boardEmptyMessage separates unfiltered vs filtered empty states', () => {
        expect(boardEmptyMessage(false)).toBe('No sessions yet.')
        expect(boardEmptyMessage(true)).toBe('No sessions match.')
    })

    test('bae0d852: computeLoopLayout returns wide, compact, and collapsed tiers', () => {
        // Unmeasured (0) defaults to wide
        expect(computeLoopLayout(0)).toEqual({ mode: 'wide', listWidth: LOOP_LIST_WIDE_WIDTH })
        // 1200 + sidebar (~888px) -> wide
        expect(computeLoopLayout(LOOP_WIDE_MIN_WIDTH)).toEqual({ mode: 'wide', listWidth: LOOP_LIST_WIDE_WIDTH })
        expect(computeLoopLayout(888)).toEqual({ mode: 'wide', listWidth: LOOP_LIST_WIDE_WIDTH })
        // 900 + sidebar (~588px) -> compact
        expect(computeLoopLayout(LOOP_WIDE_MIN_WIDTH - 1)).toEqual({ mode: 'compact', listWidth: LOOP_LIST_COMPACT_WIDTH })
        expect(computeLoopLayout(LOOP_COMPACT_MIN_WIDTH)).toEqual({ mode: 'compact', listWidth: LOOP_LIST_COMPACT_WIDTH })
        // 640 + sidebar (~328px) -> collapsed overlay drawer (0px docked)
        expect(computeLoopLayout(LOOP_COMPACT_MIN_WIDTH - 1)).toEqual({ mode: 'collapsed', listWidth: 0 })
        expect(computeLoopLayout(328)).toEqual({ mode: 'collapsed', listWidth: 0 })
    })

    test('6df972f9: pressAction goes straight to session on primary-modifier click or keyboard press', () => {
        // Plain mouse clicks still peek
        expect(pressAction(1)).toBe('peek')
        expect(pressAction(1, false)).toBe('peek')
        expect(pressAction(2, false)).toBe('peek')
        // Keyboard press (detail 0) goes
        expect(pressAction(0)).toBe('go')
        expect(pressAction(0, false)).toBe('go')
        // ⌘-click / Ctrl-click goes straight to session
        expect(pressAction(1, true)).toBe('go')
        expect(pressAction(2, true)).toBe('go')
    })
})
