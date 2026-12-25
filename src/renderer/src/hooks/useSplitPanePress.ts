import { useEffect, useRef } from 'react'
import { sessionPaneOf } from '../utils/sessionInputFocus'

/**
 * The split pane the person works in is the active one: ⌘W, ⌘K and the like go to it. That is the pane they press in or step into
 * with Tab, once the keyboard is there too — a button that leaves the keyboard where it was (Stop, ★) changes nothing — and the
 * pane they type in. The keyboard moving by itself does not count: a Chat takes it when it comes on screen.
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
        let pressed: string | null = null
        let tabbing = false
        const onPointerDown = (event: PointerEvent): void => { pressed = sessionPaneOf(event.target) }
        const onPointerUp = (): void => {
            const keyboard = sessionPaneOf(document.activeElement)
            if (keyboard === null || keyboard === pressed) enter.current(pressed)
        }
        const onFocusIn = (event: FocusEvent): void => {
            const pane = sessionPaneOf(event.target)
            if (tabbing || pane === pressed) enter.current(pane)
        }
        const onKeyDown = (event: KeyboardEvent): void => {
            pressed = null
            if (event.metaKey || event.ctrlKey || event.altKey) return
            enter.current(sessionPaneOf(event.target))
            if (event.key !== 'Tab') return
            tabbing = true
            window.setTimeout(() => { tabbing = false }, 0)
        }
        document.addEventListener('pointerdown', onPointerDown, true)
        document.addEventListener('pointerup', onPointerUp, true)
        document.addEventListener('focusin', onFocusIn)
        document.addEventListener('keydown', onKeyDown, true)
        return () => {
            document.removeEventListener('pointerdown', onPointerDown, true)
            document.removeEventListener('pointerup', onPointerUp, true)
            document.removeEventListener('focusin', onFocusIn)
            document.removeEventListener('keydown', onKeyDown, true)
        }
    }, [inSplit])
}
