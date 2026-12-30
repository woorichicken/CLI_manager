import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { hasPrimaryModifier } from '../../utils/platform'
import { otherLayerOpen } from '../../utils/pageEscapeLayers'

interface BoardPeekInput {
    active: boolean
    covered: boolean
    root: RefObject<HTMLDivElement | null>
    find: RefObject<HTMLInputElement | null>
    clearFind: () => void
    isListed: (id: string) => boolean
    hasSession: (id: string) => boolean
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

/** The session shown in the panel beside the page: opened by a press, closed by Esc. */
export function useBoardPeek({ active, covered, root, find, clearFind, isListed, hasSession, onShowSession, onPeekChange, onStepBack }: BoardPeekInput): BoardPeek {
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
    // Hide closes a listed session's panel. A draft can open an already hidden session again.
    const listedPeek = useRef<string | null>(null)
    const listed = peekId !== null && isListed(peekId)
    const exists = peekId !== null && hasSession(peekId)
    useLayoutEffect(() => {
        if (peekId && (!exists || (!listed && listedPeek.current === peekId))) left()
        listedPeek.current = listed ? peekId : null
    }, [peekId, listed, exists, left])
    useEffect(() => {
        if (!active && !covered) left()
    }, [active, covered, left])

    // the App's ⌘W ends the session in the panel while it is open
    const onPeekChangeRef = useRef(onPeekChange)
    onPeekChangeRef.current = onPeekChange
    const shownPeekId = active && exists ? peekId : null
    useLayoutEffect(() => {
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
            if (event.defaultPrevented || event.isComposing) return
            const target = event.target as HTMLElement | null
            const page = root.current
            if (!page || (target && target !== document.body && !page.contains(target))) return
            if (event.code === 'KeyF' && hasPrimaryModifier(event) && !event.altKey && !event.shiftKey) {
                if (target?.closest?.('[data-session-peek]') || otherLayerOpen(page)) return
                event.preventDefault()
                const focus = (): void => { find.current?.focus(); find.current?.select() }
                if (find.current) focus()
                else if (onStepBackRef.current()) window.requestAnimationFrame(focus)
                return
            }
            if (event.key !== 'Escape' || event.isComposing) return
            if ((!target || target === document.body) && layerOpenAtKeyDown) return
            if (find.current?.value && !target?.closest?.('[data-session-peek], textarea, [contenteditable="true"]')) {
                event.preventDefault()
                clearFind()
                find.current.focus()
                return
            }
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
    }, [active, peekId, close, root, find, clearFind])

    return { peekId, show, close, goTo, panelNow }
}
