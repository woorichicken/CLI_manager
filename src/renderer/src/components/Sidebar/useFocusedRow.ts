import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'

const FOCUS_BACK_MS = 500

const keyOf = (row: HTMLElement | null | undefined): string | undefined => row?.dataset.sidebarBot ?? row?.dataset.sidebarRemoteBot

export function useFocusedRow(list: RefObject<HTMLElement | null>): { focusedRow: string | null; expectFocus: (key: string) => void } {
    const [focusedRow, setFocusedRow] = useState<string | null>(null)
    const timer = useRef<number | undefined>(undefined)
    const rowWithFocus = useCallback((): string | null => {
        const at = document.activeElement
        return (list.current?.contains(at) && keyOf(at?.closest<HTMLElement>('[data-sidebar-bot], [data-sidebar-remote-bot]'))) || null
    }, [list])
    const lookAgain = useCallback(() => {
        window.clearTimeout(timer.current)
        timer.current = window.setTimeout(() => setFocusedRow(rowWithFocus()), FOCUS_BACK_MS)
    }, [rowWithFocus])
    useEffect(() => {
        const box = list.current
        if (!box) return
        const onFocusIn = (): void => {
            const key = rowWithFocus()
            if (key) setFocusedRow(key)
            lookAgain()
        }
        box.addEventListener('focusin', onFocusIn)
        box.addEventListener('focusout', lookAgain)
        return () => {
            box.removeEventListener('focusin', onFocusIn)
            box.removeEventListener('focusout', lookAgain)
            window.clearTimeout(timer.current)
        }
    }, [list, lookAgain, rowWithFocus])
    const expectFocus = useCallback((key: string) => {
        setFocusedRow(key)
        lookAgain()
    }, [lookAgain])
    return { focusedRow, expectFocus }
}
