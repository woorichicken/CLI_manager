import { MAX_LINKED_SESSIONS } from './sessionLink'

/**
 * A document pane in split view (backlog 「앱 안 브라우저」 B). The split's list (`SplitTerminalLayout.sessionIds`) holds
 * one id per pane; a document's id starts with `doc:` so it takes a place in the grid like a session, and every place
 * that looks a session up by id simply finds none. Document panes are not kept: the split is not saved either.
 */
export const DOC_PANE_PREFIX = 'doc:'

export const isDocPaneId = (id: string): boolean => id.startsWith(DOC_PANE_PREFIX)

/** The panes that are sessions: what the grid window, the recent list and the Related list (Map tab) may see. */
export const sessionPaneIds = (ids: readonly string[]): string[] => ids.filter((id) => !isDocPaneId(id))

export interface DocPane {
    path: string
    line?: number
    /** showing the page's source instead of the drawn page */
    source: boolean
    /** the session whose Chat named it: Browser hands it to Artifact Dock with the page (CLAUDE.md dockOpen) */
    sessionId?: string
    /** a plugin's panel instead of a document (decision 0016): the pane draws that plugin's page; `path` is unused */
    plugin?: { id: string; title: string }
}

/** Why a document cannot be put beside: the split holds MAX_LINKED_SESSIONS panes. */
export function docSideBlockedReason(currentIds: readonly string[] | null): string | null {
    return currentIds && currentIds.length >= MAX_LINKED_SESSIONS
        ? `Split view holds ${MAX_LINKED_SESSIONS} panes — close one to put this beside`
        : null
}

export type DocBesideResult =
    | { kind: 'full' }
    | { kind: 'layout'; sessionIds: string[]; activeIndex: number }

/**
 * The split after putting a document beside. In split view it takes the next place; otherwise it opens a split of the
 * session on screen and the document. The session stays the active pane: the person was reading from its Chat.
 */
export function splitWithDoc(currentIds: readonly string[] | null, activeIndex: number, activeSessionId: string | null, docId: string): DocBesideResult {
    if (currentIds && currentIds.length > 0) {
        if (docSideBlockedReason(currentIds)) return { kind: 'full' }
        return { kind: 'layout', sessionIds: [...currentIds, docId], activeIndex: Math.min(activeIndex, currentIds.length - 1) }
    }
    return { kind: 'layout', sessionIds: activeSessionId ? [activeSessionId, docId] : [docId], activeIndex: 0 }
}

export type SplitRemoveResult =
    | { kind: 'single'; sessionId: string }
    | { kind: 'layout'; sessionIds: string[]; activeIndex: number }
    | { kind: 'none' }

/**
 * The split after closing one pane. One session left: the single view of it (as before). A document left alone stays
 * on screen as a one-pane split. Nothing left: back to `fallbackSessionId` (the session the document was put beside),
 * when there is one.
 */
export function splitAfterRemove(currentIds: readonly string[], activeIndex: number, removedId: string, fallbackSessionId: string | null): SplitRemoveResult {
    const removedIndex = currentIds.indexOf(removedId)
    const sessionIds = currentIds.filter((id) => id !== removedId)
    if (sessionIds.length === 0) return fallbackSessionId ? { kind: 'single', sessionId: fallbackSessionId } : { kind: 'none' }
    if (sessionIds.length === 1 && !isDocPaneId(sessionIds[0])) return { kind: 'single', sessionId: sessionIds[0] }
    let nextActive = activeIndex
    if (nextActive >= sessionIds.length) nextActive = sessionIds.length - 1
    else if (removedIndex >= 0 && removedIndex <= activeIndex && activeIndex > 0) nextActive = activeIndex - 1
    return { kind: 'layout', sessionIds, activeIndex: nextActive }
}

/**
 * The split after closing several panes at once — `splitAfterRemove` folded, so one layout comes out of one
 * computation (closing them one by one from the same stale layout would let the last close undo the others).
 */
export function splitAfterRemoveAll(currentIds: readonly string[], activeIndex: number, removedIds: readonly string[], fallbackSessionId: string | null): SplitRemoveResult {
    let result: SplitRemoveResult = { kind: 'layout', sessionIds: [...currentIds], activeIndex }
    for (const id of removedIds) {
        if (result.kind !== 'layout' || !result.sessionIds.includes(id)) continue
        result = splitAfterRemove(result.sessionIds, result.activeIndex, id, fallbackSessionId)
    }
    return result
}

/** The split after two panes trade places. The pane in use stays the same one, at its new place; null: one is not in the split. */
export function splitAfterSwap(currentIds: readonly string[], activeIndex: number, fromId: string, toId: string): { sessionIds: string[]; activeIndex: number } | null {
    if (!currentIds.includes(fromId) || !currentIds.includes(toId)) return null
    const sessionIds = currentIds.map((id) => (id === fromId ? toId : id === toId ? fromId : id))
    const active = currentIds[activeIndex]
    return { sessionIds, activeIndex: active === undefined ? activeIndex : sessionIds.indexOf(active) }
}

/**
 * The split's session panes whose session has just gone from the list — closed some other way than the app's own
 * Delete (the Control API's close, a phone's End session: 58428d34). Only sessions that were there before and are not
 * now: a layout restored before the list loaded keeps its panes. Document panes are never sessions.
 */
export function splitPanesGone(paneIds: readonly string[], liveBefore: ReadonlySet<string>, liveNow: ReadonlySet<string>): string[] {
    return paneIds.filter((id) => !isDocPaneId(id) && liveBefore.has(id) && !liveNow.has(id))
}

/** The split panes showing a plugin whose panel can no longer be shown (see `pluginsWithPanel`). */
export function pluginPanesToClose(currentIds: readonly string[], panes: ReadonlyMap<string, DocPane>, canShow: ReadonlySet<string>): string[] {
    return currentIds.filter((id) => {
        const plugin = isDocPaneId(id) ? panes.get(id)?.plugin : undefined
        return Boolean(plugin && !canShow.has(plugin.id))
    })
}
