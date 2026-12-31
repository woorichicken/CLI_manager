import { useCallback, useEffect, useRef, useState } from 'react'
import { afterHistoryBack } from './afterHistoryBack'

const ENTRY_PREFIX = 'phone-memo:'
const ENTRY_TAKEN = 'phone-memo-entry-taken'
type Place = 'session' | 'list'

function memoOfEntry(place: Place, state: unknown = window.history.state): string | null {
    const prefix = `${ENTRY_PREFIX}${place}:`
    return typeof state === 'string' && state.startsWith(prefix) ? state.slice(prefix.length) : null
}

export const isListMemoEntry = (state: unknown): boolean => memoOfEntry('list', state) !== null
export const isMemoEntry = (state: unknown): boolean => isListMemoEntry(state) || memoOfEntry('session', state) !== null

const isAnotherViewsEntry = (state: unknown): boolean => state !== null && !isMemoEntry(state)

type BackIsOnItsWay = boolean
let isBackOnItsWay: BackIsOnItsWay = false

function goBack(): void {
    isBackOnItsWay = true
    afterHistoryBack(() => { isBackOnItsWay = false })
    window.history.back()
}

export function afterMemoStep(then: () => void): void {
    if (isBackOnItsWay) afterHistoryBack(then)
    else then()
}

interface OpenMemo {
    id: string
    hasEntry: boolean
}

interface PhoneMemoEntry {
    memoId: string | null
    openMemo: (sessionId: string) => void
    closeMemo: () => BackIsOnItsWay
}

function usePhoneMemoEntry(place: Place): PhoneMemoEntry {
    const ofEntry = useCallback((): OpenMemo | null => {
        const id = memoOfEntry(place)
        return id === null ? null : { id, hasEntry: true }
    }, [place])
    const [memo, setMemo] = useState(ofEntry)
    const shown = useRef(memo)
    shown.current = memo
    const isOnItsEntry = useCallback((): boolean => shown.current?.hasEntry === true && memoOfEntry(place) === shown.current.id, [place])

    useEffect(() => {
        const landed = (): void => setMemo((open) => (open && !open.hasEntry ? open : ofEntry()))
        const taken = (): void => setMemo((open) => (open?.hasEntry ? null : open))
        window.addEventListener('popstate', landed)
        window.addEventListener(ENTRY_TAKEN, taken)
        return () => {
            window.removeEventListener('popstate', landed)
            window.removeEventListener(ENTRY_TAKEN, taken)
        }
    }, [ofEntry])

    useEffect(() => {
        if (memo?.hasEntry && !isOnItsEntry()) setMemo(null)
    })

    const isMounted = useRef(false)
    useEffect(() => {
        isMounted.current = true
        return () => {
            isMounted.current = false
            queueMicrotask(() => {
                if (!isMounted.current && isOnItsEntry()) goBack()
            })
        }
    }, [isOnItsEntry])

    const openMemo = useCallback((sessionId: string): void => {
        const hasEntry = !isAnotherViewsEntry(window.history.state)
        const entry = `${ENTRY_PREFIX}${place}:${sessionId}`
        if (isMemoEntry(window.history.state)) {
            window.history.replaceState(entry, '', window.location.href)
            window.dispatchEvent(new Event(ENTRY_TAKEN))
        } else if (hasEntry) window.history.pushState(entry, '', window.location.href)
        setMemo({ id: sessionId, hasEntry })
    }, [place])
    const closeMemo = useCallback((): boolean => {
        const goesBack = isOnItsEntry()
        shown.current = null
        setMemo(null)
        if (goesBack) goBack()
        return goesBack
    }, [isOnItsEntry])
    return { memoId: memo?.id ?? null, openMemo, closeMemo }
}

export function useSessionMemoEntry(sessionId: string): { memoOpen: boolean; openMemo: () => void; closeMemo: () => boolean } {
    const { memoId, openMemo, closeMemo } = usePhoneMemoEntry('session')
    useEffect(() => {
        if (memoId !== null && memoId !== sessionId) closeMemo()
    }, [closeMemo, memoId, sessionId])
    return { memoOpen: memoId === sessionId, openMemo: useCallback(() => openMemo(sessionId), [openMemo, sessionId]), closeMemo }
}

export const useListMemoEntry = (): PhoneMemoEntry => usePhoneMemoEntry('list')
