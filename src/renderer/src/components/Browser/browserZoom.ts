import { nextDocZoom } from '../../utils/docZoom'

/** The Browser page in front, which takes ⌘+ / ⌘- / ⌘0 while the focus is in its toolbar. */
let target: { root: HTMLElement; zoom: (key: string) => void } | null = null

export function setBrowserZoomTarget(next: { root: HTMLElement; zoom: (key: string) => void } | null): void {
    target = next
}

/** The tab's next zoom for a key, stepped like a document's (Chrome's levels); null for any other key. */
export function nextBrowserZoom(zoom: number, key: string): number | null {
    return nextDocZoom(zoom, key)
}

/**
 * ⌘+ / ⌘- / ⌘0 that main sends as `terminal-zoom` (the focus is in the window, not in a page): zooms the tab in front
 * when the focus is in the Browser page and returns true, so the terminals keep their font. Keys pressed inside the
 * page come from main as `browser-zoom-key` instead.
 */
export function zoomFocusedBrowser(key: string): boolean {
    const active = document.activeElement
    if (!target || !active || active === document.body || !target.root.contains(active)) return false
    target.zoom(key)
    return true
}
