import { useSyncExternalStore } from 'react'
import type { RemoteConnectionState } from '../../../shared/remoteSession'

/**
 * Each remote session's connection (decision 0018, 2nd stage ①), as main reads it from the
 * terminal's own output. A module store, not App state: a host mark that changes colour re-renders
 * only its own row and tab.
 */
const states = new Map<string, RemoteConnectionState>()
const listeners = new Set<() => void>()
let started = false

function emit(): void {
    for (const listener of listeners) listener()
}

/** Subscribes once to main: the states so far, then every change. */
export function startRemoteSessionStates(): () => void {
    if (started) return () => {}
    started = true
    let alive = true
    void window.api.getRemoteSessionStates().then((initial) => {
        if (!alive) return
        for (const [id, state] of Object.entries(initial)) if (!states.has(id)) states.set(id, state)
        emit()
    })
    const off = window.api.onRemoteSessionState(({ sessionId, state }) => {
        if (state) states.set(sessionId, state)
        else states.delete(sessionId)
        emit()
    })
    return () => {
        alive = false
        started = false
        off()
    }
}

export function useRemoteSessionState(sessionId: string | undefined): RemoteConnectionState | undefined {
    return useSyncExternalStore(
        (listener) => {
            listeners.add(listener)
            return () => listeners.delete(listener)
        },
        () => (sessionId ? states.get(sessionId) : undefined)
    )
}
