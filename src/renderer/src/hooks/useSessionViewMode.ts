import { useSyncExternalStore } from 'react'

/**
 * Terminal or Chat, per session — remembered across restarts (localStorage
 * `session-view-modes`). A module store, so a header button and the session's
 * terminal slot read the same value without going through App state (which
 * would re-render every terminal on each toggle).
 */
export type SessionViewMode = 'terminal' | 'chat'

const STORAGE_KEY = 'session-view-modes'

function load(): Record<string, SessionViewMode> {
    try {
        const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as unknown
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
        const modes: Record<string, SessionViewMode> = {}
        for (const [id, mode] of Object.entries(parsed as Record<string, unknown>)) {
            if (mode === 'chat') modes[id] = 'chat'
        }
        return modes
    } catch {
        return {}
    }
}

let modes = load()
const listeners = new Set<() => void>()
const choices = new Map<string, number>()

function save(): void {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(modes))
    } catch {
        // storage full or blocked: the choice still holds for this run
    }
}

export function getSessionViewMode(sessionId: string): SessionViewMode {
    return modes[sessionId] ?? 'terminal'
}

export function setSessionViewMode(sessionId: string, mode: SessionViewMode): void {
    // going back to the chat (by any way) ends a peek
    if (mode === 'chat') setSessionPeek(sessionId, null)
    choices.set(sessionId, (choices.get(sessionId) ?? 0) + 1)
    if (getSessionViewMode(sessionId) === mode) return
    const next = { ...modes }
    // Terminal is the default: only Chat is stored, so closed sessions leave little behind.
    if (mode === 'chat') next[sessionId] = 'chat'
    else delete next[sessionId]
    modes = next
    save()
    for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
}

export function useSessionViewMode(sessionId: string | undefined): SessionViewMode {
    return useSyncExternalStore(subscribe, () => (sessionId ? getSessionViewMode(sessionId) : 'terminal'))
}

/**
 * A new session flagged `TerminalSession.openInChat` (main decides: the template's «Open in», else Settings › Chat «Open
 * new sessions in») is switched to Chat the first time it is seen, once. Returns the ids switched now: the caller tells
 * main, which deletes the flag, so a restart or an empty localStorage cannot switch it again. `openInHandled` covers the
 * moment before main's answer, so a Terminal choice made at once is not undone.
 */
const openInHandled = new Set<string>()

export function applyOpenInChat(sessions: Array<{ id: string; openInChat?: boolean }>): string[] {
    const fresh = sessions.filter((session) => session.openInChat && !openInHandled.has(session.id)).map((session) => session.id)
    for (const id of fresh) {
        openInHandled.add(id)
        setSessionViewMode(id, 'chat')
    }
    return fresh
}

/** When a session switched by `applyOpenInChat` is checked for an agent in front of its shell. */
export const OPEN_IN_CHAT_CHECKS_MS = [10_000, 20_000] as const

/**
 * Terminal fallback for a session opened on Chat whose agent never started (not installed, a typo in the template,
 * it quit at once): the shell is in front at both checks, so the Chat has nothing to talk to — it goes back to the
 * terminal. An agent in front at a check ends the watch; so does the person choosing a view in the meantime (pressing
 * Chat while on Chat counts). Run by the main window only, so a grid window does not watch the same session twice.
 */
export function watchOpenInChatStart(
    sessionId: string,
    shellInFront: () => Promise<boolean>,
    schedule: (run: () => void, ms: number) => unknown = setTimeout
): void {
    const choiceAtStart = choices.get(sessionId) ?? 0
    // another window (the grid) keeps its own copy of the modes: what it saved since is read back from storage
    const untouched = (): boolean => (choices.get(sessionId) ?? 0) === choiceAtStart && getSessionViewMode(sessionId) === 'chat' && load()[sessionId] === 'chat'
    const check = (index: number): void => {
        schedule(() => {
            if (!untouched()) return
            void shellInFront().then((shell) => {
                if (!shell || !untouched()) return
                if (index + 1 < OPEN_IN_CHAT_CHECKS_MS.length) check(index + 1)
                else setSessionViewMode(sessionId, 'terminal')
            }, () => undefined)
        }, OPEN_IN_CHAT_CHECKS_MS[index] - (index > 0 ? OPEN_IN_CHAT_CHECKS_MS[index - 1] : 0))
    }
    check(0)
}

/*
 * "Peek": a command only the terminal can show (`/config`, a bare `/model`) was sent from the
 * chat, so the session switched to its terminal. The terminal then carries a "Back to Chat" bar
 * until the person goes back or keeps the terminal (ovis terminalPeek). Not remembered across
 * restarts — it belongs to one moment.
 */
const peeks = new Map<string, string>()
const peekListeners = new Set<() => void>()
let peekVersion = 0

export function setSessionPeek(sessionId: string, command: string | null): void {
    if (command === null ? !peeks.has(sessionId) : peeks.get(sessionId) === command) return
    if (command === null) peeks.delete(sessionId)
    else peeks.set(sessionId, command)
    peekVersion++
    for (const listener of peekListeners) listener()
}

function subscribePeek(listener: () => void): () => void {
    peekListeners.add(listener)
    return () => peekListeners.delete(listener)
}

export function useSessionPeek(sessionId: string | undefined): string | null {
    useSyncExternalStore(subscribePeek, () => peekVersion)
    return sessionId ? peeks.get(sessionId) ?? null : null
}
