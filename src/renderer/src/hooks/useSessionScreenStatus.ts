import { useSyncExternalStore } from 'react'
import { SessionScreenStatus, SessionScreenStatusMessage } from '../../../shared/types'

/**
 * Sidebar status dots judged in main from each screen (Settings > Sidebar
 * "Show Session Status"). Main sends only the sessions whose dot changed.
 *
 * A module-level store rather than state in App: a status change re-renders
 * the one row it belongs to, not the App and every sidebar row with it.
 * Each row selects its own entry, and unchanged entries keep their identity.
 *
 * The Board tab (agent visualisation ③) reads the same store as a whole. Main
 * also runs the poller for an open Board while the sidebar setting is off: then
 * `running` is true and `enabled` false — the store keeps the statuses for the
 * Board, the rows still see DISABLED and keep their old badges.
 */

/** What a row reads: `enabled` false means the setting is off and the row falls back to its old badge rules. */
export interface RowScreenStatus {
    enabled: boolean
    status: SessionScreenStatus | null
}

const DISABLED: RowScreenStatus = { enabled: false, status: null }
const IDLE: RowScreenStatus = { enabled: true, status: null }

let enabled = false
const rows = new Map<string, RowScreenStatus>()
const listeners = new Set<() => void>()
let unsubscribeIpc: (() => void) | null = null

/** Everything at once, for the Board. A new object on every message, so a subscriber re-renders only then. */
export interface AllScreenStatuses {
    running: boolean
    statuses: ReadonlyMap<string, SessionScreenStatus>
}
let all: AllScreenStatuses = { running: false, statuses: new Map() }

function apply(message: SessionScreenStatusMessage): void {
    enabled = message.enabled
    if (message.reset) rows.clear()
    for (const change of message.changes) {
        if (change.state === 'idle') rows.delete(change.sessionId)
        else rows.set(change.sessionId, { enabled: true, status: change })
    }
    const statuses = new Map<string, SessionScreenStatus>()
    for (const [id, row] of rows) if (row.status) statuses.set(id, row.status)
    all = { running: message.running ?? message.enabled, statuses }
    for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener)
    if (!unsubscribeIpc) {
        unsubscribeIpc = window.api.onSessionScreenStatus(apply)
        // Dots shown before this window (re)loaded were sent to nobody.
        window.api.getSessionScreenStatuses().then(apply).catch(() => {})
    }
    return () => {
        listeners.delete(listener)
        if (listeners.size === 0 && unsubscribeIpc) {
            unsubscribeIpc()
            unsubscribeIpc = null
        }
    }
}

export function useSessionScreenStatus(sessionId: string): RowScreenStatus {
    return useSyncExternalStore(subscribe, () => (enabled ? rows.get(sessionId) ?? IDLE : DISABLED))
}

/** Every session's status whatever the sidebar setting — only while main runs the poller (the Board asks it to). */
export function useAllSessionScreenStatuses(): AllScreenStatuses {
    return useSyncExternalStore(subscribe, () => all)
}
