import { useSyncExternalStore } from 'react'

/**
 * Where a session's memo is drawn while a reply thread is open beside its chat (fb-1204 7d23416f).
 *
 * A thread is a session of its own, so it has its own memo: while the parent's chat shows the thread card, the
 * parent's memo moves into the chat on the left (`main` — the chat's own column, left of the card) and the thread's
 * memo comes into the card (`thread`). Each session keeps ONE memo pad — App's — and the pad is only drawn
 * elsewhere (a portal), so there is never a second pad for the same session to save over the first.
 *
 * The Board's and the Map's session panel draws the session's memo in the panel (`peek`, fb-1206 d8a0006b · 770ed2c3):
 * the page covers the session area, so the panel holds it even when that session is the one under the page.
 *
 * Places stack per session: the newest is drawn — a panel's before any other — and when it leaves the one before it is
 * drawn again (a thread card still open under a page keeps its memo once the page's panel closes).
 *
 * ChatView and ThreadPanel register the places; SessionMemo reads its own session's place. Nothing here touches window.api.
 */
export type MemoHostKind = 'main' | 'thread' | 'peek'
export interface MemoHost {
    kind: MemoHostKind
    element: HTMLElement
}

const hosts = new Map<string, MemoHost[]>()
const listeners = new Set<() => void>()

function notify(): void {
    for (const listener of listeners) listener()
}

/** Draws `sessionId`'s memo in `element` from now on. */
export function setMemoHost(sessionId: string, kind: MemoHostKind, element: HTMLElement): void {
    const places = hosts.get(sessionId) ?? []
    const top = places[places.length - 1]
    if (top?.element === element && top.kind === kind) return
    hosts.set(sessionId, [...places.filter((place) => place.element !== element), { kind, element }])
    notify()
}

/** `element` stops being `sessionId`'s memo place; a newer place (another chat showing the same thread) stays. */
export function clearMemoHost(sessionId: string, element: HTMLElement): void {
    const places = hosts.get(sessionId)
    if (!places?.some((place) => place.element === element)) return
    const rest = places.filter((place) => place.element !== element)
    if (rest.length) hosts.set(sessionId, rest)
    else hosts.delete(sessionId)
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
    const places = hosts.get(sessionId)
    if (!places?.length) return undefined
    // a page's panel covers the rest: a chat or a card under the page that registers later must not take the memo
    // out of sight (#332 review)
    return places.findLast((place) => place.kind === 'peek') ?? places[places.length - 1]
}

/**
 * Whether a session's memo is drawn at its place rather than in its own area: the parent's chat beside a thread card
 * ('main') only while the parent is on screen; a thread card ('thread') unless the thread is on screen itself; a page's
 * session panel ('peek') always — the page covers the session area, the session under it included.
 */
export function memoDrawnAt(kind: MemoHostKind, visible: boolean): boolean {
    if (kind === 'main') return visible
    if (kind === 'thread') return !visible
    return true
}

export function useMemoHost(sessionId: string): MemoHost | undefined {
    return useSyncExternalStore(subscribe, () => memoHostOf(sessionId))
}

/**
 * The memo ⌘J and the memo keys act on while the keyboard is in a thread card or a page's session panel: that
 * session's own when it is drawn there; otherwise (the thread is also on screen in a split pane and keeps its memo
 * there) the chat the card belongs to — never a memo out of the card's sight (#281 review). Null: the keyboard is in
 * neither.
 */
export function focusedThreadMemoSessionId(): string | null {
    const active = typeof document === 'undefined' ? null : document.activeElement
    const card = active instanceof HTMLElement ? active.closest<HTMLElement>('[data-memo-host]') : null
    const sessionId = card?.dataset.memoHost
    if (!card || !sessionId) return null
    const place = memoHostOf(sessionId)
    if (place && place.kind !== 'main' && place.element === card && card.querySelector(`[data-session-memo-toggle="${CSS.escape(sessionId)}"]`)) return sessionId
    return card.parentElement?.closest<HTMLElement>('[data-session-id]')?.dataset.sessionId ?? null
}
