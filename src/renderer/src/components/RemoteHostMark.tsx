import { useSyncExternalStore } from 'react'
import { Server } from 'lucide-react'
import { onRemoteHostNames, remoteHostInFull, remoteHostLabel, remoteHostNamesRead, type RemoteConnectionState } from '../../../shared/remoteSession'
import { useRemoteSessionState } from '../hooks/useRemoteSessionStates'
import { useUnreachableHostOf } from '../hooks/useHostCatalog'
import { asOfWords, cannotReachWords } from '../../../shared/hostCatalog'

interface RemoteHostMarkProps {
    host: string
    /** The session it marks: its connection colours the mark (2nd stage ①). */
    sessionId?: string
    cwd?: string
    /** Smaller for a tab; the sidebar row's default otherwise. */
    compact?: boolean
    /**
     * One icon, no host text — for a session tab (fb-1205b ff448922) or Map pill (fb-1206 01accd6f) where the host name
     * squeezes the session name. Connection colour stays; the host name lives in title and aria-label.
     */
    iconOnly?: boolean
    /** The name its list came with (a bot's mark). */
    label?: string
    /** Gives its room to the name beside it before that name is cut (a bot's row, which has two counts too). */
    yields?: boolean
    /** The connection when it is known from more than a session's terminal (remoteBotConnection). */
    connection?: RemoteMarkConnection
}

export interface RemoteMarkConnection {
    state: RemoteConnectionState
    words: string
}

/** Colour and words per connection state. Never colour alone: the dot and the title say it too. */
const STATE_LOOK: Record<RemoteConnectionState, { box: string; icon: string; dot: string | null; words: string }> = {
    connected: { box: 'border-teal-400/30 bg-teal-500/10 text-teal-300', icon: 'text-teal-300', dot: null, words: 'connected' },
    connecting: { box: 'border-teal-400/20 bg-teal-500/5 text-teal-300/70', icon: 'text-teal-300/70', dot: null, words: 'connecting…' },
    // 대기: the host keeps running, this Mac retries — amber, as a session waiting elsewhere in the app
    waiting: { box: 'border-amber-400/40 bg-amber-500/10 text-amber-300', icon: 'text-amber-300', dot: 'bg-amber-400 animate-pulse', words: 'waiting — connection dropped, reconnecting (the session keeps running there)' },
    failing: { box: 'border-red-400/40 bg-red-500/10 text-red-300', icon: 'text-red-300', dot: 'bg-red-400', words: 'cannot connect — ssh does not get through' }
}

/**
 * Shrinks before the flexible text beside it, down to about its first letter; its title says the whole name. The factor
 * is this large so the text's share rounds to nothing: a 30th of a pixel less already draws it with «…» (Chromium).
 */
const YIELDING = 'min-w-[18px] shrink-[100000]'

/**
 * The host a remote session runs on (decision 0018): the only thing that sets it apart in the
 * lists. Kept short — its name in Settings › Remote hosts, or else the alias without `user@` — and never truncated before
 * the session name; the tooltip has the alias too.
 * Its colour is the connection: teal connected, amber waiting to reconnect (대기), red never got through.
 */
export function RemoteHostMark({ host, sessionId, cwd, compact = false, iconOnly = false, label: name, yields = false, connection }: RemoteHostMarkProps) {
    useSyncExternalStore(onRemoteHostNames, remoteHostNamesRead)
    const label = name ?? remoteHostLabel(host)
    const sessionState = useRemoteSessionState(sessionId)
    const reach = useUnreachableHostOf(host, sessionId)
    if (reach) return <UnreachableHostMark hostName={reach.name} asOf={reach.asOf} target={host} compact={compact} iconOnly={iconOnly} yields={yields} />
    const state = connection?.state ?? sessionState
    const look = connection ? { ...STATE_LOOK[connection.state], words: connection.words } : STATE_LOOK[state ?? 'connected']
    const title = `Runs on ${remoteHostInFull(host)} over ssh${cwd ? ` · ${cwd}` : ''}${state ? ` · ${look.words}` : ''}`
    if (iconOnly) {
        return (
            <span
                data-session-host={host}
                data-remote-state={state ?? 'unknown'}
                data-icon-only="true"
                role="img"
                aria-label={`Remote host ${label}${state ? ` (${look.words})` : ''}`}
                title={title}
                className={`relative shrink-0 inline-flex items-center justify-center w-4 h-4 ${look.icon}`}
            >
                <Server size={12} aria-hidden />
                {look.dot && <span aria-hidden className={`absolute -top-0.5 -right-0.5 w-1.5 h-1.5 rounded-full ${look.dot}`} />}
            </span>
        )
    }
    return (
        <span
            data-session-host={host}
            data-remote-state={state ?? 'unknown'}
            title={title}
            className={`${yields ? YIELDING : 'shrink-0'} max-w-[96px] truncate rounded border inline-flex items-center gap-1 ${look.box} ${compact ? 'px-1 text-[9px] leading-[14px]' : 'px-1 text-[10px] leading-4'}`}
        >
            {look.dot && <span aria-hidden className={`w-1.5 h-1.5 rounded-full shrink-0 ${look.dot}`} />}
            <span className="truncate">{label}</span>
        </span>
    )
}

/** A host that answers neither on its daemon nor on its API (decision 0030): grey, «as of» its last answer. */
function UnreachableHostMark({ hostName, asOf, target, compact, iconOnly, yields }: { hostName: string; asOf: number | null; target: string; compact: boolean; iconOnly: boolean; yields: boolean }) {
    const words = cannotReachWords(hostName, asOf)
    if (iconOnly) {
        return (
            <span
                data-session-host={target}
                data-remote-state="unreachable"
                data-host-unreachable="true"
                data-icon-only="true"
                role="img"
                aria-label={words}
                title={cannotReachWords(remoteHostInFull(target), asOf)}
                className="relative shrink-0 inline-flex items-center justify-center w-4 h-4 text-gray-500"
            >
                <Server size={12} aria-hidden />
                <span aria-hidden className="absolute -top-0.5 -right-0.5 w-1.5 h-1.5 rounded-full bg-gray-400" />
            </span>
        )
    }
    return (
        <span
            data-session-host={target}
            data-remote-state="unreachable"
            data-host-unreachable="true"
            title={`${cannotReachWords(remoteHostInFull(target), asOf)} — its sessions are shown as they were then, read only`}
            aria-label={words}
            className={`${yields ? YIELDING : 'shrink-0'} max-w-[96px] truncate rounded border border-dashed border-gray-500/50 bg-gray-500/10 text-gray-400 inline-flex items-center gap-1 ${compact ? 'px-1 text-[9px] leading-[14px]' : 'px-1 text-[10px] leading-4'}`}
        >
            <span aria-hidden className="w-1.5 h-1.5 rounded-full shrink-0 border border-gray-400" />
            <span className="truncate">{hostName}</span>
            <span className="sr-only">{asOf !== null ? ` · as of ${asOfWords(asOf)}` : ' · offline'}</span>
        </span>
    )
}
