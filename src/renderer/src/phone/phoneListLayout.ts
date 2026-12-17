/** List or Tree — the phone's two ways to draw the Mac's All sessions (the Mac also has Folders; the phone does not). */
export type ListLayout = 'list' | 'tree'

/**
 * List or Tree (7c4165af) — this phone's own choice, as the Mac keeps its own (`sidebar-all-sessions-layout`).
 * Storage can throw (a private window): then it is List each time.
 */
const LAYOUT_KEY = 'phone-session-layout'
export function readLayout(): ListLayout {
    try {
        return localStorage.getItem(LAYOUT_KEY) === 'tree' ? 'tree' : 'list'
    } catch {
        return 'list'
    }
}
export function keepLayout(layout: ListLayout): void {
    try {
        localStorage.setItem(LAYOUT_KEY, layout)
    } catch {
        // not kept: the next visit starts at List
    }
}
