import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { CHAT_TURN_MAX, type ChatStars, type ConversationSnapshot, type ConversationTurn } from '../../../../shared/conversation'
import { findStarredTurn, isSameConversation, starredTurns, wordsOf, type ConversationPlace, type StarredMessage } from '../../../../shared/stars'

const NO_STARS: readonly StarredMessage[] = []
const NO_MARKS: ReadonlyMap<ConversationTurn, string> = new Map()
const noSubscription = (): (() => void) => () => undefined
/** A wanted star whose conversation is not on screen by then is given up. */
const CONVERSATION_WAIT_MS = 15_000

const placeOf = (source: ConversationSnapshot | null): ConversationPlace | null =>
    source?.conversationId ? { conversationId: source.conversationId, remoteHost: source.remoteHost } : null

interface StarsOfChat {
    /** starred turns, with their star's id */
    marks: ReadonlyMap<ConversationTurn, string>
    /** press the star of a turn of `shown` */
    press: (shownIndex: number) => void
}

export function useStars({ stars, sessionId, source, shown, onError }: {
    stars: ChatStars | undefined
    sessionId: string
    /** the whole read; `shown` may leave out turns a thread copied */
    source: ConversationSnapshot | null
    shown: ConversationSnapshot | null
    onError: (message: string) => void
}): StarsOfChat {
    const list = useSyncExternalStore(stars?.subscribe ?? noSubscription, stars?.list ?? (() => NO_STARS))
    const marks = useMemo(
        () => {
            const place = placeOf(source)
            if (!source || !place || list.length === 0) return NO_MARKS
            return new Map([...starredTurns(list, place, source)].map(([index, starId]) => [source.turns[index], starId]))
        },
        [list, source]
    )
    const latest = useRef({ marks, source, shown, onError })
    latest.current = { marks, source, shown, onError }
    const press = useCallback((shownIndex: number): void => {
        const { marks: starred, source: read, shown: drawn } = latest.current
        const turn = drawn?.turns[shownIndex]
        if (!stars || !read?.conversationId || !turn) return
        const starId = starred.get(turn)
        const asked = starId
            ? stars.unstar(starId)
            : stars.star(sessionId, { conversationId: read.conversationId, turnIndex: read.totalTurns - read.turns.length + read.turns.indexOf(turn), turnTs: turn.ts, role: turn.role, words: wordsOf(turn) })
        void asked.then((result) => { if (!result.ok) latest.current.onError(`The star was not saved — ${result.message}`) })
            .catch((error: unknown) => latest.current.onError(`The star was not saved — ${error instanceof Error ? error.message : String(error)}`))
    }, [stars, sessionId])
    return { marks, press }
}

/** Goes to the star this session was opened for: reads further back when it has to, and says so when it cannot. */
export function useWantedStar({ stars, sessionId, source, readTurns, show }: {
    stars: ChatStars | undefined
    sessionId: string
    source: ConversationSnapshot | null
    /** read at least this many of the last turns */
    readTurns: (count: number) => void
    /** false: the turn is read but not drawn. `unfolding`: it is on the next render */
    show: (sourceIndex: number) => boolean | 'unfolding'
}): void {
    const [asked, setAsked] = useState(0)
    const waiting = useRef({ starId: '', since: 0 })
    const latest = useRef({ readTurns, show })
    latest.current = { readTurns, show }
    useEffect(() => stars?.subscribeWanted(sessionId, () => setAsked((count) => count + 1)), [stars, sessionId])
    useEffect(() => {
        const star = stars?.wanted(sessionId)
        if (!stars || !star) return
        // another Mac's record may still be on its way here
        const arriving = source?.unavailable !== undefined && source.remoteHost !== undefined
        const place = placeOf(source)
        if (!source || !place || arriving || !isSameConversation(place, star)) {
            if (waiting.current.starId !== star.id) waiting.current = { starId: star.id, since: Date.now() }
            const timer = window.setTimeout(() => stars.settle(star.id, 'missing'), waiting.current.since + CONVERSATION_WAIT_MS - Date.now())
            return () => window.clearTimeout(timer)
        }
        waiting.current = { starId: '', since: 0 }
        if (source.unavailable) return stars.settle(star.id, source.unavailable === 'read-failed' ? 'unreadable' : 'no-record')
        const index = findStarredTurn(star, source)
        if (index >= 0) {
            const drawn = latest.current.show(index)
            if (drawn === 'unfolding') setAsked((count) => count + 1)
            else stars.settle(star.id, drawn ? undefined : 'hidden')
            return
        }
        const readable = Math.min(source.totalTurns, CHAT_TURN_MAX)
        if (source.turns.length < readable) {
            const back = source.totalTurns - star.turnIndex
            latest.current.readTurns(!source.truncated && back > source.turns.length ? Math.min(back, readable) : readable)
            return
        }
        stars.settle(star.id, source.truncated || source.totalTurns > readable ? 'older' : 'missing')
        return
    }, [stars, sessionId, source, asked])
}
