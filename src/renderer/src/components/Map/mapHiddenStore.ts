import { useSyncExternalStore } from 'react'
import {
    focusSetFor,
    hideIsEmpty,
    NO_HIDE,
    readFocusSets,
    readMapHide,
    savedFocusSets,
    withHidden,
    withoutFocusSet,
    type MapFocusSet,
    type MapHide,
    type MapHideUnit
} from './mapHidden'

export const MAP_HIDE_KEY = 'map-hidden'
export const MAP_FOCUS_SETS_KEY = 'map-focus-sets'

interface MapHiddenState {
    hide: MapHide
    sets: MapFocusSet[]
}

let state: MapHiddenState | null = null
const listeners = new Set<() => void>()

function storage(): Storage | null {
    try {
        return globalThis.localStorage ?? null
    } catch {
        return null
    }
}

function load(): MapHiddenState {
    const store = storage()
    try {
        return {
            hide: readMapHide(store?.getItem(MAP_HIDE_KEY) ?? null),
            sets: readFocusSets(store?.getItem(MAP_FOCUS_SETS_KEY) ?? null)
        }
    } catch {
        return { hide: NO_HIDE, sets: [] }
    }
}

function current(): MapHiddenState {
    if (state === null) state = load()
    return state
}

function write(next: MapHiddenState): void {
    const was = current()
    state = next
    const store = storage()
    try {
        if (next.hide !== was.hide) {
            if (hideIsEmpty(next.hide)) store?.removeItem(MAP_HIDE_KEY)
            else store?.setItem(MAP_HIDE_KEY, JSON.stringify(next.hide))
        }
        if (next.sets !== was.sets) store?.setItem(MAP_FOCUS_SETS_KEY, JSON.stringify(next.sets))
    } catch {
        // storage full or blocked: the choice holds for this run
    }
    for (const listener of listeners) listener()
}

export function mapHiddenState(): MapHiddenState {
    return current()
}

export function hideInMap(unit: MapHideUnit, id: string): void {
    const now = current()
    const hide = withHidden(now.hide, unit, id)
    if (hide !== now.hide) write({ ...now, hide })
}

export function showAllInMap(): void {
    const now = current()
    if (!hideIsEmpty(now.hide)) write({ ...now, hide: NO_HIDE })
}

export function applyMapFocus(name: string): void {
    const now = current()
    const set = now.sets.find(entry => entry.name === name)
    if (set) write({ ...now, hide: set.hide })
}

export function saveMapFocus(name: string): void {
    const now = current()
    const sets = savedFocusSets(now.sets, name, now.hide)
    write({ ...now, sets, hide: focusSetFor(sets, now.hide)?.hide ?? now.hide })
}

export function deleteMapFocus(name: string): void {
    const now = current()
    const sets = withoutFocusSet(now.sets, name)
    if (sets.length !== now.sets.length) write({ ...now, sets })
}

function onStorage(event: StorageEvent): void {
    if (event.key !== null && event.key !== MAP_HIDE_KEY && event.key !== MAP_FOCUS_SETS_KEY) return
    state = null
    for (const listener of listeners) listener()
}

export function subscribeMapHidden(listener: () => void): () => void {
    if (listeners.size === 0) {
        state = null
        if (typeof window !== 'undefined') window.addEventListener('storage', onStorage)
    }
    listeners.add(listener)
    return () => {
        listeners.delete(listener)
        if (listeners.size === 0 && typeof window !== 'undefined') window.removeEventListener('storage', onStorage)
    }
}

export function useMapHidden(): MapHiddenState {
    return useSyncExternalStore(subscribeMapHidden, current)
}

export function reloadMapHiddenForTest(): void {
    state = null
}
