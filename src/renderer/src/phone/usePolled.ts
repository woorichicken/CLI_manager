import { useCallback, useEffect, useRef, useState } from 'react'

/** A read that never comes back (a phone changing networks) does not hold the next one longer than this. */
const READ_TIMEOUT_MS = 35_000

export interface Polled<T> {
    value: T | null
    /** The newest read did not get through; `value` is from an earlier one. */
    failed: unknown
    /** Reads now and settles when what is shown is at least that new. */
    reload: () => Promise<void>
}

/** Reads while the page is in front, one at a time, every `everyMs` — null: not on its own. */
export function usePolled<T>(read: (signal: AbortSignal) => Promise<T>, everyMs: number | null): Polled<T> {
    const [state, setState] = useState<{ value: T | null; failed: unknown }>({ value: null, failed: null })
    const newest = useRef(0)
    const running = useRef(false)
    const reload = useCallback(async (): Promise<void> => {
        const ticket = ++newest.current
        running.current = true
        try {
            const value = await read(AbortSignal.timeout(READ_TIMEOUT_MS))
            if (ticket === newest.current) setState({ value, failed: null })
        } catch (error) {
            if (ticket === newest.current) setState((kept) => ({ value: kept.value, failed: error ?? true }))
        } finally {
            if (ticket === newest.current) running.current = false
        }
    }, [read])
    useEffect(() => {
        if (everyMs === null) return undefined
        const look = (): void => {
            if (document.visibilityState === 'visible' && !running.current) void reload()
        }
        look()
        const timer = window.setInterval(look, everyMs)
        document.addEventListener('visibilitychange', look)
        return () => {
            window.clearInterval(timer)
            document.removeEventListener('visibilitychange', look)
        }
    }, [reload, everyMs])
    useEffect(() => () => {
        newest.current++
        running.current = false
    }, [read])
    return { ...state, reload }
}
