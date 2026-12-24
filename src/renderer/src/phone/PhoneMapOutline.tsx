import { useEffect, useRef } from 'react'
import { X } from 'lucide-react'
import type { PhoneSession } from '../../../shared/phone'
import type { LeadGroup } from './mapLeads'

/** the zoom buttons' corner, kept clear under the open outline */
const ZOOM_CORNER_PX = 80
const EDGE_PX = 8
const RAIL_SHARE = 0.45
/** a mark, the space after it and the rail's own padding (phone-map.css) */
const MARK_PX = 3
const MARK_GAP_PX = 6
const RAIL_PADDING_PX = 16

const underWords = (group: LeadGroup): string => [`${group.under} under it`, ...(group.waiting > 0 ? [`${group.waiting} waiting`] : [])].join(' · ')

/**
 * The leads of Map › All, floating at the right edge: a rail with a mark per lead that opens into their names. It sits
 * inside the map's scroller (sticky), so a finger that starts on the rail still scrolls and pinches the map.
 */
export function PhoneMapOutline({
    groups,
    sessions,
    current,
    open,
    width,
    height,
    onOpen,
    onClose,
    onPick
}: {
    groups: LeadGroup[]
    sessions: ReadonlyMap<string, PhoneSession>
    current: string | null
    open: boolean
    width: number
    height: number
    onOpen: () => void
    onClose: () => void
    onPick: (id: string) => void
}) {
    const list = useRef<HTMLDivElement>(null)
    useEffect(() => {
        const rows = list.current
        const row = open ? rows?.querySelector<HTMLElement>('[aria-current="true"]') : null
        // not scrollIntoView: the list stands inside the map's scroller, which it would scroll too
        if (rows && row) rows.scrollTop = row.offsetTop - rows.offsetTop - (rows.clientHeight - row.offsetHeight) / 2
    }, [open])
    const railHeight = Math.round(height * RAIL_SHARE)
    return (
        <div className="phone-map-float" data-testid="phone-map-outline">
            {!open && (
                <button
                    type="button"
                    className="phone-map-rail"
                    style={{ left: width, top: height / 2 }}
                    aria-label={`Leads (${groups.length})`}
                    aria-expanded={false}
                    data-testid="phone-map-outline-rail"
                    onClick={onOpen}
                >
                    <span className="phone-map-rail-marks" style={{ maxHeight: railHeight, gap: Math.max(1, Math.min(MARK_GAP_PX, (railHeight - RAIL_PADDING_PX) / groups.length - MARK_PX)) }}>
                        {groups.map((group) => (
                            <span key={group.id} className="phone-map-rail-mark" data-current={group.id === current || undefined} data-waiting={group.waiting > 0 || undefined} />
                        ))}
                    </span>
                </button>
            )}
            {open && (
                <div className="phone-map-outline" role="dialog" aria-label="Leads" style={{ left: width - EDGE_PX, top: EDGE_PX, maxHeight: Math.max(120, height - EDGE_PX - ZOOM_CORNER_PX) }}>
                    <div className="phone-map-outline-head">
                        <span>Leads · {groups.length}</span>
                        <button type="button" className="phone-map-outline-close" aria-label="Close the list of leads" data-testid="phone-map-outline-close" onClick={onClose}>
                            <X size={16} />
                        </button>
                    </div>
                    <div className="phone-map-outline-list" ref={list}>
                        {groups.map((group) => {
                            const session = sessions.get(group.id)
                            if (!session) return null
                            return (
                                <button
                                    key={group.id}
                                    type="button"
                                    className="phone-map-outline-row"
                                    data-testid="phone-map-outline-row"
                                    data-session-id={group.id}
                                    aria-current={group.id === current}
                                    style={{ paddingLeft: 12 + Math.min(group.level, 3) * 12 }}
                                    onClick={() => onPick(group.id)}
                                >
                                    <span className={`phone-dot phone-dot-${session.state}`} aria-hidden="true" />
                                    <span className="phone-map-outline-text">
                                        <span className="phone-map-outline-name">{session.name}</span>
                                        <span className="phone-map-outline-under" data-waiting={group.waiting > 0 || undefined}>
                                            {underWords(group)}
                                        </span>
                                    </span>
                                </button>
                            )
                        })}
                    </div>
                </div>
            )}
        </div>
    )
}
