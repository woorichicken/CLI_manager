import { useEffect, useRef, type RefObject } from 'react'
import { keyboardIsLost, returnFocusToSession } from '../utils/sessionInputFocus'

interface ModalKeyboardOptions {
    /** Where the keyboard goes when the window opens (Settings: its search box). */
    initialFocus: () => HTMLElement | null
    /** Esc no one inside took: close what is open — a window inside first, then the modal (= Cancel). */
    onEscape: () => void
}

/**
 * The keyboard of a window that covers the whole app (Settings — fb-1205b 101a2274 · 4573feea):
 *  - on open it moves inside (`initialFocus`), so what the person types never reaches the terminal or Chat behind;
 *  - while open, focus that lands behind it — the session area, the sidebar, a memo opened by its key — comes back in;
 *    a window over it (`aria-modal` outside it: the feedback kit's, say) is left alone;
 *  - Esc that nothing inside took (a field clearing its words, a popover closing, a shortcut being recorded) calls
 *    `onEscape`; while another dialog is open (any `aria-modal` other than `dialog`) it stays that dialog's;
 *  - on close the keyboard goes back where it was (a terminal, a Chat box), or to the session on screen.
 */
export function useModalKeyboard(layer: RefObject<HTMLElement | null>, dialog: RefObject<HTMLElement | null>, open: boolean, options: ModalKeyboardOptions): void {
    const latest = useRef(options)
    latest.current = options
    useEffect(() => {
        if (!open) return
        const returnTo = document.activeElement instanceof HTMLElement ? document.activeElement : null
        let lastInside: HTMLElement | null = null
        const focusInside = (): void => {
            const target = (lastInside?.isConnected ? lastInside : null) ?? latest.current.initialFocus() ?? dialog.current
            target?.focus()
        }
        const frame = requestAnimationFrame(focusInside)
        const onFocusIn = (event: FocusEvent): void => {
            const target = event.target
            const root = layer.current
            if (!root || !(target instanceof Element)) return
            if (root.contains(target)) {
                if (target instanceof HTMLElement) lastInside = target
                return
            }
            // only the app behind it — another layer on top (its own aria-modal) keeps the keyboard
            if (target.closest('[aria-modal="true"]') || !document.getElementById('root')?.contains(target)) return
            focusInside()
        }
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
            const root = layer.current
            if (!root) return
            // a dialog of its own over or inside it (the plugin install, the feedback kit's password) keeps its Esc
            const otherDialog = Array.from(document.querySelectorAll('[aria-modal="true"]')).some((element) => element !== dialog.current)
            if (otherDialog) return
            event.preventDefault()
            latest.current.onEscape()
        }
        document.addEventListener('focusin', onFocusIn)
        window.addEventListener('keydown', onKeyDown)
        return () => {
            cancelAnimationFrame(frame)
            document.removeEventListener('focusin', onFocusIn)
            window.removeEventListener('keydown', onKeyDown)
            // after the window has gone from the page: the keyboard is on the body then
            window.setTimeout(() => {
                if (!keyboardIsLost()) return
                if (returnTo && returnTo !== document.body && returnTo.isConnected && !keyboardLostOn(returnTo)) returnTo.focus()
                if (keyboardIsLost()) returnFocusToSession()
            }, 0)
        }
    }, [open, layer, dialog])
}

/** `returnTo` can no longer take the keyboard (gone from the screen meanwhile). */
function keyboardLostOn(element: HTMLElement): boolean {
    if (typeof element.checkVisibility === 'function') return !element.checkVisibility({ visibilityProperty: true })
    return element.getClientRects().length === 0
}
