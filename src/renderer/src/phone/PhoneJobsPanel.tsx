import { X } from 'lucide-react'
import type { PhoneRole } from '../../../shared/phone'
import './phone-dock.css'

export function PhoneJobsPanel({ onClose }: { role: PhoneRole; onClose: () => void; onOpenSession: (sessionId: string) => void }) {
    return (
        <section className="phone-dock-panel phone-jobs-panel" data-testid="phone-jobs-panel" aria-label="Autocron">
            <header className="phone-dock-head">
                <span className="phone-dock-title">Autocron</span>
                <button type="button" className="phone-icon-button" aria-label="Close Autocron" data-testid="phone-jobs-close" onClick={onClose}>
                    <X size={18} />
                </button>
            </header>
        </section>
    )
}
