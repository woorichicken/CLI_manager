import { useSyncExternalStore } from 'react'

/**
 * Terminal or Chat, per session — remembered across restarts (localStorage
 * `session-view-modes`). A module store, so a header button and the session's
 * terminal slot read the same value without going through App state (which
 * would re-render every terminal on each toggle).
 */
export type SessionViewMode = 'terminal' | 'chat'

const STORAGE_KEY = 'session-view-modes'
const TERMINAL_KEY = 'session-terminal-view-ids'

function read(key: string): unknown {
    try {
        return JSON.parse(localStorage.getItem(key) ?? 'null')
    } catch {
        return null
    }
}

function load(): Record<string, SessionViewMode> {
    const modes: Record<string, SessionViewMode> = {}
    const terminals = read(TERMINAL_KEY)
    if (Array.isArray(terminals)) {
        for (const id of terminals) if (typeof id === 'string') modes[id] = 'terminal'
    }
    const parsed = read(STORAGE_KEY)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [id, mode] of Object.entries(parsed)) {
            if (mode === 'chat' || mode === 'terminal') modes[id] = mode
        }
    }
    return modes
}

let modes = load()
const deferred = new Set<string>()
const typed = new Set<string>()

const listeners = new Set<() => void>()
const choices = new Map<string, number>()

export function noteRemoteTyping(id: string): void {
    if (!modes[id]) typed.add(id)
    else if (getSessionViewMode(id) === 'chat') {
        deferred.add(id)
        for (const listener of listeners) listener()
    }
}

function save(changes: Record<string, SessionViewMode>, disk: Record<string, SessionViewMode>): void {
    const next = { ...disk, ...changes }
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
        if (Object.keys(changes).some(id => changes[id] === 'terminal' || disk[id] === 'terminal')) {
            localStorage.setItem(TERMINAL_KEY, JSON.stringify(Object.keys(next).filter(id => next[id] === 'terminal')))
        }
    } catch {
        // storage full or blocked: the choice still holds for this run
    }
}

export function getSessionViewMode(sessionId: string): SessionViewMode {
    return deferred.has(sessionId) ? 'terminal' : modes[sessionId] ?? 'terminal'
}

export function setSessionViewMode(sessionId: string, mode: SessionViewMode): void {
    // going back to the chat (by any way) ends a peek
    if (mode === 'chat') setSessionPeek(sessionId, null)
    choices.set(sessionId, (choices.get(sessionId) ?? 0) + 1)
    const changed = getSessionViewMode(sessionId) !== mode
    deferred.delete(sessionId)
    typed.delete(sessionId)
    modes = { ...modes, [sessionId]: mode }
    const disk = load()
    if (disk[sessionId] !== mode) save({ [sessionId]: mode }, disk)
    if (changed) for (const listener of listeners) listener()
}

export function applyRemoteChatDefaults(
    updates: Array<{ sessionId: string; defaultView?: SessionViewMode; openNow?: boolean }>,
    visible: ReadonlySet<string>
): void {
    const fresh = updates.filter(({ sessionId, defaultView }) => defaultView && !modes[sessionId])
    if (!fresh.length) return
    const disk = load()
    const changes: Record<string, SessionViewMode> = {}
    let changed = false
    for (const { sessionId, defaultView, openNow } of fresh) {
        if (!defaultView || disk[sessionId]) continue
        const hadInput = typed.delete(sessionId)
        changes[sessionId] = defaultView
        if (defaultView === 'chat') {
            if (visible.has(sessionId) && (!openNow || hadInput)) deferred.add(sessionId)
            else changed = true
        }
    }
    if (!Object.keys(changes).length) return
    modes = { ...modes, ...changes }
    save(changes, disk)
    if (changed) for (const listener of listeners) listener()
}

export function syncVisibleRemoteViews(visible: ReadonlySet<string>): void {
    let changed = false
    let saved: Record<string, SessionViewMode> | undefined
    for (const id of deferred) {
        if (visible.has(id)) continue
        saved ??= load()
        deferred.delete(id)
        if (saved[id] === 'terminal') modes[id] = 'terminal'
        else changed = true
    }
    if (changed) for (const listener of listeners) listener()
}

export function subscribeSessionViewMode(listener: () => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
}

export function useSessionViewMode(sessionId: string | undefined): SessionViewMode {
    return useSyncExternalStore(subscribeSessionViewMode, () => (sessionId ? getSessionViewMode(sessionId) : 'terminal'))
}

/**
 * A new session flagged `TerminalSession.openInChat` (main decides: the template's «Open in», else Settings › Chat «Open
 * new sessions in») is switched to Chat the first time it is seen, once. Returns the ids switched now: the caller tells
 * main, which deletes the flag, so a restart or an empty localStorage cannot switch it again. `openInHandled` covers the
 * moment before main's answer, so a Terminal choice made at once is not undone.
 */
const openInHandled = new Set<string>()

export function applyOpenInChat(sessions: Array<{ id: string; openInChat?: boolean; remote?: unknown }>): string[] {
    const fresh = sessions.filter((session) => session.openInChat && !session.remote && !openInHandled.has(session.id)).map((session) => session.id)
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
