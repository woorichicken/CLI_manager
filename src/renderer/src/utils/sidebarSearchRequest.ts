/**
 * «Open the sidebar's search» (⌘⇧S, fb-1129 5dec4dad). The sidebar owns its search state and is not mounted while it is
 * closed, so a request that finds it closed waits here until it mounts: `pending` is what it reads on mount.
 */
export const SIDEBAR_SEARCH_REQUEST_EVENT = 'sidebar-search-request'

let pending = false

/** Asks the sidebar to open (or refocus) its search. Safe while the sidebar is closed — it takes the request when it opens. */
export function requestSidebarSearch(): void {
    pending = true
    window.dispatchEvent(new Event(SIDEBAR_SEARCH_REQUEST_EVENT))
}

/** True once per request; the sidebar calls it when it hears the event and when it mounts. */
export function takeSidebarSearchRequest(): boolean {
    const was = pending
    pending = false
    return was
}
