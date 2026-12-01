/**
 * Which thread panel is open in each parent's Chat view. A module store rather than view state:
 * it lasts until the app restarts, and the sidebar's Threads list opens a panel from outside the
 * view (the view may not even be mounted yet — it reads the store when it is).
 */
const openThreadBySession = new Map<string, string>()
type Listener = (childId: string | null) => void
const listeners = new Map<string, Set<Listener>>()

export function openThreadOf(parentId: string): string | null {
    return openThreadBySession.get(parentId) ?? null
}

export function setOpenThread(parentId: string, childId: string | null): void {
    // a reveal still waiting for another thread is stale now: it would scroll to a reply the panel no longer shows (fb-1201 r3)
    if (revealRequests.has(parentId) && revealRequests.get(parentId) !== childId) revealRequests.delete(parentId)
    if (childId === null) openThreadBySession.delete(parentId)
    else openThreadBySession.set(parentId, childId)
    for (const listener of listeners.get(parentId) ?? []) listener(childId)
}

/** A mounted Chat view follows panels opened from elsewhere. */
export function onOpenThreadChange(parentId: string, listener: Listener): () => void {
    let set = listeners.get(parentId)
    if (!set) {
        set = new Set()
        listeners.set(parentId, set)
    }
    set.add(listener)
    return () => {
        set!.delete(listener)
        if (set!.size === 0) listeners.delete(parentId)
    }
}

/**
 * A thread opened from the sidebar's Threads list asks its parent's Chat to show the reply it branched from
 * (fb-1201 9f8c6615 — «open it where the thread is»): the parent scrolls there and lights it once. One request per
 * parent, taken by the view that shows it.
 */
const revealRequests = new Map<string, string>()
const revealListeners = new Map<string, Set<() => void>>()

export function requestThreadReveal(parentId: string, childId: string): void {
    revealRequests.set(parentId, childId)
    // a parent's Chat already showing that thread changes nothing else: it hears the request here
    for (const listener of revealListeners.get(parentId) ?? []) listener()
}

/** A mounted Chat view hears a reveal asked for while its panel already shows that thread. */
export function onThreadRevealRequest(parentId: string, listener: () => void): () => void {
    let set = revealListeners.get(parentId)
    if (!set) {
        set = new Set()
        revealListeners.set(parentId, set)
    }
    set.add(listener)
    return () => {
        set!.delete(listener)
        if (set!.size === 0) revealListeners.delete(parentId)
    }
}

/** The child whose reply the parent's Chat should show, without taking it (the view takes it once it scrolled). */
export function pendingThreadReveal(parentId: string): string | null {
    return revealRequests.get(parentId) ?? null
}

export function clearThreadReveal(parentId: string): void {
    revealRequests.delete(parentId)
}
