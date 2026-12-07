import { useEffect, type RefObject } from 'react'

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
    useEffect(() => {
        if (!active) return
        const page = root.current
        page?.focus()
        const onFocusIn = (event: FocusEvent): void => {
            const target = event.target as Node | null
            if (!page || !target || page.contains(target) || !page.parentElement?.contains(target)) return
            page.focus()
        }
        document.addEventListener('focusin', onFocusIn)
        return () => document.removeEventListener('focusin', onFocusIn)
    }, [active, root])
}
