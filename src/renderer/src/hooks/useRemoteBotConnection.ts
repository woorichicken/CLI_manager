import type { RemoteBotHost } from '../../../shared/remoteBots'
import type { RemoteConnectionState } from '../../../shared/remoteSession'
import type { RemoteMarkConnection } from '../components/RemoteHostMark'
import { useRemoteSessionState } from './useRemoteSessionStates'

const SESSION_WORDS: Record<RemoteConnectionState, string> = {
    connected: 'connected',
    connecting: 'connecting…',
    waiting: 'connection dropped, reconnecting',
    failing: 'cannot connect'
}

/**
 * How that Mac is reached, for a bot living there: the last read of its bots failed → cannot be read (and why), else
 * its session's connection when that shows here, else connected — the read went through. With this Mac's Control API off
 * nothing was asked, which is amber: neither reached nor failing.
 */
export function remoteBotConnection(host: Pick<RemoteBotHost, 'problem' | 'apiOff'>, session: RemoteConnectionState | undefined): RemoteMarkConnection {
    if (host.apiOff) return { state: 'waiting', words: "not read — this Mac's Control API is off" }
    if (host.problem) return { state: 'failing', words: `cannot be read — ${host.problem}` }
    const state = session ?? 'connected'
    return { state, words: SESSION_WORDS[state] }
}

export function useRemoteBotConnection(host: Pick<RemoteBotHost, 'problem' | 'apiOff'>, sessionId: string | null | undefined): RemoteMarkConnection {
    return remoteBotConnection(host, useRemoteSessionState(sessionId ?? undefined))
}
