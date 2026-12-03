import { DOC_ZOOM_STEPS, nextDocZoom } from './docZoom'

/**
 * Zoom on the Map tab (fb-1203 942dddd9): ⌘+ / ⌘- / ⌘0 while the focus is in the Map, the − 100% + buttons, and ⌘ or
 * pinch on the wheel. The keys and buttons step like a browser (the document zoom's levels, 5c6ddf8f); the wheel is
 * smooth. Memory only — the next Map tab starts where the last one left off until the app quits.
 */
export const MAP_ZOOM_MIN = DOC_ZOOM_STEPS[0]
export const MAP_ZOOM_MAX = DOC_ZOOM_STEPS[DOC_ZOOM_STEPS.length - 1]
/** How fast the wheel zooms: a mouse wheel notch (deltaY ±100) is ×0.82 or ×1.22; a pinch sends small deltas, so it is smooth. */
const WHEEL_RATE = 0.002

const clamp = (zoom: number): number => Math.min(MAP_ZOOM_MAX, Math.max(MAP_ZOOM_MIN, zoom))

/** ⌘+ / ⌘- / ⌘0 and the buttons: the next browser level, or 100%. Null for any other key. */
export function nextMapZoom(zoom: number, key: string): number | null {
    return nextDocZoom(zoom, key)
}

/** ⌘ wheel or a pinch (Chromium sends a pinch as a wheel with ctrlKey): smooth, within the levels' ends. */
export function wheelMapZoom(zoom: number, deltaY: number): number {
    return Math.round(clamp(zoom * Math.exp(-deltaY * WHEEL_RATE)) * 1000) / 1000
}

/** The scroll offset that keeps the point under the pointer where it was when the zoom changes from `from` to `to`. */
export function scrollKeepingPoint(scroll: number, pointer: number, from: number, to: number): number {
    return Math.max(0, ((scroll + pointer) / from) * to - pointer)
}

let remembered = 1
export function rememberedMapZoom(): number {
    return remembered
}
export function rememberMapZoom(zoom: number): void {
    remembered = zoom
}

/** The Map on screen that takes the zoom keys while the focus is inside it. */
let target: { root: HTMLElement; zoom: (key: string) => void } | null = null

export function setMapZoomTarget(next: { root: HTMLElement; zoom: (key: string) => void } | null): void {
    target = next
}

/**
 * ⌘+ / ⌘- / ⌘0 (main sends them as `terminal-zoom`): zooms the Map when the focus is in it and returns true, so the
 * terminals keep their font — the same rule as a document (`zoomFocusedDocument`). False otherwise.
 */
export function zoomFocusedMap(key: string): boolean {
    const active = document.activeElement
    if (!target || !active || active === document.body || !target.root.contains(active)) return false
    target.zoom(key)
    return true
}
