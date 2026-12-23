/**
 * Session tabs: the sessions the person has open in the tab row at the top of
 * the main area, in their order. Separate from the sidebar — the sidebar lists
 * every session; a tab is one the person opened and has not closed. Closing a
 * tab leaves the session running and in the sidebar.
 *
 * Pure functions shared by main (storage) and the renderer (the tab row), so
 * both read the stored value the same way and the rules are tested without Electron.
 */

import { indexAfter } from './endedSessions'

export const SESSION_TABS_KEY = 'sessionTabs'

export interface SessionTabsState {
    /** Open tabs, left to right. */
    ids: string[]
    /** The tab on screen when the app last saved — shown again after a restart. */
    activeId: string | null
    /**
     * Preview tabs (a subset of `ids`): opened but not kept. A preview tab lives only while its session
     * is on screen — the next session shown takes its place. Dragging it, renaming it or
     * right-click › Keep Open keeps it; typing in its session does not (a keystroke is not a choice). Absent in values saved before preview tabs: every tab is kept,
     * so tabs people already had stay put.
     */
    previewIds: string[]
}

export const EMPTY_SESSION_TABS: SessionTabsState = { ids: [], activeId: null, previewIds: [] }

function stringIds(raw: unknown): string[] {
    return Array.isArray(raw) ? [...new Set(raw.filter((id): id is string => typeof id === 'string' && id.length > 0))] : []
}

/** Reads a stored value: anything that is not the expected shape becomes no tabs. Duplicates keep their first place. */
export function normalizeSessionTabs(raw: unknown): SessionTabsState {
    if (!raw || typeof raw !== 'object') return EMPTY_SESSION_TABS
    const value = raw as { ids?: unknown; activeId?: unknown; previewIds?: unknown }
    const ids = stringIds(value.ids)
    const activeId = typeof value.activeId === 'string' && ids.includes(value.activeId) ? value.activeId : null
    const previewIds = stringIds(value.previewIds).filter((id) => ids.includes(id))
    return { ids, activeId, previewIds }
}

/**
 * The same tabs with `ids` replaced: preview marks of tabs that left go too, and the tab on screen
 * stays only if it is still a tab. Returns `state` itself when nothing changed.
 */
export function withTabIds(state: SessionTabsState, ids: string[], activeId: string | null = state.activeId): SessionTabsState {
    const nextActive = activeId && ids.includes(activeId) ? activeId : null
    const previewIds = state.previewIds.filter((id) => ids.includes(id))
    const same = ids === state.ids && nextActive === state.activeId && previewIds.length === state.previewIds.length
    return same ? state : { ids, activeId: nextActive, previewIds }
}

/**
 * The sessions on screen changed (`onScreen`: the one session, or the split panes left to right).
 *
 * Kept tabs stay where they are. A session without a tab gets one: with `preview` on it is a preview
 * tab and takes the place of a preview tab that just left the screen (the way VS Code reuses its
 * preview tab), else it goes right after the tab the person was on. Preview tabs no longer on screen
 * close. Nothing on screen (start-up, before the restored tab shows) closes nothing.
 * With `preview` off every new tab is kept and existing preview tabs are kept too.
 */
export function showSessionTabs(state: SessionTabsState, onScreen: string[], viewedId: string | null, preview: boolean): SessionTabsState {
    if (!preview) {
        let ids = state.ids
        let after = state.activeId
        for (const id of onScreen) {
            ids = openSessionTab(ids, id, after)
            after = id
        }
        const activeId = viewedId ?? state.activeId
        if (ids === state.ids && activeId === state.activeId && state.previewIds.length === 0) return state
        return { ids, activeId, previewIds: [] }
    }
    if (onScreen.length === 0) return state
    const shown = new Set(onScreen)
    // preview tabs that just left the screen, left to right — their places are reused first
    const leaving = state.previewIds.filter((id) => !shown.has(id))
    const freeSlots = state.ids.filter((id) => leaving.includes(id))
    let ids = state.ids
    let after = state.activeId
    const previewIds = state.previewIds.filter((id) => shown.has(id))
    for (const id of onScreen) {
        if (!ids.includes(id)) {
            const slot = freeSlots.shift()
            ids = slot ? ids.map((tab) => (tab === slot ? id : tab)) : openSessionTab(ids, id, after)
            previewIds.push(id)
        }
        after = id
    }
    const gone = new Set(leaving)
    const kept = ids.filter((id) => !gone.has(id))
    if (kept.length !== ids.length) ids = kept
    // left to right, like the tabs — a stable order so an unchanged screen compares equal
    const marked = new Set(previewIds)
    const previewInOrder = ids.filter((id) => marked.has(id))
    const activeId = viewedId ?? (state.activeId && ids.includes(state.activeId) ? state.activeId : null)
    const same = ids === state.ids && activeId === state.activeId
        && previewInOrder.length === state.previewIds.length && previewInOrder.every((id, i) => id === state.previewIds[i])
    return same ? state : { ids, activeId, previewIds: previewInOrder }
}

/** Puts the tab of a session that came back (Undo) where it was: `before` are the tabs that were left of it. */
export function restoreSessionTab(state: SessionTabsState, id: string, before: string[], preview: boolean): SessionTabsState {
    if (state.ids.includes(id)) return state
    const index = indexAfter(state.ids, before)
    const ids = [...state.ids.slice(0, index), id, ...state.ids.slice(index)]
    const marked = new Set(preview ? [...state.previewIds, id] : state.previewIds)
    return { ...state, ids, previewIds: ids.filter((tab) => marked.has(tab)) }
}

/** Keeps a preview tab (it stays when another session takes the screen). Returns `state` when it was not a preview. */
export function keepSessionTab(state: SessionTabsState, id: string): SessionTabsState {
    if (!state.previewIds.includes(id)) return state
    return { ...state, previewIds: state.previewIds.filter((tab) => tab !== id) }
}

/**
 * Makes a kept tab a preview again (right-click › Unpin). Only a tab on screen can be one — a
 * preview lives while its session is shown, and a pane holds one session, so the next session shown
 * takes its place by `showSessionTabs`. Returns `state` itself when `id` is not a kept tab or is off screen.
 */
export function previewSessionTab(state: SessionTabsState, id: string, onScreen: string[]): SessionTabsState {
    if (!state.ids.includes(id) || state.previewIds.includes(id) || !onScreen.includes(id)) return state
    const marked = new Set([...state.previewIds, id])
    return { ...state, previewIds: state.ids.filter((tab) => marked.has(tab)) }
}

/**
 * `id` came on screen. A tab already open stays where it is; a new one goes
 * right after `afterId` (the tab the person was on), or at the end — the way a
 * browser opens a tab next to the current one.
 */
export function openSessionTab(ids: string[], id: string, afterId: string | null): string[] {
    if (ids.includes(id)) return ids
    const at = afterId ? ids.indexOf(afterId) : -1
    if (at < 0) return [...ids, id]
    return [...ids.slice(0, at + 1), id, ...ids.slice(at + 1)]
}

/**
 * Closes the tab for `id`. `neighbor` is where to go when it was the one on
 * screen: the tab to its right, else the one to its left, else none.
 */
export function closeSessionTab(ids: string[], id: string): { ids: string[]; neighbor: string | null } {
    const at = ids.indexOf(id)
    if (at < 0) return { ids, neighbor: null }
    const next = ids.filter((tab) => tab !== id)
    return { ids: next, neighbor: next[at] ?? next[at - 1] ?? null }
}

/** The tab `direction` steps from `currentId`, wrapping round. Not on a tab: the first (or last) one. */
export function stepSessionTab(ids: string[], currentId: string | null, direction: 1 | -1): string | null {
    if (ids.length === 0) return null
    const at = currentId ? ids.indexOf(currentId) : -1
    if (at < 0) return direction === 1 ? ids[0] : ids[ids.length - 1]
    return ids[(at + direction + ids.length) % ids.length]
}

/** Moves the tab for `id` to `toIndex` (a drag in the tab row). */
export function moveSessionTab(ids: string[], id: string, toIndex: number): string[] {
    const from = ids.indexOf(id)
    if (from < 0) return ids
    const rest = ids.filter((tab) => tab !== id)
    const at = Math.max(0, Math.min(rest.length, toIndex))
    const next = [...rest.slice(0, at), id, ...rest.slice(at)]
    return next.every((tab, i) => tab === ids[i]) ? ids : next
}

/** Drops tabs whose session no longer exists. Returns the same array when nothing went, so callers can skip a write. */
export function pruneSessionTabs(ids: string[], exists: (id: string) => boolean): string[] {
    const next = ids.filter(exists)
    return next.length === ids.length ? ids : next
}

export type TabCloseScope = 'others' | 'right' | 'all'

/** The tab menu's Close Other Tabs / Close Tabs to the Right / Close All Tabs: which tabs go. */
export function tabsToClose(ids: string[], id: string, scope: TabCloseScope): string[] {
    if (scope === 'all') return [...ids]
    if (scope === 'others') return ids.filter((other) => other !== id)
    const index = ids.indexOf(id)
    return index < 0 ? [] : ids.slice(index + 1)
}

/**
 * Where a page tab (Board, Map, System Monitor, Plugins, a plugin's page) sits among the session tabs after the person
 * dragged it there (fb-1203 d9eeace2). Memory only — never in the stored `sessionTabs`: after a restart the page tabs
 * are closed anyway. A page tab without a slot sits after the session tabs, where it opens.
 *
 * The session tabs around it can change while it stays: a preview tab is replaced in place by another session, a tab
 * closes, a new one opens. So the slot keeps both neighbours and the count before it, read in that order.
 */
export interface PageTabSlot {
    /** The session tab right before it; null = first in the row. */
    after: string | null
    /** The session tab right after it; null = after every session tab. */
    before: string | null
    /** How many session tabs were before it — the last resort when both neighbours are gone. */
    index: number
}

export type TabRowItem = { kind: 'session'; id: string } | { kind: 'page'; id: string }

/** How many session tabs come before the page, by the first neighbour still open, else by the count. */
function slotPosition(sessionIds: string[], slot: PageTabSlot | undefined): number {
    if (!slot) return sessionIds.length
    if (slot.after === null) return 0
    const after = sessionIds.indexOf(slot.after)
    if (after >= 0) return after + 1
    if (slot.before !== null) {
        const before = sessionIds.indexOf(slot.before)
        if (before >= 0) return before
    }
    return Math.max(0, Math.min(sessionIds.length, slot.index))
}

/**
 * The tab row left to right: the session tabs in their order, each page tab at its slot. Page tabs in the same place
 * keep the order they are listed in; those without a slot come last.
 */
export function tabRow(sessionIds: string[], pages: ReadonlyArray<{ id: string; slot?: PageTabSlot }>): TabRowItem[] {
    const placed = pages.map((page) => ({ id: page.id, at: slotPosition(sessionIds, page.slot), free: !page.slot }))
    const row: TabRowItem[] = []
    for (let at = 0; at <= sessionIds.length; at++) {
        for (const page of placed) if (page.at === at && !page.free) row.push({ kind: 'page', id: page.id })
        if (at < sessionIds.length) row.push({ kind: 'session', id: sessionIds[at] })
    }
    for (const page of placed) if (page.free) row.push({ kind: 'page', id: page.id })
    return row
}

/**
 * ⌘⇧. / ⌘⇧, over the whole row (report e4f2392b): the tab next to `currentId`, session or page alike — the Board and
 * the Map are tabs in the row, so stepping must not jump over them. From outside the row it starts at an end, as
 * `stepSessionTab` does. Null when the row is empty or holds only the current tab.
 */
export function stepTabRow(row: TabRowItem[], currentId: string | null, direction: 1 | -1): TabRowItem | null {
    const target = stepSessionTab(row.map((entry) => entry.id), currentId, direction)
    if (!target || target === currentId) return null
    return row.find((entry) => entry.id === target) ?? null
}

/** Moves `id` to `toIndex` in the row (the index in the row without it, as `moveSessionTab`). */
export function moveInTabRow(row: TabRowItem[], id: string, toIndex: number): TabRowItem[] {
    const item = row.find((entry) => entry.id === id)
    if (!item) return row
    const rest = row.filter((entry) => entry.id !== id)
    const at = Math.max(0, Math.min(rest.length, toIndex))
    return [...rest.slice(0, at), item, ...rest.slice(at)]
}

/**
 * A row back into its two lists: the session tabs' order, and each page tab's slot in row order — what the row keeps
 * after a drag. `unplaced`: pages nobody has placed yet (no slot, not the one dragged); those still at the very end of
 * the row stay unplaced, so a new session tab opens before them as it did. Any other page gets a slot.
 */
export function splitTabRow(row: TabRowItem[], unplaced: ReadonlySet<string> = new Set()): { sessionIds: string[]; pages: Array<{ id: string; slot?: PageTabSlot }> } {
    const sessionIds = row.filter((entry) => entry.kind === 'session').map((entry) => entry.id)
    const pages: Array<{ id: string; slot?: PageTabSlot }> = []
    // the tail run of unplaced pages after the last session tab (a placed one in between ends it)
    const free = new Set<string>()
    for (let at = row.length - 1; at >= 0 && row[at].kind === 'page' && unplaced.has(row[at].id); at--) free.add(row[at].id)
    let before = 0
    row.forEach((entry, at) => {
        if (entry.kind === 'session') {
            before++
            return
        }
        if (free.has(entry.id)) {
            pages.push({ id: entry.id })
            return
        }
        const next = row.slice(at + 1).find((other) => other.kind === 'session')
        pages.push({ id: entry.id, slot: { after: before > 0 ? sessionIds[before - 1] : null, before: next?.id ?? null, index: before } })
    })
    return { sessionIds, pages }
}
