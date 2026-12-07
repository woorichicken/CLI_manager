import type React from 'react'

/**
 * The HTML5 drag type a session folder heading carries (report d1e412b7). Not the session row's type: a folder dragged
 * over a session row or the split view's drop zone is no session, and neither of them reads this one.
 */
export const SESSION_FOLDER_DRAG_TYPE = 'application/x-session-folder-id'

export type FolderDropPlace = 'before' | 'after'

export function isSessionFolderDrag(e: React.DragEvent): boolean {
    return e.dataTransfer.types.includes(SESSION_FOLDER_DRAG_TYPE)
}

/** Upper half of the heading: before it; lower half: after it. */
export function folderDropPlace(clientY: number, rect: { top: number; height: number }): FolderDropPlace {
    return clientY < rect.top + rect.height / 2 ? 'before' : 'after'
}

/**
 * The folder order after `draggedId` is dropped before or after `targetId`. Placed by the target's id in the whole
 * list, not by an index on screen: a status or role filter can hide headings, and an index would misplace it then.
 * Returns the same array when nothing moves (a drop on itself, an unknown id, or the place it already holds).
 */
export function moveSessionFolder(ids: string[], draggedId: string, targetId: string, place: FolderDropPlace): string[] {
    if (draggedId === targetId || !ids.includes(draggedId) || !ids.includes(targetId)) return ids
    const rest = ids.filter(id => id !== draggedId)
    const at = rest.indexOf(targetId) + (place === 'after' ? 1 : 0)
    const next = [...rest.slice(0, at), draggedId, ...rest.slice(at)]
    return next.every((id, i) => id === ids[i]) ? ids : next
}
