import { useEffect, useSyncExternalStore } from 'react'
import type { RemoteBotHost } from '../../../shared/remoteBots'
import type { TerminalSession } from '../../../shared/types'

export interface RemoteBotMark {
    name: string
    hostName: string
    /** The ssh destination: only a session slice 3b shows from that host is this bot's. */
    host: string
    hostId: string
    displayName?: string
    picture?: string
}

/** The other Mac's bot a session of this app is: a host session (slice 3b) of that very host, under the bot's session id. */
export function remoteBotOfSession(marks: ReadonlyMap<string, RemoteBotMark>, session: Pick<TerminalSession, 'id' | 'remote'>): RemoteBotMark | undefined {
    const mark = marks.get(session.id)
    return mark && session.remote?.hostOwned && session.remote.host === mark.host ? mark : undefined
}

interface Known {
    hosts: RemoteBotHost[]
    /** A bot's session id → its bot: the session slice 3b shows here is that bot's. */
    marks: ReadonlyMap<string, RemoteBotMark>
}

/** Each read is an ssh call per host: slower than this Mac's own folder, and none while the window is away. */
export const REMOTE_BOTS_REFRESH_MS = 20_000

/** The window is in front: nobody looks at the rows otherwise, so another Mac is not asked. */
function windowInFront(): boolean {
    return document.visibilityState !== 'hidden' && document.hasFocus()
}

const EMPTY: Known = { hosts: [], marks: new Map() }
let known: Known = EMPTY
const listeners = new Set<() => void>()
let inFlight = false

function subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
}

function marksOf(hosts: RemoteBotHost[]): Map<string, RemoteBotMark> {
    const marks = new Map<string, RemoteBotMark>()
    for (const host of hosts) {
        for (const bot of host.bots) if (bot.sessionId) {
            const { name, displayName, picture } = bot
            marks.set(bot.sessionId, { name, displayName, picture, hostName: host.hostName, host: host.host, hostId: host.hostId })
        }
    }
    return marks
}

function load(): void {
    if (inFlight) return
    inFlight = true
    window.api.listRemoteBots()
        .then((hosts) => {
            if (JSON.stringify(hosts) === JSON.stringify(known.hosts)) return
            const marks = marksOf(hosts)
            // a count that moved on some row is no change to which session is whose
            known = { hosts, marks: JSON.stringify([...marks]) === JSON.stringify([...known.marks]) ? known.marks : marks }
            for (const listener of listeners) listener()
        })
        .catch(() => {})
        .finally(() => {
            inFlight = false
        })
}

/** Read again now (after a press opened a bot there: its session id is new). */
export function reloadRemoteBots(): void {
    load()
}

/**
 * The bots of the Remote hosts that run CLI Manager (decision 0027, 2026-12-19), read while `active` — the section on
 * screen, as this Mac's bots folder: once when it comes up, then every 20 s and on focus, only while the window is in
 * front. Nothing is asked otherwise and the last answer is kept. Main asks each host at most once at a time and backs
 * off a host whose last read failed.
 */
export function useRemoteBots(active: boolean): RemoteBotHost[] {
    const snapshot = useSyncExternalStore(subscribe, () => known)
    useEffect(() => (active ? startRemoteBotsReading() : undefined), [active])
    return snapshot.hosts
}

let readers = 0
let readTimer: ReturnType<typeof setInterval> | null = null
const readOnFocus = (): void => load()

/**
 * One more place that shows other Macs' bots (the sidebar's section, the Map tab): they share one timer and one focus
 * listener, each host being an ssh call. A new reader asks once now; the returned stop ends its share.
 */
export function startRemoteBotsReading(): () => void {
    readers += 1
    if (readers === 1) {
        readTimer = setInterval(() => { if (windowInFront()) load() }, REMOTE_BOTS_REFRESH_MS)
        window.addEventListener('focus', readOnFocus)
    }
    load()
    let stopped = false
    return () => {
        if (stopped) return
        stopped = true
        readers -= 1
        if (readers > 0) return
        if (readTimer !== null) clearInterval(readTimer)
        readTimer = null
        window.removeEventListener('focus', readOnFocus)
    }
}

/** Session ids that are a bot's on another Mac — the folders draw them in the Bots section only. */
export function useRemoteBotSessionIds(): ReadonlyMap<string, RemoteBotMark> {
    return useSyncExternalStore(subscribe, () => known.marks)
}

/** By the last list read — asks no Mac anything. */
export function isKnownRemoteBot(session: Pick<TerminalSession, 'id' | 'remote'>): boolean {
    return remoteBotOfSession(known.marks, session) !== undefined
}

/** The other Mac's bot this session is, for its row's bot mark. */
export function useRemoteBotOf(session: Pick<TerminalSession, 'id' | 'remote'>): RemoteBotMark | undefined {
    const mark = useSyncExternalStore(subscribe, () => known.marks.get(session.id))
    return mark && session.remote?.hostOwned && session.remote.host === mark.host ? mark : undefined
}
