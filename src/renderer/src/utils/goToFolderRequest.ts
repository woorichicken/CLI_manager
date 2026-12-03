/**
 * «Go to Folder» asked from outside the sidebar (a Board card's or a Map pill's menu, fb-1203 6d9a9b3b). The sidebar
 * owns the Folders view and is not mounted while it is closed, so a request that finds it closed waits here until it
 * mounts — the same shape as utils/sidebarSearchRequest.
 */
export const GO_TO_FOLDER_REQUEST_EVENT = 'sidebar-go-to-folder-request'

export interface GoToFolderRequest {
    workspaceId: string
    sessionId: string
}

let pending: GoToFolderRequest | null = null

/** Asks the sidebar to show the session's row in the Folders view. Safe while the sidebar is closed. */
export function requestGoToFolder(request: GoToFolderRequest): void {
    pending = request
    window.dispatchEvent(new Event(GO_TO_FOLDER_REQUEST_EVENT))
}

/** The request once; the sidebar calls it when it hears the event and when it mounts. */
export function takeGoToFolderRequest(): GoToFolderRequest | null {
    const was = pending
    pending = null
    return was
}
