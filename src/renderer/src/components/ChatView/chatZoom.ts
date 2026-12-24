import { useSyncExternalStore } from 'react'
import { DOC_ZOOM_STEPS, nextDocZoom } from '../../utils/docZoom'

const STORAGE_KEY = 'chat-zoom'
const NORMAL = 1

function load(): number {
    try {
        const saved = Number(localStorage.getItem(STORAGE_KEY) ?? NORMAL)
        return DOC_ZOOM_STEPS.includes(saved) ? saved : NORMAL
    } catch {
        return NORMAL
    }
}

let loaded: number | null = null
const drawn = new Set<() => void>()
const beforeChange = new Set<() => void>()

export function chatZoom(): number {
    if (loaded === null) loaded = load()
    return loaded
}

function change(next: number): void {
    if (next === chatZoom()) return
    for (const listener of beforeChange) listener()
    loaded = next
    for (const listener of drawn) listener()
}

export function setChatZoom(next: number): void {
    change(next)
    try {
        localStorage.setItem(STORAGE_KEY, String(next))
    } catch {
        // storage full or blocked: the zoom still holds for this run
    }
}

/** `storage` fires only in the app's other windows. */
function onStorage(event: StorageEvent): void {
    if (event.key === STORAGE_KEY || event.key === null) change(load())
}

function subscribe(listener: () => void): () => void {
    if (drawn.size === 0) {
        loaded = null
        window.addEventListener('storage', onStorage)
    }
    drawn.add(listener)
    return () => {
        drawn.delete(listener)
        if (drawn.size === 0) window.removeEventListener('storage', onStorage)
    }
}

export function useChatZoom(): number {
    return useSyncExternalStore(subscribe, chatZoom)
}

export function onBeforeChatZoom(listener: () => void): () => void {
    beforeChange.add(listener)
    return () => {
        beforeChange.delete(listener)
    }
}

export function zoomFocusedChat(key: string): boolean {
    if (!document.activeElement?.closest('.chat-view')) return false
    const next = nextDocZoom(chatZoom(), key)
    if (next !== null) setChatZoom(next)
    return true
}

export interface HeldLine {
    element: Element
    shareAboveTop: number
}

export function innermostAtTop(scroller: HTMLElement): HeldLine | null {
    const top = scroller.getBoundingClientRect().top
    let held: HeldLine | null = null
    let parent: Element | undefined = scroller
    while (parent) {
        const next: Element | undefined = Array.from(parent.children).find((child) => {
            const box = child.getBoundingClientRect()
            return box.height > 0 && box.bottom > top
        })
        if (!next) break
        const box = next.getBoundingClientRect()
        held = { element: next, shareAboveTop: Math.max(0, (top - box.top) / box.height) }
        if (box.top >= top) break
        parent = next
    }
    return held
}

export function scrollToHeldLine(scroller: HTMLElement, held: HeldLine): void {
    if (!held.element.isConnected) return
    const box = held.element.getBoundingClientRect()
    scroller.scrollTop += (box.top + held.shareAboveTop * box.height - scroller.getBoundingClientRect().top) / chatZoom()
}
