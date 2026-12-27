import { useEffect, useRef, type RefObject } from 'react'
import { onScreen } from '../utils/sessionInputFocus'

/** Layers that take Esc themselves — a dialog, a menu, a preview, a popover (the Map's list, kept in step). */
const ESCAPE_LAYERS = '[aria-modal="true"], [role="dialog"], [role="menu"], [data-file-preview], [data-testid="inbox-popover"], .fixed.inset-0'

export function hasPageTabEscapeLayer(page: HTMLElement): boolean {
    return Array.from(document.querySelectorAll<HTMLElement>(ESCAPE_LAYERS)).some((layer) => !layer.contains(page) && onScreen(layer))
}

function holdsText(target: Node | null): boolean {
    if (target instanceof HTMLInputElement && target.type === 'checkbox') return false
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return target.value.length > 0
    return target instanceof HTMLElement && target.isContentEditable && (target.textContent ?? '').length > 0
}

/**
 * Esc on a page tab in front (the System Monitor, Plugins — fb-1203 review of #261; the Loop tab — fb-1204): back to the session tab, as the
 * Map does. Only while in front — a tab behind leaves Esc to the terminal (an agent's Stop). A layer that is open when
 * the key goes down (an install dialog in the page, a popover elsewhere) keeps that Esc; so does a handler that
 * already took it, and a field that still holds words (it clears them first). A layer kept in a page tab that is
 * behind does not count: it is not on screen.
 */
export function usePageTabEscape(root: RefObject<HTMLElement | null>, active: boolean, onBack: () => void, ignoreRepeats = false): void {
    const back = useRef(onBack)
    back.current = onBack
    useEffect(() => {
        if (!active) return
        let layerOpenAtKeyDown = false
        const beforeAnyone = (event: KeyboardEvent): void => {
            const page = root.current
            layerOpenAtKeyDown = event.key === 'Escape' && page !== null && hasPageTabEscapeLayer(page)
        }
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || (ignoreRepeats && event.repeat) || layerOpenAtKeyDown) return
            const page = root.current
            const target = event.target as Node | null
            if (!page || (target && target !== document.body && !page.contains(target))) return
            // A field with words in it keeps Esc (it clears them, or simply nothing): leaving the tab is the next Esc.
            if (holdsText(target)) return
            // A terminal or a Chat in the page (the Loop tab's loops and Autocron Chat — fb-1204) keeps Esc: there it is
            // an agent's Stop, never «leave the tab».
            if (target instanceof Element && target.closest('.xterm, .chat-view')) return
            event.preventDefault()
            back.current()
        }
        window.addEventListener('keydown', beforeAnyone, true)
        window.addEventListener('keydown', onKeyDown)
        return () => {
            window.removeEventListener('keydown', beforeAnyone, true)
            window.removeEventListener('keydown', onKeyDown)
        }
    }, [active, root, ignoreRepeats])
}
