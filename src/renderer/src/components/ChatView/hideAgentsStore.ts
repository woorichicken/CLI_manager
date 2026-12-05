import { useSyncExternalStore } from 'react'

/**
 * The Chat's «Agents» toggle (451d891a): one choice for every chat (fb-1205 2b12a31d «agent hidden 이 각 세션이 아니라
 * 공통적으로 적용되었다면 좋겠다는거였어»). A press in any chat — the main one, a Board or Map side panel, a thread card —
 * turns it on or off everywhere, and every chat on screen follows at once (a module store; other windows of the app hear
 * it through the `storage` event). Kept in localStorage `chat-hide-agents-all` — on this Mac, and on a phone its own
 * (each device chooses).
 *
 * It replaced a per-session list (fb-1204b a2ac84b9, `chat-hide-agents`): read once, any session on it → on, and the old
 * key goes. Settings › Chat «Messages from other sessions: Hide» still wins — the chat hides them whatever this says.
 */

const STORAGE_KEY = 'chat-hide-agents-all'
const LEGACY_KEY = 'chat-hide-agents'

function readLegacy(): boolean {
    try {
        const parsed = JSON.parse(localStorage.getItem(LEGACY_KEY) ?? '[]') as unknown
        return Array.isArray(parsed) && parsed.some((id) => typeof id === 'string' && id.length > 0)
    } catch {
        return false
    }
}

function load(): boolean {
    try {
        const saved = localStorage.getItem(STORAGE_KEY)
        const hadLegacy = localStorage.getItem(LEGACY_KEY) !== null
        const on = saved !== null ? saved === 'true' : hadLegacy && readLegacy()
        if (hadLegacy) {
            localStorage.removeItem(LEGACY_KEY)
            if (saved === null) localStorage.setItem(STORAGE_KEY, String(on))
        }
        return on
    } catch {
        return false
    }
}

let hidden: boolean | null = null
const listeners = new Set<() => void>()

/** read on first use, not at import: the phone page and tests set localStorage up before */
function current(): boolean {
    if (hidden === null) hidden = load()
    return hidden
}

function notify(): void {
    for (const listener of listeners) listener()
}

export function hidesAgents(): boolean {
    return current()
}

export function setHidesAgents(on: boolean): void {
    if (current() === on) return
    hidden = on
    try {
        localStorage.setItem(STORAGE_KEY, String(on))
    } catch {
        // storage full or blocked: the choice still holds for this run
    }
    notify()
}

/** Another window of the app wrote the choice (the `storage` event fires only in the other windows). */
function onStorage(event: StorageEvent): void {
    if (event.key !== STORAGE_KEY && event.key !== null) return
    const was = current()
    hidden = null
    if (current() !== was) notify()
}

export function subscribeHidesAgents(listener: () => void): () => void {
    if (listeners.size === 0) {
        // nobody was listening: another window may have changed it meanwhile (no `storage` listener then) — read it again
        hidden = null
        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') window.addEventListener('storage', onStorage)
    }
    listeners.add(listener)
    return () => {
        listeners.delete(listener)
        if (listeners.size === 0 && typeof window !== 'undefined' && typeof window.removeEventListener === 'function') window.removeEventListener('storage', onStorage)
    }
}

export function useHidesAgents(): boolean {
    return useSyncExternalStore(subscribeHidesAgents, hidesAgents)
}

/** tests: start from what localStorage says now */
export function reloadHiddenAgentsForTest(): void {
    hidden = null
}
