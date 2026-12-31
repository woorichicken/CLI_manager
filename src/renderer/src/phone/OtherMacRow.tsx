import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Server } from 'lucide-react'
import type { PhoneOtherMac, PhoneOtherSession } from '../../../shared/phone'
import { SESSION_ROLE_ICONS } from '../components/Sidebar/SessionRoleIcon'
import { fallbackTargetUrl, probeMacImage } from './macFallback'

const STATE_WORDS: Record<PhoneOtherSession['state'], string> = {
    waiting: 'Waiting for you',
    working: 'Working…',
    exited: 'Exited',
    starting: 'Starting',
    idle: 'Idle'
}

/**
 * A session of another Mac in the list: dimmed, read only here (decision 0030). A tap opens it on that Mac's own phone
 * page when that page answers this phone; otherwise the row says why not.
 */
export function OtherMacRow({ session, mac, underOwnHeading, badge }: { session: PhoneOtherSession; mac: PhoneOtherMac; underOwnHeading: boolean; badge?: ReactNode }) {
    const [said, setSaid] = useState<string | null>(null)
    const [asking, setAsking] = useState(false)
    const shown = useRef(true)
    useEffect(() => {
        shown.current = true
        return () => void (shown.current = false)
    }, [])
    const Icon = session.workRole ? SESSION_ROLE_ICONS[session.workRole] : Server
    const open = async (): Promise<void> => {
        if (said) return setSaid(null)
        if (!mac.url) return setSaid(mac.note)
        setAsking(true)
        const answers = await probeMacImage(mac.url)
        if (!shown.current) return
        setAsking(false)
        if (answers) window.location.assign(fallbackTargetUrl(mac.url, `?session=${encodeURIComponent(session.id)}&view=chat`))
        else setSaid(`${mac.name} does not answer this phone.`)
    }
    const words = [asking ? `Opening on ${mac.name}…` : STATE_WORDS[session.state], session.line].filter(Boolean).join(' · ')
    return (
        <button
            type="button"
            className="phone-row phone-other-row"
            data-acts="open"
            data-testid="phone-other-row"
            data-session-id={session.id}
            data-state={session.state}
            data-unreachable={mac.unreachable ? 'true' : undefined}
            aria-expanded={said !== null}
            disabled={asking}
            onClick={() => void open()}
        >
            <span className={`phone-dot phone-dot-${session.state}`} aria-hidden="true" />
            <Icon size={14} className={session.workRole ? `phone-row-icon phone-row-role-${session.workRole}` : 'phone-row-icon'} />
            <span className="phone-row-text">
                <span className="phone-row-name-line">
                    <span className="phone-row-name">{session.name}</span>
                    {badge}
                </span>
                <span className="phone-row-meta">
                    {!underOwnHeading && <span className="phone-host-tag phone-other-tag">{mac.name}</span>}
                    <span className="phone-row-workspace">{words}</span>
                </span>
                {said && <span className="phone-other-said" data-testid="phone-other-said" role="status">{said}</span>}
            </span>
        </button>
    )
}
