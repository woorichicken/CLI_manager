import { useEffect, useRef } from 'react'

/** App marks the element that holds everything of one session's pane: its terminal, its Chat with any thread card, its memo. */
function paneOf(target: EventTarget | null): string | null {
    return target instanceof Element ? target.closest('[data-session-pane]')?.getAttribute('data-session-pane') ?? null : null
}

/**
 * The split pane the person presses in, or steps into with Tab, becomes the active one: ⌘W, ⌘K and the like go to it.
 * Focus by itself does not count — a Chat takes the keyboard when it comes on screen, a thread card when it opens.
 */
export function useSplitPanePress(paneIds: readonly string[] | undefined, activeIndex: number, choose: (index: number) => void): void {
    const enter = useRef((_sessionId: string | null): void => {})
    enter.current = (sessionId) => {
        const index = sessionId ? paneIds?.indexOf(sessionId) ?? -1 : -1
        if (index >= 0 && index !== activeIndex) choose(index)
    }
    const inSplit = paneIds !== undefined
    useEffect(() => {
        if (!inSplit) return
        let tabbing = false
        const onPointerDown = (event: PointerEvent): void => enter.current(paneOf(event.target))
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.key !== 'Tab' || event.metaKey || event.ctrlKey || event.altKey) return
            tabbing = true
            window.setTimeout(() => { tabbing = false }, 0)
        }
        const onFocusIn = (event: FocusEvent): void => {
            if (tabbing) enter.current(paneOf(event.target))
        }
        document.addEventListener('pointerdown', onPointerDown, true)
        document.addEventListener('keydown', onKeyDown, true)
        document.addEventListener('focusin', onFocusIn)
        return () => {
            document.removeEventListener('pointerdown', onPointerDown, true)
            document.removeEventListener('keydown', onKeyDown, true)
            document.removeEventListener('focusin', onFocusIn)
        }
    }, [inSplit])
}
