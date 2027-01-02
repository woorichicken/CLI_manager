import { useEffect, useState } from 'react'
import { Undo2 } from 'lucide-react'
import { UNDO_END_MS, type EndedSessionRow } from '../../../shared/endedSessions'

function useEndedSessions(): EndedSessionRow[] {
    const [rows, setRows] = useState<EndedSessionRow[]>([])
    useEffect(() => {
        let heard = false
        const stop = window.api.onEndedSessionsChanged((next) => {
            heard = true
            setRows(next)
        })
        void window.api.getEndedSessions().then((first) => {
            if (!heard) setRows(first)
        }).catch(() => {})
        return stop
    }, [])
    return rows
}

/** The time left, as a ring that empties. */
function TimeLeft({ endsAt }: { endsAt: number }) {
    const [startedAt] = useState(() => Date.now())
    const left = Math.max(0, endsAt - startedAt)
    return (
        <svg viewBox="0 0 20 20" className="w-4 h-4 shrink-0 -rotate-90 text-blue-300" aria-hidden="true">
            <circle cx="10" cy="10" r="8" fill="none" stroke="currentColor" strokeOpacity="0.2" strokeWidth="2.5" />
            <circle
                cx="10" cy="10" r="8" fill="none" stroke="currentColor" strokeWidth="2.5" pathLength={100} strokeDasharray="100"
                style={{ animation: `ended-session-ring ${UNDO_END_MS}ms linear ${left - UNDO_END_MS}ms forwards` }}
            />
        </svg>
    )
}

/** Settings › Sidebar «Undo After Ending a Session» (decision 0036): a row per ended session for as long as it can come back. */
export function EndedSessionsBand() {
    const rows = useEndedSessions()
    if (rows.length === 0) return null
    return (
        <div
            role="status"
            data-testid="ended-sessions"
            className="w-max max-w-[min(440px,100%)] max-h-[40vh] overflow-y-auto rounded-lg border border-white/15 bg-[#1e1e20] shadow-2xl divide-y divide-white/10 no-drag"
        >
            {rows.map((row) => (
                <div key={row.sessionId} data-ended-session={row.sessionId} className="flex items-center gap-2.5 pl-3 pr-1.5 py-1.5 text-xs text-gray-300">
                    {row.undoFailed ? (
                        <span className="min-w-0 break-words" data-undo-failed>
                            <span className="text-white">{row.name}</span> could not be put back in the list. It has not been ended. Press Undo to try again.
                        </span>
                    ) : row.endFailed ? (
                        <span className="min-w-0 break-words" data-end-failed>
                            <span className="text-white">{row.name}</span> has not been {row.runsOn ? 'closed here' : 'ended'} yet: the settings could not be read or saved. Trying again. Press Undo to keep it.
                        </span>
                    ) : (
                        <>
                            <TimeLeft endsAt={row.endsAt} />
                            <span className="min-w-0" title={row.name}>
                                <span className="block truncate">{row.runsOn ? 'Closed here' : 'Ended'} <span className="text-white">{row.name}</span></span>
                                {row.runsOn && (
                                    <span className="block text-ds-meta text-gray-400">
                                        It keeps running on its Mac. After Undo expires, choose Show next to “removed here” in the sidebar.
                                    </span>
                                )}
                            </span>
                        </>
                    )}
                    <button
                        type="button"
                        data-testid="undo-session-end"
                        aria-label={`Undo ending ${row.name}`}
                        onClick={() => void window.api.undoSessionEnd(row.sessionId)}
                        className="ml-auto shrink-0 flex items-center gap-1 px-2 py-1 rounded text-blue-300 hover:text-blue-200 hover:bg-white/10 transition-colors"
                    >
                        <Undo2 size={12} />
                        Undo
                    </button>
                </div>
            ))}
        </div>
    )
}
