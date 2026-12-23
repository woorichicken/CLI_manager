import { useCallback, useEffect, useRef, useState } from 'react'
import type { FitHereReason, FitHereResult, HostSize } from '../../../shared/types'
import { hostSizeDiffers, type GridSize } from '../utils/hostSizedTerminal'

/** A pass through the sessions, or a window drag, asks once at its end. */
const SETTLE_MS = 300
const MIN_COLS = 20
const MIN_ROWS = 5

interface FitHereOptions {
    id: string
    /** The terminal itself can be read: not hidden, not under Chat or a page. */
    onScreen: boolean
    /** The size another Mac gave this session, or null. */
    hostSize: () => HostSize | null
    /** What this box holds at the person's own font. */
    measure: () => GridSize | null
}

/** Gives a session another Mac sized this window's size, when a person looks at it here (decision 0024). */
export function useFitHere({ id, onScreen, hostSize, measure }: FitHereOptions): {
    askSoon: (reason: FitHereReason) => void
    ask: (reason: FitHereReason) => Promise<void>
    asking: boolean
    refused: FitHereResult['why'] | null
} {
    const onScreenRef = useRef(onScreen)
    onScreenRef.current = onScreen
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
    const waiting = useRef<FitHereReason | null>(null)
    const [asking, setAsking] = useState(false)
    const [refused, setRefused] = useState<FitHereResult['why'] | null>(null)

    const cancel = useCallback(() => {
        if (timer.current) clearTimeout(timer.current)
        timer.current = null
        waiting.current = null
        setAsking(false)
    }, [])

    const ask = useCallback(async (reason: FitHereReason) => {
        const host = hostSize()
        const box = measure()
        const needed = reason === 'shown' || reason === 'asked' || (host && !host.lentTo && box && hostSizeDiffers(host, box))
        if (!host || !box || !needed || box.cols < MIN_COLS || box.rows < MIN_ROWS) {
            setAsking(false)
            return
        }
        setAsking(true)
        const result = await window.api.fitTerminalHere(id, box.cols, box.rows, reason).catch((): FitHereResult => ({ fitted: false, why: 'no-answer' }))
        setRefused(result.fitted ? null : result.why ?? null)
        setAsking(false)
    }, [hostSize, id, measure])

    const askSoon = useCallback((reason: FitHereReason) => {
        if (!onScreenRef.current || !hostSize()) return
        waiting.current = waiting.current === 'shown' ? 'shown' : reason
        if (timer.current) clearTimeout(timer.current)
        else setAsking(true)
        timer.current = setTimeout(() => {
            const last = waiting.current
            timer.current = null
            waiting.current = null
            if (last && onScreenRef.current) void ask(last)
            else setAsking(false)
        }, SETTLE_MS)
    }, [ask, hostSize])

    useEffect(() => {
        if (!onScreen) return
        askSoon('shown')
        const onFocus = (): void => askSoon('focus')
        window.addEventListener('focus', onFocus)
        return () => {
            window.removeEventListener('focus', onFocus)
            cancel()
        }
    }, [askSoon, cancel, onScreen])

    return { askSoon, ask, asking, refused }
}
