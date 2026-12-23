import type { ShortcutAction } from '../../../shared/types'

/**
 * ⌘1–⌘6 (fb-1205 f23569f9): what each view key opens, and the request that carries a sidebar view to the sidebar. The
 * sidebar owns its view and is not mounted while it is closed, so — as ⌘⇧S's search request does (sidebarSearchRequest)
 * — a request that finds it closed waits here until it mounts: `pending` is what it reads on mount.
 */

export type SidebarViewName = 'folders' | 'list' | 'tree'

export type ViewShortcutTarget =
    | { kind: 'sidebar'; view: SidebarViewName }
    | { kind: 'page'; page: 'board' | 'map' | 'memos' }

/**
 * The view an action shows, or null when it is no view key — or Tree while Settings › Show Session Tree is off (View ▾
 * offers no Tree then, and the key leaves everything as it is, a closed sidebar included).
 */
export function viewShortcutTarget(action: ShortcutAction | string, showTree: boolean): ViewShortcutTarget | null {
    switch (action) {
        case 'viewFolders': return { kind: 'sidebar', view: 'folders' }
        case 'viewList': return { kind: 'sidebar', view: 'list' }
        case 'viewTree': return showTree ? { kind: 'sidebar', view: 'tree' } : null
        case 'openBoard': return { kind: 'page', page: 'board' }
        case 'openMap': return { kind: 'page', page: 'map' }
        case 'openMemos': return { kind: 'page', page: 'memos' }
        default: return null
    }
}

export const SIDEBAR_VIEW_REQUEST_EVENT = 'sidebar-view-request'

let pending: SidebarViewName | null = null

/** Asks the sidebar to show a view. Safe while the sidebar is closed — it takes the request when it opens. */
export function requestSidebarView(view: SidebarViewName): void {
    pending = view
    window.dispatchEvent(new Event(SIDEBAR_VIEW_REQUEST_EVENT))
}

/** The latest view asked for, once; the sidebar calls it when it hears the event and when it mounts. */
export function takeSidebarViewRequest(): SidebarViewName | null {
    const view = pending
    pending = null
    return view
}

export const SIDEBAR_BOTS_REQUEST_EVENT = 'sidebar-bots-request'

let botsPending = false

/**
 * The sidebar's Bots section, on screen: App opens the sidebar on the view request, the sidebar shows Folders, and
 * the section scrolls into view when it mounts or hears this (What's new «Show me», Settings › Guide).
 */
export function requestSidebarBots(): void {
    botsPending = true
    requestSidebarView('folders')
    window.dispatchEvent(new Event(SIDEBAR_BOTS_REQUEST_EVENT))
}

export function takeSidebarBotsRequest(): boolean {
    const asked = botsPending
    botsPending = false
    return asked
}
