import { X } from 'lucide-react'
import type { PhoneRole } from '../../../shared/phone'
import './phone-dock.css'

export function PhoneInboxPanel({ onClose }: { role: PhoneRole; onClose: () => void; onOpenSession: (sessionId: string) => void }) {
    return (
        <section className="phone-dock-panel phone-inbox-panel" data-testid="phone-inbox-panel" aria-label="Inbox">
            <header className="phone-dock-head">
                <span className="phone-dock-title">Inbox</span>
                <button type="button" className="phone-icon-button" aria-label="Close Inbox" data-testid="phone-inbox-close" onClick={onClose}>
                    <X size={18} />
                </button>
            </header>
        </section>
    )
}
