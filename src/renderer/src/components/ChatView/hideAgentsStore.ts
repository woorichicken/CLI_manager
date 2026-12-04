import { useSyncExternalStore } from 'react'

/**
 * The Chat's «Agents» toggle (451d891a), per session and kept (a2ac84b9 «키면 유지가 안되는데»): hiding what other
 * sessions sent stays on for that session when another session is shown and after a restart. localStorage
 * `chat-hide-agents` — on this Mac, and on a phone its own (each device chooses). Only the sessions with it on are
 * stored; a closed session's entry goes when the app prunes (`pruneHiddenAgents`, once the sessions are in).
 * A module store: the chat on screen and a peek pane of the same session read and set the one value.
 * Settings › Chat «Messages from other sessions: Hide» still wins — the chat hides them whatever this says.
 */

const STORAGE_KEY = 'chat-hide-agents'

function load(): Set<string> {
    try {
        const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]') as unknown
        return new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string' && id.length > 0) : [])
    } catch {
        return new Set()
    }
}

let hidden: Set<string> | null = null
const listeners = new Set<() => void>()

/** read on first use, not at import: the phone page and tests set localStorage up before */
function current(): Set<string> {
    if (!hidden) hidden = load()
    return hidden
}

function save(next: Set<string>): void {
    hidden = next
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify([...next]))
    } catch {
        // storage full or blocked: the choice still holds for this run
    }
    for (const listener of listeners) listener()
}

export function hidesAgents(sessionId: string): boolean {
    return current().has(sessionId)
}

export function setHidesAgents(sessionId: string, on: boolean): void {
    if (hidesAgents(sessionId) === on) return
    const next = new Set(current())
    if (on) next.add(sessionId)
    else next.delete(sessionId)
    save(next)
}

/**
 * Drops the sessions that are gone. Call it only once the session list is really in — a prune against an empty list
 * (before the restore finished) would forget every choice, which is what this store is for.
 */
export function pruneHiddenAgents(exists: (sessionId: string) => boolean): void {
    const kept = [...current()].filter(exists)
    if (kept.length !== current().size) save(new Set(kept))
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
}

export function useHidesAgents(sessionId: string): boolean {
    return useSyncExternalStore(subscribe, () => hidesAgents(sessionId))
}

/** tests: start from what localStorage says now */
export function reloadHiddenAgentsForTest(): void {
    hidden = null
}
