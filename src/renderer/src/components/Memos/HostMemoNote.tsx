import type React from 'react'
import { useEffect, useState } from 'react'
import type { TerminalSession } from '../../../../shared/types'
import type { HostMemo } from '../../../../shared/hostMemo'
import { asOfWords } from '../../../../shared/hostCatalog'
import { remoteHostLabel } from '../../../../shared/remoteSession'
import { useUnreachableHostOf } from '../../hooks/useHostCatalog'

/** A save takes a moment to reach the other Mac; only one that does not is worth a word. */
const LATE_MS = 2500

/** Why the memo of a session on another Mac may not be that Mac's own right now. Nothing while the two agree. */
export function HostMemoNote({ sessionId, remote, hostMemo, className = '' }: {
    sessionId: string
    remote?: TerminalSession['remote']
    hostMemo?: HostMemo
    className?: string
}): React.ReactElement | null {
    const reach = useUnreachableHostOf(remote?.host, sessionId)
    const unsent = hostMemo !== undefined && 'unsent' in hostMemo
    const tooLong = hostMemo !== undefined && 'tooLong' in hostMemo
    const [late, setLate] = useState(false)
    useEffect(() => {
        if (!unsent) return setLate(false)
        const timer = setTimeout(() => setLate(true), LATE_MS)
        return () => clearTimeout(timer)
    }, [unsent])
    if (remote?.via !== 'daemon') return null
    const host = reach?.name ?? remoteHostLabel(remote.host)
    const [state, words] = tooLong ? ['too-long', `Too long for ${host}. It stays on this Mac.`]
        : unsent
        ? late || reach ? ['unsent', `Not on ${host} yet. It goes there when ${host} answers.`] : [null, '']
        : hostMemo !== undefined && 'old' in hostMemo ? ['old', `Only on this Mac: CLI Manager on ${host} is too old to share memos.`]
        : reach ? ['away', `Can't reach ${host}. The memo${reach.asOf === null ? ' as last seen' : ` as of ${asOfWords(reach.asOf)}`}.`]
        : [null, '']
    if (!state) return null
    return <p data-memo-host-note={state} className={`text-[11px] leading-4 text-[var(--memo-ink-2)] ${className}`}>{words}</p>
}
