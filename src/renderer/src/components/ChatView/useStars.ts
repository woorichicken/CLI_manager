import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from 'react'
import { CHAT_TURN_MAX, type ChatStars, type ConversationSnapshot, type ConversationTurn } from '../../../../shared/conversation'
import { findStarredTurn, isSameConversation, starredTurns, wordsOf, type ConversationPlace, type StarredMessage, type StarTurnRef } from '../../../../shared/stars'
import { pageTabInFront } from '../../hooks/usePageTabFocus'
import { otherLayerOpen } from '../../utils/pageEscapeLayers'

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
    refAt: (shownIndex: number) => StarTurnRef | null
    /** the turn whose star was just made: it may take a note */
    noting: ConversationTurn | null
    note: (text: string | null) => void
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
    // its place, not its turn: a turn is read again as another object
    const [justStarred, setJustStarred] = useState<StarTurnRef | null>(null)
    const noting = justStarred && source ? source.turns[justStarred.turnIndex - (source.totalTurns - source.turns.length)] ?? null : null
    const notingId = noting ? marks.get(noting) : undefined
    const latest = useRef({ marks, source, shown, onError, notingId })
    latest.current = { marks, source, shown, onError, notingId }
    const refAt = useCallback((shownIndex: number): StarTurnRef | null => {
        const { source: read, shown: drawn } = latest.current
        const turn = drawn?.turns[shownIndex]
        if (!read?.conversationId || !turn) return null
        return { conversationId: read.conversationId, turnIndex: read.totalTurns - read.turns.length + read.turns.indexOf(turn), turnTs: turn.ts, role: turn.role, words: wordsOf(turn) }
    }, [])
    const press = useCallback((shownIndex: number): void => {
        // a star takes no focus, so the line being written on another one was not left: leaving it is what saves it
        const line = document.activeElement
        if (line instanceof HTMLInputElement && line.classList.contains('chat-star-note')) line.blur()
        const { marks: starred, shown: drawn } = latest.current
        const turn = drawn?.turns[shownIndex]
        const ref = refAt(shownIndex)
        if (!stars || !turn || !ref) return
        const starId = starred.get(turn)
        setJustStarred(starId ? null : ref)
        const asked = starId ? stars.unstar(starId) : stars.star(sessionId, ref)
        void asked.then((result) => { if (!result.ok) latest.current.onError(`The star was not saved — ${result.message}`) })
            .catch((error: unknown) => latest.current.onError(`The star was not saved — ${error instanceof Error ? error.message : String(error)}`))
    }, [stars, sessionId, refAt])
    const note = useCallback((text: string | null): void => {
        const starId = latest.current.notingId
        setJustStarred(null)
        if (!stars || !starId || !text) return
        void stars.note(starId, text).then((result) => { if (!result.ok) latest.current.onError(`The note was not saved — ${result.message}`) })
            .catch((error: unknown) => latest.current.onError(`The note was not saved — ${error instanceof Error ? error.message : String(error)}`))
    }, [stars])
    return { marks, press, refAt, noting: notingId ? noting : null, note }
}

export type StarPlace = 'now' | 'was'

export function useStarPick({ stars, sessionId, source, marks, refAt, view, onError }: {
    stars: ChatStars | undefined
    sessionId: string
    source: ConversationSnapshot | null
    marks: ReadonlyMap<ConversationTurn, string>
    refAt: (shownIndex: number) => StarTurnRef | null
    view: RefObject<HTMLElement | null>
    onError: (message: string) => void
}): { places: ReadonlyMap<ConversationTurn, StarPlace>; choose: (shownIndex: number) => void; cancel: () => void } | null {
    const asked = useSyncExternalStore(stars?.subscribePicking ?? noSubscription, stars?.picking ?? (() => null))
    const pick = asked?.sessionId === sessionId ? asked : null
    const place = placeOf(source)
    const movedOn = pick !== null && place !== null && !isSameConversation(place, pick.first)
    const active = pick !== null && place !== null && !movedOn
    const cancel = useCallback(() => stars?.endPicking(sessionId), [stars, sessionId])
    useEffect(() => cancel, [cancel])
    useEffect(() => { if (movedOn) cancel() }, [movedOn, cancel])
    useEffect(() => {
        if (!active) return
        const onKeyDown = (event: KeyboardEvent): void => {
            const chat = view.current
            if (event.key !== 'Escape' || event.isComposing || !chat || pageTabInFront() || otherLayerOpen(chat)) return
            const box = event.target instanceof Element ? event.target.closest('input, textarea') : null
            if (box && (!chat.contains(box) || box.closest('.chat-find'))) return
            event.preventDefault()
            event.stopPropagation()
            cancel()
        }
        window.addEventListener('keydown', onKeyDown, true)
        return () => window.removeEventListener('keydown', onKeyDown, true)
    }, [active, cancel, view])
    const places = useMemo(() => {
        const found = new Map<ConversationTurn, StarPlace>()
        if (!pick || !source) return found
        const was = findStarredTurn(pick.first, source)
        if (was >= 0) found.set(source.turns[was], 'was')
        for (const [turn, starId] of marks) if (starId === pick.starId) found.set(turn, 'now')
        return found
    }, [pick, source, marks])
    const choosing = useRef(false)
    const choose = (shownIndex: number): void => {
        const ref = refAt(shownIndex)
        if (!stars || !ref || choosing.current) return
        choosing.current = true
        void stars.pick(ref).then((result) => { if (!result.ok) onError(`The star was not moved — ${result.message}`) })
            .catch((error: unknown) => onError(`The star was not moved — ${error instanceof Error ? error.message : String(error)}`))
            .finally(() => { choosing.current = false })
    }
    return active ? { places, choose, cancel } : null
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
