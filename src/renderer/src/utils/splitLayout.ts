import { MAX_LINKED_SESSIONS } from './sessionLink'

/**
 * What a session dropped on the terminal area does to split view.
 *
 * A session may appear in split view only once: App.tsx draws one TerminalView per session and
 * places it in the first pane that lists it, so a second pane with the same id stays empty
 * (report d2e6adc7 — dragging the session already on screen onto itself made [A, A]).
 */
export type SplitDropResult =
    | { kind: 'ignore' }
    | { kind: 'focus'; index: number }
    | { kind: 'layout'; sessionIds: string[] }

export function splitAfterDrop(
    currentIds: string[] | null,
    activeSessionId: string | null,
    droppedId: string,
    /** The place it takes among the panes (`splitCellAt`); absent = the last. */
    at?: number
): SplitDropResult {
    if (currentIds) {
        const existing = currentIds.indexOf(droppedId)
        // Already in a pane: bring that pane forward instead of adding a second, empty copy.
        if (existing >= 0) return { kind: 'focus', index: existing }
        if (currentIds.length >= MAX_LINKED_SESSIONS) return { kind: 'ignore' }
        return { kind: 'layout', sessionIds: withPane(currentIds, droppedId, at) }
    }
    // The session already filling the screen: there is nothing to split.
    if (activeSessionId === droppedId) return { kind: 'ignore' }
    return { kind: 'layout', sessionIds: withPane(activeSessionId ? [activeSessionId] : [], droppedId, at) }
}

/** The panes with one more, at a place or after the others. */
function withPane(paneIds: readonly string[], addedId: string, at = paneIds.length): string[] {
    return [...paneIds.slice(0, at), addedId, ...paneIds.slice(at)]
}

/** Why a session cannot be put beside what is on screen — the tab menu and the drop zone say the same; null when it can. */
export function splitBlockedReason(result: SplitDropResult, inSplit: boolean): string | null {
    if (result.kind === 'focus') return 'Already in split view'
    if (result.kind === 'ignore') return inSplit ? `Split view holds ${MAX_LINKED_SESSIONS} panes — close one first` : 'This is the session on screen'
    return null
}

/** A pane's place in the split area, in fractions of it. */
export interface SplitCell {
    left: number
    top: number
    width: number
    height: number
}

/** Where `count` panes sit, in order (App getSplitStyle): 2 side by side, 3 two on top and one below, 4 in quarters. */
export function splitCells(count: number): SplitCell[] {
    if (count <= 1) return [{ left: 0, top: 0, width: 1, height: 1 }]
    const height = count === 2 ? 1 : 0.5
    return Array.from({ length: count }, (_, index) => ({
        left: index % 2 === 0 ? 0 : 0.5,
        top: index < 2 ? 0 : 0.5,
        width: count === 3 && index === 2 ? 1 : 0.5,
        height
    }))
}

/** A place in the split area, in fractions of it. */
export interface SplitPoint {
    x: number
    y: number
}

/** Which of `count` panes is under a point. */
export function splitCellAt(count: number, { x, y }: SplitPoint): number {
    const index = splitCells(count).findIndex((cell) => x < cell.left + cell.width && y < cell.top + cell.height)
    return index < 0 ? Math.max(0, count - 1) : index
}

/** Two points in the same pane, however many panes there are. */
export function inSameSplitCell(a: SplitPoint, b: SplitPoint): boolean {
    return Array.from({ length: MAX_LINKED_SESSIONS }, (_, index) => index + 1).every((count) => splitCellAt(count, a) === splitCellAt(count, b))
}

/** Width of the line between split panes. Panes touch it on both sides — no other gap. */
export const SPLIT_DIVIDER_PX = 1

/**
 * A pane at least this wide gets the single-view header row (report 08343040). The single header's
 * controls — path, Terminal/Chat, parent shortcut, Related, five icon buttons — need about this much;
 * below it the compact row keeps the session name readable.
 */
export const WIDE_PANE_HEADER_MIN_PX = 640
/** Header heights: the single view's h-10 for a wide pane, the compact h-8 otherwise. */
export const PANE_HEADER_WIDE_PX = 40
export const PANE_HEADER_COMPACT_PX = 32

/** Width of pane `index` in a split of `count` inside an area `areaWidth` wide (see App getSplitStyle). */
export function splitPaneWidth(areaWidth: number, count: number, index: number): number {
    const half = (areaWidth - SPLIT_DIVIDER_PX) / 2
    if (count <= 1) return areaWidth
    if (count === 3 && index === 2) return areaWidth // the bottom pane spans both columns
    return half
}

/**
 * One header shape for the whole split: the wide row only when every pane is wide enough. Deciding
 * per pane mixed two shapes on one screen (1280, three panes: compact on top, wide below), which is
 * the very difference report 08343040 complained about. So the narrowest pane decides.
 */
export function splitHeadersWide(areaWidth: number, count: number): boolean {
    if (areaWidth <= 0 || count < 1) return false
    const narrowest = Math.min(...Array.from({ length: count }, (_, index) => splitPaneWidth(areaWidth, count, index)))
    return narrowest >= WIDE_PANE_HEADER_MIN_PX
}
