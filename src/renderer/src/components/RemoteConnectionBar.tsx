import { useEffect, useState } from 'react'
import { remoteHostLabel } from '../../../shared/remoteSession'
import { useRemoteConnectionInfo } from '../hooks/useRemoteSessionStates'
import { retryHostCatalog, useUnreachableHostOf } from '../hooks/useHostCatalog'
import { cannotReachWords } from '../../../shared/hostCatalog'

/** How often the bar's own clock ticks while it shows (only then — the app does not re-render for it). */
const TICK_MS = 1_000

/** How long the «started anew on the host» notice stays (it can be closed sooner). */
const RESTARTED_NOTICE_MS = 120_000

/** Notices closed by the person, by session: the bar unmounts when its session is hidden, the close must outlast it. */
const closedNotices = new Map<string, number>()

interface RemoteConnectionBarProps {
    sessionId: string
    host: string
}

/** «12 s» / «3 min» — short, for a line that updates every second. */
function ago(ms: number): string {
    const seconds = Math.max(0, Math.round(ms / 1000))
    if (seconds < 90) return `${seconds}s`
    return `${Math.round(seconds / 60)} min`
}

/**
 * A remote session whose connection is not up (decision 0018 ④): since when, when the next try is,
 * and Retry now — over the terminal and the Chat alike. Like mosh's «Last contact N seconds ago» and
 * VS Code's reconnect countdown (2026-12-02 study). Shows only while waiting or failing; its seconds
 * tick in this component alone.
 */
export function RemoteConnectionBar({ sessionId, host }: RemoteConnectionBarProps) {
    const reach = useUnreachableHostOf(host, sessionId)
    if (reach) return <HostUnreachableBar hostName={reach.name} asOf={reach.asOf} />
    return <ConnectionBar sessionId={sessionId} host={host} />
}

/**
 * Decision 0030: the host answers neither on its daemon nor on its API. Its session stays, read only — the screen is
 * the last one this Mac saw — and nothing here takes it over; Retry asks the host now.
 */
function HostUnreachableBar({ hostName, asOf }: { hostName: string; asOf: number | null }) {
    const [asking, setAsking] = useState(false)
    const retry = async (): Promise<void> => {
        setAsking(true)
        try {
            await retryHostCatalog()
        } finally {
            setAsking(false)
        }
    }
    return (
        <div
            role="status"
            data-host-unreachable-bar
            className="absolute top-2 left-1/2 -translate-x-1/2 z-[47] no-drag max-w-[calc(100%-7rem)] flex items-center gap-2 rounded-md border border-gray-500/40 bg-gray-900/85 px-2.5 py-1 text-xs text-gray-200 shadow-lg backdrop-blur-sm"
            title={`The session runs on ${hostName}; this is the last screen this Mac saw. Typing waits until ${hostName} answers.`}
        >
            <span aria-hidden className="w-1.5 h-1.5 rounded-full shrink-0 bg-gray-400" />
            <span className="truncate">
                {cannotReachWords(hostName, asOf)}
                <span className="opacity-70"> · read only</span>
            </span>
            <button
                type="button"
                data-host-retry
                disabled={asking}
                onClick={() => void retry()}
                className="shrink-0 rounded border border-white/20 px-1.5 py-0.5 hover:bg-white/10 disabled:opacity-50"
            >
                {asking ? 'Trying…' : 'Retry'}
            </button>
        </div>
    )
}

function ConnectionBar({ sessionId, host }: RemoteConnectionBarProps) {
    const info = useRemoteConnectionInfo(sessionId)
    const [now, setNow] = useState(() => Date.now())
    const [asking, setAsking] = useState(false)
    const [closedRestart, setClosedRestart] = useState<number | null>(() => closedNotices.get(sessionId) ?? null)
    const down = info?.state === 'waiting' || info?.state === 'failing'
    const restarted = info?.state === 'connected' && info.restartedAt !== undefined && info.restartedAt !== closedRestart
        && now - info.restartedAt < RESTARTED_NOTICE_MS
    // the clock runs while the bar shows — the notice stops it when it expires (review: it ticked on, hidden, forever)
    const ticking = down || restarted
    useEffect(() => {
        if (!ticking) return
        setNow(Date.now())
        const timer = setInterval(() => setNow(Date.now()), TICK_MS)
        return () => clearInterval(timer)
    }, [ticking])
    useEffect(() => setAsking(false), [info])
    if (!info) return null
    if (restarted) {
        return (
            <div
                role="status"
                data-remote-connection-bar="restarted"
                className="absolute top-2 left-1/2 -translate-x-1/2 z-[47] no-drag max-w-[calc(100%-7rem)] flex items-center gap-2 rounded-md border border-sky-400/40 bg-sky-950/80 px-2.5 py-1 text-xs text-sky-200 shadow-lg backdrop-blur-sm"
            >
                <span className="truncate">
                    The session was not running on {remoteHostLabel(host)} any more (did it restart?) — a new one started there.
                </span>
                <button type="button" aria-label="Close" onClick={() => {
                    if (info.restartedAt !== undefined) closedNotices.set(sessionId, info.restartedAt)
                    setClosedRestart(info.restartedAt ?? null)
                }} className="shrink-0 rounded px-1 hover:bg-white/10">
                    ×
                </button>
            </div>
        )
    }
    if (!down) return null

    const label = remoteHostLabel(host)
    const failing = info.state === 'failing'
    const lead = failing ? `Cannot reach ${label}` : `Connection to ${label} lost ${ago(now - info.since)} ago`
    const retryIn = info.retryAt !== undefined ? info.retryAt - now : undefined
    const next = retryIn === undefined ? null : retryIn > 500 ? `next try in ${ago(retryIn)}` : 'trying…'
    const retry = async (): Promise<void> => {
        setAsking(true)
        if (!(await window.api.remoteRetryNow(sessionId))) setAsking(false)
    }

    return (
        <div
            role="status"
            data-remote-connection-bar={info.state}
            className={`absolute top-2 left-1/2 -translate-x-1/2 z-[47] no-drag max-w-[calc(100%-7rem)] flex items-center gap-2 rounded-md border px-2.5 py-1 text-xs shadow-lg backdrop-blur-sm ${
                failing ? 'border-red-400/40 bg-red-950/80 text-red-200' : 'border-amber-400/40 bg-amber-950/80 text-amber-200'
            }`}
            title={failing ? 'ssh does not get through to the host. Check the host, the network or the ssh key in the terminal.' : 'The session keeps running on the host; CLI Manager reconnects to it.'}
        >
            <span aria-hidden className={`w-1.5 h-1.5 rounded-full shrink-0 ${failing ? 'bg-red-400' : 'bg-amber-400 animate-pulse'}`} />
            <span className="truncate">
                {lead}
                {next && <span className="opacity-70"> · {next}</span>}
            </span>
            <button
                type="button"
                data-remote-retry-now
                disabled={asking}
                onClick={() => void retry()}
                className="shrink-0 rounded border border-white/20 px-1.5 py-0.5 hover:bg-white/10 disabled:opacity-50"
            >
                Retry now
            </button>
        </div>
    )
}
