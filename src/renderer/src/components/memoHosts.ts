import { useSyncExternalStore } from 'react'

/**
 * Where a session's memo is drawn while a reply thread is open beside its chat (fb-1204 7d23416f).
 *
 * A thread is a session of its own, so it has its own memo: while the parent's chat shows the thread card, the
 * parent's memo moves into the chat on the left (`main` — the chat's own column, left of the card) and the thread's
 * memo comes into the card (`thread`). Each session keeps ONE memo pad — App's — and the pad is only drawn
 * elsewhere (a portal), so there is never a second pad for the same session to save over the first.
 *
 * ChatView registers the places; SessionMemo reads its own session's place. Nothing here touches window.api.
 */
export type MemoHostKind = 'main' | 'thread'
export interface MemoHost {
    kind: MemoHostKind
    element: HTMLElement
}

const hosts = new Map<string, MemoHost>()
const listeners = new Set<() => void>()

function notify(): void {
    for (const listener of listeners) listener()
}

/** Draws `sessionId`'s memo in `element` from now on. */
export function setMemoHost(sessionId: string, kind: MemoHostKind, element: HTMLElement): void {
    const current = hosts.get(sessionId)
    if (current?.element === element && current.kind === kind) return
    hosts.set(sessionId, { kind, element })
    notify()
}

/** `element` stops being `sessionId`'s memo place; a newer place (another chat showing the same thread) stays. */
export function clearMemoHost(sessionId: string, element: HTMLElement): void {
    if (hosts.get(sessionId)?.element !== element) return
    hosts.delete(sessionId)
    notify()
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => {
        listeners.delete(listener)
    }
}

/** The place `sessionId`'s memo is drawn in instead of its own session area, or undefined. */
export function memoHostOf(sessionId: string): MemoHost | undefined {
    return hosts.get(sessionId)
}

export function useMemoHost(sessionId: string): MemoHost | undefined {
    return useSyncExternalStore(subscribe, () => memoHostOf(sessionId))
}

/**
 * The memo ⌘J and the memo keys act on while the keyboard is in a thread card: the thread's own when it is drawn in
 * the card; otherwise (the thread is also on screen in a split pane and keeps its memo there) the chat the card
 * belongs to — never a memo out of the card's sight (#281 review). Null: the keyboard is not in a thread card.
 */
export function focusedThreadMemoSessionId(): string | null {
    const active = typeof document === 'undefined' ? null : document.activeElement
    const card = active instanceof HTMLElement ? active.closest<HTMLElement>('[data-memo-host]') : null
    const sessionId = card?.dataset.memoHost
    if (!card || !sessionId) return null
    if (hosts.get(sessionId)?.kind === 'thread' && card.querySelector(`[data-session-memo-toggle="${CSS.escape(sessionId)}"]`)) return sessionId
    return card.parentElement?.closest<HTMLElement>('[data-session-id]')?.dataset.sessionId ?? null
}
