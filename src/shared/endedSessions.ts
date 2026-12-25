import type { TerminalSession } from './types'

/** How long an ended session waits before its terminal goes (decision 0036). */
export const UNDO_END_MS = 15_000

/** main → every window: the ended sessions that still wait, oldest first. */
export const ENDED_SESSIONS_CHANNEL = 'ended-sessions-changed'
/** main → every window: Undo put a session back. */
export const SESSION_RESTORED_CHANNEL = 'session-restored'

/** A row of the band at the bottom of the window. */
export interface EndedSessionRow {
    sessionId: string
    name: string
    endsAt: number
    /** Another Mac's own session: only let go of here, it runs on there. */
    runsOn?: true
    /** Undo was pressed, and the settings could not be read or written: the session is not ended when the time is up but put back then, and Undo can be pressed again. */
    undoFailed?: true
    /** The time is up, and the settings could not be read or written: the session goes on. Its end is tried again, and Undo keeps it. */
    endFailed?: true
}

export interface RestoredSession {
    workspaceId: string
    session: TerminalSession
    /** Every session id of the workspace, in its stored order, the restored one in its place. */
    order: string[]
    /** Not at the press of Undo but later, by itself: it must not come to the screen under what the person does by then. */
    later?: true
}

/** What was around an ended session in a list, for Undo to find its place among whatever is there by then. */
export interface PlaceInList {
    before: string[]
    after: string[]
}

/** `id`'s place in `ids`. `waiting`: sessions already gone from the list — one that was before `id` still counts as before it. */
export function placeInList(ids: string[], id: string, waiting: Iterable<[string, PlaceInList]>): PlaceInList {
    const at = ids.indexOf(id)
    const before = ids.slice(0, at)
    for (const [goneId, place] of waiting) {
        if (place.after.includes(id)) before.splice(indexAfter(before, place.before), 0, goneId)
    }
    return { before, after: ids.slice(at + 1) }
}

/** Where to insert so that it comes right after the nearest of `before` that is in `ids`. */
export function indexAfter(ids: string[], before: string[]): number {
    for (let i = before.length - 1; i >= 0; i--) {
        const at = ids.indexOf(before[i])
        if (at >= 0) return at + 1
    }
    return 0
}
