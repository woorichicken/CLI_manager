import { useSyncExternalStore } from 'react'
import type { HostCatalogState, HostReachView } from '../../../shared/hostCatalog'

/**
 * How each Remote host that runs CLI Manager stands, and its sessions this Mac has no session for (decision 0030).
 * A module store, like the remote connection states: a host that drops re-renders only the rows that mark it.
 */
let state: HostCatalogState = { hosts: [] }
const byTarget = new Map<string, HostReachView>()
const listeners = new Set<() => void>()
let started = false

function set(next: HostCatalogState): void {
    state = next
    byTarget.clear()
    for (const host of next.hosts) if (host.target) byTarget.set(host.target, host)
    for (const listener of listeners) listener()
}

export function startHostCatalog(): () => void {
    if (started) return () => {}
    started = true
    let alive = true
    void window.api.getHostCatalog().then((initial) => {
        if (alive) set(initial)
    })
    const off = window.api.onHostCatalog((next) => set(next))
    return () => {
        alive = false
        started = false
        off()
    }
}

/** Ask every host now (Retry); the answer arrives as a change too. */
export async function retryHostCatalog(): Promise<void> {
    set(await window.api.retryHostCatalog())
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
}

export function useHostCatalogHosts(): HostReachView[] {
    return useSyncExternalStore(subscribe, () => state.hosts)
}

/** The host behind a remote session's ssh destination, or undefined when it is not a host this Mac reads. */
export function useHostReach(target: string | undefined): HostReachView | undefined {
    return useSyncExternalStore(subscribe, () => (target ? byTarget.get(target) : undefined))
}

/**
 * The host of a session that runs in that host's daemon (0024), while the host does not answer — undefined otherwise.
 * An ssh + tmux session (0018) to the same Mac keeps its own connection marks.
 */
export function useUnreachableHostOf(target: string | undefined, sessionId: string | undefined): HostReachView | undefined {
    const reach = useHostReach(target)
    return reach?.unreachable && sessionId && reach.sessionIds.includes(sessionId) ? reach : undefined
}
