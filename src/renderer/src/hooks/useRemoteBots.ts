import { useEffect, useRef, useSyncExternalStore } from 'react'
import type { RemoteBotHost } from '../../../shared/remoteBots'
import type { TerminalSession } from '../../../shared/types'
import { BOTS_REFRESH_MS } from '../utils/bots'

export interface RemoteBotMark {
    name: string
    hostName: string
    /** The ssh destination: only a session slice 3b shows from that host is this bot's. */
    host: string
    hostId: string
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
        for (const bot of host.bots) if (bot.sessionId) marks.set(bot.sessionId, { name: bot.name, hostName: host.hostName, host: host.host, hostId: host.hostId })
    }
    return marks
}

function load(): void {
    if (inFlight) return
    inFlight = true
    window.api.listRemoteBots()
        .then((hosts) => {
            if (JSON.stringify(hosts) === JSON.stringify(known.hosts)) return
            known = { hosts, marks: marksOf(hosts) }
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
 * The bots of the Remote hosts that run CLI Manager (decision 0027, 2026-12-19), read while `active` — the same rule and
 * pace as this Mac's bots folder; nothing is asked otherwise and the last answer is kept. Main asks each host at most
 * once at a time and backs off a host whose last read failed.
 */
export function useRemoteBots(active: boolean): RemoteBotHost[] {
    const snapshot = useSyncExternalStore(subscribe, () => known)
    const activeRef = useRef(active)
    activeRef.current = active
    useEffect(() => {
        if (!active) return
        load()
        const timer = setInterval(load, BOTS_REFRESH_MS)
        const onFocus = (): void => { if (activeRef.current) load() }
        window.addEventListener('focus', onFocus)
        return () => {
            clearInterval(timer)
            window.removeEventListener('focus', onFocus)
        }
    }, [active])
    return snapshot.hosts
}

/** Session ids that are a bot's on another Mac — the folders draw them in the Bots section only. */
export function useRemoteBotSessionIds(): ReadonlyMap<string, RemoteBotMark> {
    return useSyncExternalStore(subscribe, () => known.marks)
}

/** The other Mac's bot this session is, for its row's bot mark. */
export function useRemoteBotOf(session: Pick<TerminalSession, 'id' | 'remote'>): RemoteBotMark | undefined {
    const mark = useSyncExternalStore(subscribe, () => known.marks.get(session.id))
    return mark && session.remote?.hostOwned && session.remote.host === mark.host ? mark : undefined
}
