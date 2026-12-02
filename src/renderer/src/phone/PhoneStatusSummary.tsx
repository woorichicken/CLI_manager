import type { ListFilter, StateCounts } from './sessionListLines'
import './phone-status-summary.css'

/** The Mac sidebar's three pills (SidebarStatusSummary), same words, same order. */
const PILLS: ReadonlyArray<{ state: ListFilter; label: string; hint: string }> = [
    { state: 'waiting', label: 'waiting', hint: 'waiting for you' },
    { state: 'error', label: 'error', hint: 'whose turn ended on an error' },
    { state: 'done', label: 'done', hint: 'finished and not viewed yet' }
]

/**
 * The status summary over the phone's session list (agent visualisation ②, the Mac's SidebarStatusSummary): how
 * many sessions wait for you, ended on an error, finished unseen on the Mac, and work. A pill filters the list to
 * that state; a second tap lets go. A count of 0 stays in its place, dim, so the line does not shift.
 *
 * Unlike the Mac there is no «Mark finished sessions you have not seen» switch here: main always sends `done`
 * (the phone's own poller keeps the marks), so the done pill is always shown.
 * With three-digit counts at 390px the pills' words give way (…), never the numbers.
 */
export function PhoneStatusSummary({ counts, filter, onFilter }: { counts: StateCounts; filter: ListFilter | null; onFilter: (filter: ListFilter | null) => void }) {
    return (
        <div className="phone-status-summary" data-testid="phone-status-summary" data-filter={filter ?? undefined} role="group" aria-label="Session status">
            {PILLS.map((pill) => {
                const count = counts[pill.state]
                const pressed = filter === pill.state
                return (
                    <button
                        key={pill.state}
                        type="button"
                        className={`phone-status-pill phone-status-pill-${pill.state}`}
                        data-status-pill={pill.state}
                        data-count={count}
                        aria-pressed={pressed}
                        aria-label={pressed ? `${count} ${pill.label} — showing only these, tap to show all` : `${count} ${pill.label} — show only sessions ${pill.hint}`}
                        // a pressed pill whose sessions have all gone stays tappable: it is how the filter lets go
                        disabled={count === 0 && !pressed}
                        onClick={() => onFilter(pressed ? null : pill.state)}
                    >
                        <b>{count}</b>
                        <span className="phone-status-pill-word">{pill.label}</span>
                    </button>
                )
            })}
            <span className="phone-status-working" data-status-working>
                {counts.working} working
            </span>
        </div>
    )
}
