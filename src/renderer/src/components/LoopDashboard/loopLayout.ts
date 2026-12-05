/**
 * Pure responsive layout tiers for the Loop tab (fb-1205b bae0d852).
 *
 * Measured against the Loop tab's own container width — not the window width — because the
 * sidebar takes ~256px when open (640px window + sidebar ≈ 328px container; 900px + sidebar ≈ 588px).
 */

export const LOOP_WIDE_MIN_WIDTH = 720
export const LOOP_COMPACT_MIN_WIDTH = 540
export const LOOP_LIST_WIDE_WIDTH = 280
export const LOOP_LIST_COMPACT_WIDTH = 200

export type LoopListMode = 'wide' | 'compact' | 'collapsed'

export interface LoopLayout {
    mode: LoopListMode
    /** Width of the docked left sidebar in px; 0 when collapsed into an overlay drawer. */
    listWidth: number
}

export function computeLoopLayout(containerWidth: number): LoopLayout {
    if (containerWidth <= 0 || containerWidth >= LOOP_WIDE_MIN_WIDTH) {
        return { mode: 'wide', listWidth: LOOP_LIST_WIDE_WIDTH }
    }
    if (containerWidth >= LOOP_COMPACT_MIN_WIDTH) {
        return { mode: 'compact', listWidth: LOOP_LIST_COMPACT_WIDTH }
    }
    return { mode: 'collapsed', listWidth: 0 }
}
