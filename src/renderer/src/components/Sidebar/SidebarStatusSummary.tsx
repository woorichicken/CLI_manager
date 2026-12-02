import type React from 'react'
import type { SessionScreenState } from '../../../../shared/types'
import { useScreenStatusCounts, useScreenStatusOptions } from '../../hooks/useSessionScreenStatus'

/** The states the summary can filter by, left to right (agent-visualisation mock, round 5). */
export type StatusFilter = Extract<SessionScreenState, 'waiting' | 'error' | 'done'>

const PILLS: ReadonlyArray<{ state: StatusFilter; label: string; tone: string; pressed: string }> = [
    { state: 'waiting', label: 'waiting', tone: 'text-amber-300 border-amber-400/45 bg-amber-400/10', pressed: 'bg-amber-400/30 border-amber-300' },
    { state: 'error', label: 'error', tone: 'text-red-300 border-red-500/45 bg-red-500/10', pressed: 'bg-red-500/30 border-red-300' },
    { state: 'done', label: 'done', tone: 'text-emerald-300 border-emerald-400/40 bg-emerald-400/[0.08]', pressed: 'bg-emerald-400/30 border-emerald-300' }
]

interface SidebarStatusSummaryProps {
    /** The sessions the list shows (before this filter). */
    sessionIds: readonly string[]
    filter: StatusFilter | null
    onFilter: (filter: StatusFilter | null) => void
}

/**
 * Settings › Sidebar "Status summary" (agent visualisation ②): one line under the toolbar — how many sessions wait
 * for you, ended on an error, finished unseen, and work. A pill filters the list to that state; pressing it again
 * or Esc lets go. A count of 0 stays in its place, dim, so the line does not shift as sessions come and go.
 * When the counts grow too long for the line (three digits at 256px) the pills' words shorten to «…»; the numbers
 * and the working count stay whole.
 * Its own store subscription: a dot changing elsewhere re-renders this line only when its counts change.
 */
export function SidebarStatusSummary({ sessionIds, filter, onFilter }: SidebarStatusSummaryProps) {
    const counts = useScreenStatusCounts(sessionIds)
    const options = useScreenStatusOptions()
    // with "Mark finished sessions you have not seen" off there is no done to count
    const showDone = options.markUnseenDone
    if (!counts.enabled || !options.statusSummary) return null
    const onKeyDown = (e: React.KeyboardEvent): void => {
        if (e.key === 'Escape' && filter) {
            e.stopPropagation()
            onFilter(null)
        }
    }
    return (
        <div
            data-testid="sidebar-status-summary"
            data-filter={filter ?? undefined}
            onKeyDown={onKeyDown}
            className="flex items-center gap-1 mx-1 mb-1.5 px-1.5 py-1 rounded-md border border-white/10 bg-white/[0.03] text-[11px] leading-4 overflow-hidden"
        >
            {PILLS.filter((pill) => pill.state !== 'done' || showDone).map((pill) => {
                const count = counts[pill.state]
                const pressed = filter === pill.state
                return (
                    <button
                        key={pill.state}
                        type="button"
                        data-status-pill={pill.state}
                        data-count={count}
                        aria-pressed={pressed}
                        aria-label={`${count} ${pill.label}`}
                        disabled={count === 0 && !pressed}
                        onClick={() => onFilter(pressed ? null : pill.state)}
                        title={pressed ? `Showing only ${pill.label} — click or Esc to show all` : `Show only sessions ${pill.state === 'waiting' ? 'waiting for you' : pill.state === 'error' ? 'whose turn ended on an error' : 'finished and not viewed yet'}`}
                        className={`flex items-center min-w-0 whitespace-nowrap rounded-full border px-1 ${pill.tone} ${pressed ? `${pill.pressed} text-white` : ''} ${count === 0 && !pressed ? 'opacity-40' : 'hover:brightness-125'}`}
                    >
                        <b className="font-semibold shrink-0">{count}</b>
                        {/* with three-digit counts in a 256px sidebar the words give way (…), never the numbers */}
                        <span className="ml-[0.3em] min-w-0 truncate">{pill.label}</span>
                    </button>
                )
            })}
            <span data-status-working className="ml-auto shrink-0 whitespace-nowrap text-gray-500" title="Sessions with an agent at work">
                {counts.working} working
            </span>
        </div>
    )
}
