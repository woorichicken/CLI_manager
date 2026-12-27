import { useEffect, useRef, useState } from 'react'
import type { ChatTransport, ConversationSnapshot } from '../../../../shared/conversation'
import { CHAT_TURN_LIMIT } from '../../../../shared/conversation'

const MAX_PARTS_TO_COMPARE = 64

function sameTurnValue(left: unknown, right: unknown): boolean {
    if (Object.is(left, right)) return true
    if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false
    if (Array.isArray(left) || Array.isArray(right)) {
        return Array.isArray(left) && Array.isArray(right) && left.length === right.length &&
            left.every((value, index) => sameTurnValue(value, right[index]))
    }
    const a = left as Record<string, unknown>
    const b = right as Record<string, unknown>
    const keys = Object.keys(a)
    return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && sameTurnValue(a[key], b[key]))
}

export function reuseUnchangedTurns(previous: ConversationSnapshot, next: ConversationSnapshot): ConversationSnapshot {
    if (previous.sessionId !== next.sessionId || previous.conversationId !== next.conversationId ||
        previous.remoteHost !== next.remoteHost || previous.totalTurns !== next.totalTurns ||
        previous.turns.length !== next.turns.length) return next
    const turns = next.turns.map((turn, index) => {
        const prior = previous.turns[index]
        return turn.parts.length <= MAX_PARTS_TO_COMPARE && sameTurnValue(prior, turn) ? prior : turn
    })
    return { ...next, turns }
}

/**
 * The session's conversation through the transport: one fetch on mount, then
 * one per change notice. Notices that arrive while a fetch is in flight fold
 * into one more fetch after it, so a busy turn never queues dozens of reads.
 * `live` false (a page behind the sessions) reads nothing and keeps what it has.
 */
export function useConversation(transport: ChatTransport, sessionId: string, limit: number = CHAT_TURN_LIMIT, live = true): {
    snapshot: ConversationSnapshot | null
    refresh: () => void
} {
    const [snapshot, setSnapshot] = useState<ConversationSnapshot | null>(null)
    const state = useRef({ inFlight: false, again: false, live: true })
    const refreshRef = useRef<() => void>(() => {})

    useEffect(() => {
        if (!live) return
        const local = { inFlight: false, again: false, live: true }
        let previous: ConversationSnapshot | undefined
        let previousClock: string | undefined
        state.current = local
        const fetchNow = (): void => {
            if (local.inFlight) {
                local.again = true
                return
            }
            local.inFlight = true
            transport
                .getConversation(sessionId, limit)
                .then((next) => {
                    if (!local.live) return
                    const { locale, timeZone } = Intl.DateTimeFormat().resolvedOptions()
                    const clock = `${new Date().toDateString()} ${locale} ${timeZone}`
                    previous = previous && previousClock === clock ? reuseUnchangedTurns(previous, next) : next
                    previousClock = clock
                    setSnapshot(previous)
                })
                .catch((error) => console.error('[chat] conversation read failed', error))
                .finally(() => {
                    local.inFlight = false
                    if (local.again && local.live) {
                        local.again = false
                        fetchNow()
                    }
                })
        }
        refreshRef.current = fetchNow
        const unsubscribe = transport.subscribe(sessionId, () => fetchNow())
        fetchNow()
        return () => {
            local.live = false
            refreshRef.current = () => {}
            unsubscribe()
        }
    }, [transport, sessionId, limit, live])

    // a different session starts empty; a longer limit keeps the turns on screen until the next read
    useEffect(() => setSnapshot(null), [transport, sessionId])

    return { snapshot, refresh: () => refreshRef.current() }
}
