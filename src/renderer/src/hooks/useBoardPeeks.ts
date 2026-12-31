import { useEffect, useRef, useState } from 'react'
import type { SessionPeek } from '../../../shared/types'

/**
 * How often the Board reads each card's last line and time. Main flushes every session's mirror in turn for one read
 * (ControlApiService.peekSessions); measured 40 sessions → see T232. The status icons do not wait for this: they come
 * from the status poller as they change.
 */
export const BOARD_PEEK_INTERVAL_MS = 3000

/**
 * How often a card's 「3m」 time is worked out again (Board cards, the Map's hover card). A peek that brings nothing new
 * does not re-render (samePeeks), so a quiet session needs this clock or its 「now」 lingers. Coarser than the times
 * themselves (minutes) would let a 「now」 stay too long.
 */
export const AGO_REFRESH_MS = 30_000

/**
 * Last line and last output time of the Board's sessions, read only while the Board is in front (`active`). Behind
 * another tab nothing is read; the last answer is kept so the cards do not blank out when it comes back.
 */
export function useBoardPeeks(sessionIds: readonly string[], active: boolean): ReadonlyMap<string, SessionPeek> {
    const [peeks, setPeeks] = useState<ReadonlyMap<string, SessionPeek>>(new Map())
    const idsRef = useRef(sessionIds)
    idsRef.current = sessionIds
    const key = sessionIds.join(',')

    useEffect(() => {
        if (!active) return
        let cancelled = false
        let inFlight = false
        const load = (): void => {
            const ids = idsRef.current
            // one read at a time: a slow read must not stack up behind the timer
            if (inFlight || ids.length === 0) return
            inFlight = true
            window.api.peekSessions([...ids])
                .then(list => {
                    // the same answer as last time keeps the same map: no render for a quiet board (③)
                    if (!cancelled) setPeeks(previous => (samePeeks(previous, list) ? previous : new Map(list.map(peek => [peek.sessionId, peek]))))
                })
                .catch(() => {})
                .finally(() => { inFlight = false })
        }
        load()
        const timer = setInterval(load, BOARD_PEEK_INTERVAL_MS)
        return () => {
            cancelled = true
            clearInterval(timer)
        }
    }, [active, key])

    return peeks
}

/** Every field a card or a list row reads, for the same sessions. */
export function samePeeks(previous: ReadonlyMap<string, SessionPeek>, next: readonly SessionPeek[]): boolean {
    if (previous.size !== next.length) return false
    return next.every(peek => {
        const before = previous.get(peek.sessionId)
        return before !== undefined && before.state === peek.state && before.agentsRun === peek.agentsRun && before.awaitingInput === peek.awaitingInput
            && before.lastLine === peek.lastLine && before.lastLineIsRecap === peek.lastLineIsRecap && before.lastOutputAt === peek.lastOutputAt
    })
}
