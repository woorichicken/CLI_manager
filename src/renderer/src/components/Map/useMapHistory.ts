import { useCallback, useEffect, useRef, useState } from 'react'
import type { MapScope } from './MapPage'

/** How many earlier centres the Map keeps. Memory only: closing the tab or the app forgets them. */
export const MAP_HISTORY_MAX = 50

/**
 * The stack after the centre moved from `before` to a new one: `before` on top, at most MAP_HISTORY_MAX. Pure, for the
 * unit test.
 */
export function pushMapHistory(stack: MapScope[], before: MapScope): MapScope[] {
    const next = [...stack, before]
    return next.length > MAP_HISTORY_MAX ? next.slice(next.length - MAP_HISTORY_MAX) : next
}

/**
 * Where Back goes: the latest entry whose session is still there (All sessions always is) and that is not the centre
 * already on screen, and the stack left under it. Null when nothing is left to go back to. (A centre that closed drops
 * the Map to All sessions; an All sessions entry right under it would otherwise be a Back that changes nothing.)
 */
export function popMapHistory(stack: MapScope[], exists: (id: string) => boolean, current?: string | null): { to: MapScope; rest: MapScope[] } | null {
    for (let at = stack.length - 1; at >= 0; at--) {
        const entry = stack[at]
        if (current !== undefined && entry.around === current) continue
        if (entry.around === null || exists(entry.around)) return { to: entry, rest: stack.slice(0, at) }
    }
    return null
}

/**
 * Back for the Map's centre (report 71fef679): every change of the session in the middle — a double-click, the
 * Around ▾ picker, All sessions, ⌘⇧L or the header's Related from the App — is watched here, in one place, rather than
 * pushed by each caller. Going back does not push.
 */
export function useMapHistory(scope: MapScope, onScope: (scope: MapScope) => void, exists: (id: string) => boolean) {
    const [stack, setStack] = useState<MapScope[]>([])
    const previous = useRef(scope)
    const goingBack = useRef(false)
    useEffect(() => {
        const before = previous.current
        previous.current = scope
        const wentBack = goingBack.current
        goingBack.current = false
        if (before.around === scope.around || wentBack) return
        setStack(current => pushMapHistory(current, before))
    }, [scope])

    const target = popMapHistory(stack, exists, scope.around)
    const goBack = useCallback((): boolean => {
        if (!target) return false
        goingBack.current = true
        setStack(target.rest)
        onScope(target.to)
        return true
    }, [target, onScope])
    return { back: target?.to ?? null, goBack }
}
