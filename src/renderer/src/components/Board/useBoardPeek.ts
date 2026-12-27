import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { otherLayerOpen } from '../../utils/pageEscapeLayers'

interface BoardPeekInput {
    active: boolean
    root: RefObject<HTMLDivElement | null>
    isListed: (id: string) => boolean
    onShowSession: (id: string) => void
    onPeekChange?: (sessionId: string | null) => void
    /** Esc with no panel open: true when there was something to step back from */
    onStepBack: () => boolean
}

export interface PanelNow {
    open: boolean
    leaves: number
}

export interface BoardPeek {
    peekId: string | null
    /** a mouse press opens the panel beside the page; a key press or ⌘-click goes to the session */
    show: (id: string, go: boolean) => void
    close: () => void
    goTo: (id: string) => void
    /** now, not at the last render: is a panel open, and how many times one was closed or the page left */
    panelNow: () => PanelNow
}

/** The session shown in the panel beside the page: opened by a press, closed by Esc, gone when the page goes behind. */
export function useBoardPeek({ active, root, isListed, onShowSession, onPeekChange, onStepBack }: BoardPeekInput): BoardPeek {
    const [peekId, setPeekId] = useState<string | null>(null)
    const onShowSessionRef = useRef(onShowSession)
    onShowSessionRef.current = onShowSession
    const onStepBackRef = useRef(onStepBack)
    onStepBackRef.current = onStepBack

    const panel = useRef<PanelNow>({ open: false, leaves: 0 })
    const panelNow = useCallback(() => panel.current, [])
    const left = useCallback(() => {
        panel.current = { open: false, leaves: panel.current.leaves + 1 }
        setPeekId(null)
    }, [])

    const goTo = useCallback((id: string) => {
        left()
        onShowSessionRef.current(id)
    }, [left])
    const show = useCallback((id: string, go: boolean) => {
        if (go) return goTo(id)
        panel.current = { ...panel.current, open: true }
        setPeekId(id)
    }, [goTo])
    const listed = peekId !== null && isListed(peekId)
    useEffect(() => {
        if (peekId && !listed) left()
    }, [peekId, listed, left])
    useEffect(() => {
        if (!active) left()
    }, [active, left])

    // the App's ⌘W ends the session in the panel while it is open
    const onPeekChangeRef = useRef(onPeekChange)
    onPeekChangeRef.current = onPeekChange
    const shownPeekId = active && listed ? peekId : null
    useEffect(() => {
        onPeekChangeRef.current?.(shownPeekId)
    }, [shownPeekId])
    useEffect(() => () => onPeekChangeRef.current?.(null), [])

    /** Closes the panel and gives the focus back to the row it came from, so Enter and Tab go on from there. */
    const close = useCallback(() => {
        panel.current = { open: false, leaves: panel.current.leaves + 1 }
        setPeekId(current => {
            if (current) {
                const id = CSS.escape(current)
                window.requestAnimationFrame(() => {
                    root.current?.querySelector<HTMLElement>(`[data-board-card="${id}"], [data-work-turn-open="${id}"], [data-work-question-open="${id}"]`)?.focus()
                })
            }
            return null
        })
    }, [root])

    // Esc with the focus on the page (the panel closes itself) — unless another layer (the inbox, a menu) is open and
    // the focus is on the body: that Esc is the layer's
    useEffect(() => {
        if (!active) return
        let layerOpenAtKeyDown = false
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
            const target = event.target as Node | null
            if (target && target !== document.body && !root.current?.contains(target)) return
            if ((!target || target === document.body) && layerOpenAtKeyDown) return
            if (peekId) {
                event.preventDefault()
                close()
            } else if (onStepBackRef.current()) event.preventDefault()
        }
        const beforeAnyone = (event: KeyboardEvent): void => {
            layerOpenAtKeyDown = event.key === 'Escape' && root.current !== null && otherLayerOpen(root.current)
        }
        window.addEventListener('keydown', beforeAnyone, true)
        window.addEventListener('keydown', onKeyDown)
        return () => {
            window.removeEventListener('keydown', beforeAnyone, true)
            window.removeEventListener('keydown', onKeyDown)
        }
    }, [active, peekId, close, root])

    return { peekId, show, close, goTo, panelNow }
}
