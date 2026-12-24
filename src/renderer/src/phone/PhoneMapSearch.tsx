import { Search } from 'lucide-react'
import type { PhoneSession } from '../../../shared/phone'
import { PhoneBotFace } from './PhoneBotFace'

export function PhoneMapSearchBox({ query, onQuery, onEnter, onCancel }: { query: string; onQuery: (query: string) => void; onEnter: () => void; onCancel: () => void }) {
    return (
        <form
            className="phone-map-search"
            role="search"
            onSubmit={(event) => {
                event.preventDefault()
                onEnter()
            }}
        >
            <span className="phone-map-search-box">
                <Search size={14} aria-hidden="true" />
                <input
                    type="text"
                    inputMode="search"
                    autoFocus
                    value={query}
                    placeholder="Find a session on the map"
                    aria-label="Find a session on the map"
                    data-testid="phone-map-search"
                    enterKeyHint="go"
                    autoCapitalize="off"
                    autoCorrect="off"
                    onChange={(event) => onQuery(event.target.value)}
                />
            </span>
            <button type="button" className="phone-map-search-cancel" data-testid="phone-map-search-cancel" onClick={onCancel}>
                Cancel
            </button>
        </form>
    )
}

export function PhoneMapSearchResults({ query, found, onPick }: { query: string; found: PhoneSession[]; onPick: (session: PhoneSession) => void }) {
    return (
        <div className="phone-map-results" data-testid="phone-map-results">
            {found.length === 0 && <p className="phone-empty">No session matches “{query.trim()}”.</p>}
            {found.map((session) => (
                <button key={session.id} type="button" className="phone-map-result" data-testid="phone-map-result" data-session-id={session.id} onClick={() => onPick(session)}>
                    <span className={`phone-dot phone-dot-${session.state}`} aria-hidden="true" />
                    <PhoneBotFace bot={session.bot} />
                    <span className="phone-map-outline-text">
                        <span className="phone-map-outline-name">{session.name}</span>
                        <span className="phone-map-outline-under">{session.workspaceName}</span>
                    </span>
                </button>
            ))}
        </div>
    )
}
