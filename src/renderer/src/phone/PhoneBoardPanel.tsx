import { useMemo } from 'react'
import { LayoutGrid, X } from 'lucide-react'
import type { PhoneSession, PhoneSessionsResponse } from '../../../shared/phone'
import { phoneBoardGroups } from './phoneBoard'
import { PhoneBotFace } from './PhoneBotFace'
import { PhoneHostTag } from './SessionRow'
import './phone-dock.css'
import './phone-board.css'

/** What a row says after its workspace, for states its dot alone does not explain (the list's row says the same). */
const STATE_TEXT: Partial<Record<PhoneSession['state'], string>> = {
    error: 'Turn failed',
    stopped: 'Not running',
    exited: 'Exited'
}

function BoardRow({ session, onOpen }: { session: PhoneSession; onOpen: (session: PhoneSession) => void }) {
    const stateText = STATE_TEXT[session.state]
    return (
        <button type="button" className="phone-board-row" data-testid="phone-board-row" data-session-id={session.id} data-state={session.state} onClick={() => onOpen(session)}>
            <span className={`phone-dot phone-dot-${session.state}`} aria-hidden="true" {...(session.state === 'done' ? { title: 'Finished — not viewed yet' } : {})} />
            <PhoneBotFace bot={session.bot} />
            <span className="phone-row-text">
                <span className="phone-row-name">{session.name}</span>
                <span className="phone-row-meta">
                    {/* a remote session's host, as the list's row and the Mac's Board card say it (fb-1205 2081d033) */}
                    {session.host && <PhoneHostTag host={session.host} state={session.hostState} />}
                    <span className="phone-row-workspace">{session.workspaceName}</span>
                    {stateText && <span className="phone-row-sub"> · {stateText}</span>}
                </span>
                {session.state === 'waiting' && (
                    <span className="phone-row-question" data-testid="phone-board-question">
                        {session.question ?? 'Waiting for you'}
                    </span>
                )}
                {session.state === 'error' && session.error && (
                    <span className="phone-row-question phone-row-error">{session.error.replace(/^API Error:\s*/, '')}</span>
                )}
            </span>
        </button>
    )
}

/**
 * The Mac Board's Status group on the phone (agent visualisation r3), over the chat like the Dock and Usage:
 * ✕ or Back closes it and the screen under it is as it was. It draws the list the page already polls — no
 * request of its own, and nothing at all while closed. A tap opens that session; Back comes back here.
 * Empty groups keep their heading, dim with (0), as the Mac's columns do; a long group scrolls instead of
 * folding into 「+N more」.
 */
export function PhoneBoardPanel({ data, onClose, onOpen }: { data: PhoneSessionsResponse | null; onClose: () => void; onOpen: (session: PhoneSession) => void }) {
    const groups = useMemo(() => (data ? phoneBoardGroups(data) : null), [data])
    const total = groups?.reduce((sum, group) => sum + group.sessions.length, 0) ?? 0

    return (
        <section className="phone-dock-panel phone-board-panel" data-testid="phone-board-panel" aria-label="Board">
            <header className="phone-dock-head">
                <LayoutGrid size={16} aria-hidden="true" />
                <span className="phone-dock-title">Board</span>
                <span className="phone-dock-order">{groups ? `${total} session${total === 1 ? '' : 's'}` : ''}</span>
                <button type="button" className="phone-icon-button" aria-label="Close board" data-testid="phone-board-close" onClick={onClose}>
                    <X size={18} />
                </button>
            </header>
            <div className="phone-dock-list" data-testid="phone-board-list">
                {groups === null && <p className="phone-board-note">Reading…</p>}
                {groups !== null && total === 0 && (
                    <p className="phone-board-note" data-testid="phone-board-empty">
                        No sessions on the Mac.
                    </p>
                )}
                {groups !== null &&
                    total > 0 &&
                    groups.map((group) => (
                        <div key={group.key} className="phone-board-group" data-testid="phone-board-group" data-board-group={group.key} data-empty={group.sessions.length === 0 ? 'true' : undefined}>
                            <div className="phone-board-group-title">
                                {group.title} <span data-testid="phone-board-count">({group.sessions.length})</span>
                            </div>
                            {group.sessions.map((session) => (
                                <BoardRow key={session.id} session={session} onOpen={onOpen} />
                            ))}
                        </div>
                    ))}
            </div>
        </section>
    )
}
