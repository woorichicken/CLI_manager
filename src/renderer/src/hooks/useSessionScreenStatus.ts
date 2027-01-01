import { useMemo, useRef, useSyncExternalStore } from 'react'
import { drawnState, SessionScreenState, SessionScreenStatus, SessionScreenStatusMessage } from '../../../shared/types'
import { questionsOver } from '../utils/questionDrafts'
import { startYourTurn } from './useYourTurn'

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

export interface DrawnStatus extends SessionScreenStatus {
    /** the state main judged, when it is drawn as another (`drawnState`) */
    under?: SessionScreenState
}

export const judgedState = (status: Pick<DrawnStatus, 'state' | 'under'> | undefined): SessionScreenState => status?.under ?? status?.state ?? 'idle'

/** What a row reads: `enabled` false means the setting is off and the row falls back to its old badge rules. */
export interface RowScreenStatus {
    enabled: boolean
    status: DrawnStatus | null
}

const DISABLED: RowScreenStatus = { enabled: false, status: null }
const IDLE: RowScreenStatus = { enabled: true, status: null }

let enabled = false
/** Settings › Sidebar, under Show Session Status (agent visualisation ②) — each on unless turned off. */
export interface ScreenStatusOptions {
    /** "Mark finished sessions you have not seen": off, a `done` row shows as idle. */
    markUnseenDone: boolean
    /** "Status summary": the counts line above All sessions. */
    statusSummary: boolean
    /** "Summarize collapsed branches": a folded Tree row's `+4 · 1 waiting`. */
    summarizeBranches: boolean
}
let options: ScreenStatusOptions = { markUnseenDone: true, statusSummary: true, summarizeBranches: true }
const rows = new Map<string, RowScreenStatus>()
let agentsRun: readonly string[] = []
let drawn = new Map<string, RowScreenStatus>()
const listeners = new Set<() => void>()
let unsubscribeIpc: (() => void) | null = null

/** Everything at once, for the Board. A new object on every message, so a subscriber re-renders only then. */
export interface AllScreenStatuses {
    running: boolean
    statuses: ReadonlyMap<string, DrawnStatus>
}
let all: AllScreenStatuses = { running: false, statuses: new Map() }

function apply(message: SessionScreenStatusMessage): void {
    enabled = message.enabled
    if (message.reset) rows.clear()
    for (const change of message.changes) {
        if (change.state === 'idle') rows.delete(change.sessionId)
        else rows.set(change.sessionId, { enabled: true, status: change })
    }
    agentsRun = message.agentsRun ?? (message.reset ? [] : agentsRun)
    const next = new Map(rows)
    for (const sessionId of agentsRun) {
        const under = judgedState(rows.get(sessionId)?.status ?? undefined)
        const state = drawnState(under, true)
        const before = drawn.get(sessionId)
        if (state !== under) next.set(sessionId, before?.status?.under === under ? before : { enabled: true, status: { sessionId, state, under } })
    }
    drawn = next
    const statuses = new Map<string, DrawnStatus>()
    for (const [id, row] of drawn) if (row.status) statuses.set(id, row.status)
    all = { running: message.running ?? message.enabled, statuses }
    questionsOver(id => statuses.get(id)?.state === 'waiting')
    notify()
}

function notify(): void {
    for (const listener of listeners) listener()
}

/** The Sidebar settings that change what rows and the summary show; App sets them when settings load or change. */
export function setScreenStatusOptions(next: ScreenStatusOptions): void {
    if (next.markUnseenDone === options.markUnseenDone && next.statusSummary === options.statusSummary && next.summarizeBranches === options.summarizeBranches) return
    options = { ...next }
    notify()
}

/** The options, for the summary line and folded rows. The object keeps its identity until one changes. */
export function useScreenStatusOptions(): ScreenStatusOptions {
    return useSyncExternalStore(subscribe, () => options)
}

/** A row as shown: `done` drops out while the setting for it is off. */
function shownRow(sessionId: string): RowScreenStatus {
    if (!enabled) return DISABLED
    const row = drawn.get(sessionId)
    if (!row) return IDLE
    return row.status?.state === 'done' && !options.markUnseenDone ? IDLE : row
}

function shownState(sessionId: string): SessionScreenState {
    return shownRow(sessionId).status?.state ?? 'idle'
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener)
    if (!unsubscribeIpc) {
        startYourTurn()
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
    return useSyncExternalStore(subscribe, () => shownRow(sessionId))
}

/** How many of these sessions are in each state (idle is not counted). Pure, for tests. */
export function countScreenStates(sessionIds: readonly string[], stateOf: (id: string) => SessionScreenState): Omit<ScreenStatusCounts, 'enabled'> {
    const counts = { waiting: 0, error: 0, done: 0, working: 0 }
    for (const id of sessionIds) {
        const state = stateOf(id)
        if (state !== 'idle') counts[state]++
    }
    return counts
}

/** How many of these sessions show each state; `enabled` false while the dots are off. */
export interface ScreenStatusCounts {
    enabled: boolean
    waiting: number
    error: number
    done: number
    working: number
}

/**
 * Counts for a set of sessions (the status summary above the list, a folded Tree row's summary). The snapshot is a
 * short string, so a component re-renders only when its own counts change — not on every dot in the app.
 */
export function useScreenStatusCounts(sessionIds: readonly string[]): ScreenStatusCounts {
    const key = useSyncExternalStore(subscribe, () => {
        if (!enabled) return 'off'
        const c = countScreenStates(sessionIds, shownState)
        return `${c.waiting},${c.error},${c.done},${c.working}`
    })
    return useMemo(() => {
        if (key === 'off') return { enabled: false, waiting: 0, error: 0, done: 0, working: 0 }
        const [waiting, error, done, working] = key.split(',').map(Number)
        return { enabled: true, waiting, error, done, working }
    }, [key])
}

/**
 * The sessions (of these) that show `state` now, for the summary's filter; null while no filter is on. Re-renders
 * its caller only when that set changes.
 */
export function useSessionIdsInState(state: SessionScreenState | null, sessionIds: readonly string[]): Set<string> | null {
    const key = useSyncExternalStore(subscribe, () => (state === null ? '' : sessionIds.filter((id) => shownState(id) === state).join('\n')))
    return useMemo(() => (state === null ? null : new Set(key ? key.split('\n') : [])), [state, key])
}

/**
 * Every session's status whatever the sidebar setting — only while main runs the poller (the Board asks it to).
 * `live` false (a Board or Map tab behind the sessions) holds the last value: nothing is drawn there, so a dot
 * changing must not re-render the whole page (④). It reads the store again as soon as it is live.
 */
export function useAllSessionScreenStatuses(live = true): AllScreenStatuses {
    const held = useRef(all)
    return useSyncExternalStore(subscribe, () => {
        if (live) held.current = all
        return held.current
    })
}
