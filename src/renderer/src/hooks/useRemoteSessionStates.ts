import { useSyncExternalStore } from 'react'
import type { RemoteConnectionInfo, RemoteConnectionState } from '../../../shared/remoteSession'

/**
 * Each remote session's connection (decision 0018, 2nd stage ①), as main reads it from the
 * terminal's own output: its state, since when, and the launcher's next try. A module store, not
 * App state: a host mark that changes colour re-renders only its own row and tab.
 */
const infos = new Map<string, RemoteConnectionInfo>()
const listeners = new Set<() => void>()
let started = false
export const withHostAway = <T extends { id: string }>(session: T): T & { hostAway: boolean } => ({ ...session, hostAway: (infos.get(session.id)?.state ?? 'connected') !== 'connected' })

function emit(): void {
    for (const listener of listeners) listener()
}

/** Subscribes once to main: the states so far, then every change. Also tells main when the network comes back. */
export function startRemoteSessionStates(): () => void {
    if (started) return () => {}
    started = true
    let alive = true
    void window.api.getRemoteSessionStates().then((initial) => {
        if (!alive) return
        for (const [id, info] of Object.entries(initial)) if (!infos.has(id)) infos.set(id, info)
        emit()
    })
    const off = window.api.onRemoteSessionState(({ sessionId, info }) => {
        if (info) infos.set(sessionId, info)
        else infos.delete(sessionId)
        emit()
    })
    // the network is back (Wi‑Fi rejoined, another network): launchers waiting between tries go now
    const online = (): void => window.api.remoteNetworkOnline()
    window.addEventListener('online', online)
    return () => {
        alive = false
        started = false
        off()
        window.removeEventListener('online', online)
    }
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
}

export function useRemoteSessionState(sessionId: string | undefined): RemoteConnectionState | undefined {
    return useSyncExternalStore(subscribe, () => (sessionId ? infos.get(sessionId)?.state : undefined))
}

/** The whole connection (since, next try) — for what shows a countdown. Same object until main sends a change. */
export function useRemoteConnectionInfo(sessionId: string | undefined): RemoteConnectionInfo | undefined {
    return useSyncExternalStore(subscribe, () => (sessionId ? infos.get(sessionId) : undefined))
}
