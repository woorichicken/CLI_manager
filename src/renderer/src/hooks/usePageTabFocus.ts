import { createContext, useContext, useEffect, useRef, type RefObject } from 'react'

export const PageTabCovered = createContext(false)

/**
 * Keeps the keyboard on a page tab (a plugin's page, the Board, the Map) while it is in front of the sessions.
 *
 * The terminal under the page must not keep the keyboard — nor get it back (a dialog closing, a shortcut) while the
 * page is in front: focus that lands in the session area outside the page comes back to the page. Focus elsewhere
 * (the sidebar, the header) is left alone. One copy for the three pages that cover the session area (agent
 * visualisation ④ took it out of PluginTabPage and BoardPage).
 */
let pagesInFront = 0

/** A page tab covers the session area now: a keyboard handed back must not go to a terminal under it. */
export function pageTabInFront(): boolean {
    return pagesInFront > 0
}

export function usePageTabFocus(root: RefObject<HTMLElement | null>, active: boolean): void {
    useEffect(() => {
        if (!active) return
        pagesInFront += 1
        return () => {
            pagesInFront -= 1
        }
    }, [active])
    const covered = useContext(PageTabCovered)
    const last = useRef<HTMLElement | null>(null)
    useEffect(() => {
        if (!active) {
            if (!covered) last.current = null
            return
        }
        const page = root.current
        if (!page) return
        const target = last.current
        if (target && page.contains(target)) target.focus({ preventScroll: true })
        if (!target || document.activeElement !== target) page.focus()
        const onFocusIn = (event: FocusEvent): void => {
            const target = event.target
            if (!(target instanceof HTMLElement)) return
            if (page.contains(target)) last.current = target
            else if (page.parentElement?.contains(target)) page.focus()
        }
        document.addEventListener('focusin', onFocusIn)
        return () => document.removeEventListener('focusin', onFocusIn)
    }, [active, covered, root])
}
