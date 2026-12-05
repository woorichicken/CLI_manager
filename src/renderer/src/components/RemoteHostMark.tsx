import { remoteHostLabel, type RemoteConnectionState } from '../../../shared/remoteSession'
import { useRemoteSessionState } from '../hooks/useRemoteSessionStates'

interface RemoteHostMarkProps {
    host: string
    /** The session it marks: its connection colours the mark (2nd stage ①). */
    sessionId?: string
    cwd?: string
    /** Smaller for a tab; the sidebar row's default otherwise. */
    compact?: boolean
    /**
     * Its widest, in px — where the row is narrow and the name must keep its room (a Map pill: fb-1205 2081d033).
     * The sidebar row's 96 otherwise.
     */
    maxWidth?: number
}

/** Colour and words per connection state. Never colour alone: the dot and the title say it too. */
const STATE_LOOK: Record<RemoteConnectionState, { box: string; dot: string | null; words: string }> = {
    connected: { box: 'border-teal-400/30 bg-teal-500/10 text-teal-300', dot: null, words: 'connected' },
    connecting: { box: 'border-teal-400/20 bg-teal-500/5 text-teal-300/70', dot: null, words: 'connecting…' },
    // 대기: the host keeps running, this Mac retries — amber, as a session waiting elsewhere in the app
    waiting: { box: 'border-amber-400/40 bg-amber-500/10 text-amber-300', dot: 'bg-amber-400 animate-pulse', words: 'waiting — connection dropped, reconnecting (the session keeps running there)' },
    failing: { box: 'border-red-400/40 bg-red-500/10 text-red-300', dot: 'bg-red-400', words: 'cannot connect — ssh does not get through' }
}

/**
 * The host a remote session runs on (decision 0018): the only thing that sets it apart in the
 * lists. Kept short — the alias without `user@` — and never truncated before the session name.
 * Its colour is the connection: teal connected, amber waiting to reconnect (대기), red never got through.
 */
export function RemoteHostMark({ host, sessionId, cwd, compact = false, maxWidth }: RemoteHostMarkProps) {
    const label = remoteHostLabel(host)
    const state = useRemoteSessionState(sessionId)
    const look = STATE_LOOK[state ?? 'connected']
    return (
        <span
            data-session-host={host}
            data-remote-state={state ?? 'unknown'}
            title={`Runs on ${host} over ssh${cwd ? ` · ${cwd}` : ''}${state ? ` · ${look.words}` : ''}`}
            style={maxWidth === undefined ? undefined : { maxWidth }}
            className={`shrink-0 max-w-[96px] truncate rounded border inline-flex items-center gap-1 ${look.box} ${compact ? 'px-1 text-[9px] leading-[14px]' : 'px-1 text-[10px] leading-4'}`}
        >
            {look.dot && <span aria-hidden className={`w-1.5 h-1.5 rounded-full shrink-0 ${look.dot}`} />}
            {label}
        </span>
    )
}
