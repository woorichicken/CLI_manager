import { Fragment, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Network, X } from 'lucide-react'
import { PHONE_API, type PhoneRelatedResponse, type PhoneRelatedRow, type PhoneSessionState } from '../../../shared/phone'
import { isTalkSession } from '../utils/relatedSessions'
import { getJson } from './api'
import './phone-related.css'
import { useSheetDrag } from './useSheetDrag'

/**
 * The sessions around this one, on the phone (agent visualisation ④, phone gap): the Mac's Map tab «Around <session> ›
 * List», read-only — the same groups in the same order (Below, Above, Beside, Also related), worked out in main
 * (GET /api/phone/related, phoneRelated.ts). A row's dot is the list's state, so it is as fresh as the list.
 * A tap goes to that session. Adding and removing pairs stays on the Mac; so does the map itself — one column of
 * rows reads on a phone, a drawn graph does not.
 * Read again each time it opens: relations change on the Mac. Drawn over the whole page (a portal), as End session is.
 */

type GroupKey = 'below' | 'above' | 'beside' | 'also'

/** RelationTree's sections, in its order and with its titles */
export const RELATED_GROUPS: ReadonlyArray<{ key: GroupKey; tree: 'down' | 'up' | 'side' | 'other'; title: string }> = [
    { key: 'below', tree: 'down', title: 'Below this session' },
    { key: 'above', tree: 'up', title: 'Above this session' },
    { key: 'beside', tree: 'side', title: 'Beside this session' },
    { key: 'also', tree: 'other', title: 'Also related' }
]

/** the Mac's Related row stops stepping in after three levels (RelatedSessionRow MAX_INDENT_LEVELS) */
const MAX_INDENT_LEVELS = 3
const INDENT_STEP_PX = 12

export function relatedCount(body: PhoneRelatedResponse): number {
    return body.below.length + body.above.length + body.beside.length + body.also.length
}

export function PhoneRelatedSheet({
    sessionId,
    name,
    stateOf,
    onClose,
    onOpen
}: {
    sessionId: string
    /** shown until the Mac's answer brings its own */
    name: string
    /** the phone list's state of a session; undefined when the list has not got it */
    stateOf: (id: string) => PhoneSessionState | undefined
    onClose: () => void
    onOpen: (id: string) => void
}) {
    const [body, setBody] = useState<PhoneRelatedResponse | null>(null)
    const [failed, setFailed] = useState(false)

    useEffect(() => {
        let alive = true
        setBody(null)
        setFailed(false)
        getJson<PhoneRelatedResponse>(`${PHONE_API.related}/${encodeURIComponent(sessionId)}`)
            .then((answer) => {
                if (alive) setBody(answer)
            })
            .catch(() => {
                if (alive) setFailed(true)
            })
        return () => {
            alive = false
        }
    }, [sessionId])

    // a keyboard (a tablet's): focus goes into the sheet and stays there, as PhoneEndSheet's does, and comes back to
    // where the sheet was opened from. Focus outside the sheet (the list beside it, a sheet over it) is left alone.
    // pulled down by its handle or head it closes as ✕ does (c6d99ee3)
    const { sheet, scrim, grab } = useSheetDrag(onClose)
    const close = useRef<HTMLButtonElement>(null)
    useEffect(() => {
        const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
        close.current?.focus()
        return () => {
            if (opener?.isConnected && opener !== document.body) opener.focus()
            else document.querySelector<HTMLElement>('[data-testid="phone-session-more"]')?.focus()
        }
    }, [])
    useEffect(() => {
        const key = (event: KeyboardEvent): void => {
            // keys are the sheet's only while focus is in it (or nowhere): the list beside it on a wide screen, and a
            // sheet opened over it from that list (End session), keep their own Escape and Tab (Codex review, r3-pr4)
            const at = document.activeElement
            if (at && at !== document.body && !sheet.current?.contains(at)) return
            if (event.key === 'Escape') {
                // the sheet's alone: the composer under it would take Escape for Stop (Codex review, r3-pr4)
                event.preventDefault()
                event.stopPropagation()
                onClose()
                return
            }
            if (event.key === 'Tab' && sheet.current) {
                // read each time: the rows come after the sheet opens
                const buttons = Array.from(sheet.current.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
                if (buttons.length === 0) return
                const index = buttons.indexOf(at as HTMLButtonElement)
                const next = event.shiftKey ? (index <= 0 ? buttons.length - 1 : index - 1) : index < 0 || index === buttons.length - 1 ? 0 : index + 1
                event.preventDefault()
                buttons[next].focus()
            }
        }
        // capture: before the composer's own keydown (it stops Escape from going further while an agent works)
        document.addEventListener('keydown', key, true)
        return () => document.removeEventListener('keydown', key, true)
    }, [onClose])

    const row = (entry: PhoneRelatedRow) => {
        const state = stateOf(entry.id)
        return (
            <button
                key={entry.id}
                type="button"
                className="phone-related-row"
                style={{ paddingLeft: 16 + Math.min(entry.indent, MAX_INDENT_LEVELS) * INDENT_STEP_PX }}
                data-testid="phone-related-row"
                data-related-row={entry.id}
                data-related-kind={entry.kind}
                onClick={() => onOpen(entry.id)}
            >
                <span className={`phone-dot phone-dot-${state ?? 'idle'}`} data-state={state ?? ''} aria-hidden="true" />
                <span className="phone-related-text">
                    <span className="phone-related-name-line">
                        <span className="phone-related-name">{entry.name}</span>
                        {isTalkSession(entry) && <span className="phone-related-tag is-talk">Talk</span>}
                        {entry.kind === 'connected' && <span className="phone-related-tag">connected</span>}
                        {entry.kind === 'manual' && (
                            <span className="phone-related-tag" data-testid="phone-related-by-hand">
                                by hand
                            </span>
                        )}
                    </span>
                    <span className="phone-related-workspace">{entry.workspaceName}</span>
                </span>
            </button>
        )
    }

    const total = body ? relatedCount(body) : 0
    return createPortal(
        <div className="phone-related-layer">
            <div ref={scrim} className="phone-related-scrim" aria-hidden="true" onClick={onClose} />
            <section ref={sheet} className="phone-related-sheet" role="dialog" aria-modal="true" aria-labelledby="phone-related-title" data-testid="phone-related-sheet" data-related-around={sessionId}>
                <div className="phone-sheet-grab" data-testid="phone-related-grab" {...grab}>
                <div className="phone-sheet-handle" aria-hidden="true" />
                <header className="phone-related-head">
                    <Network size={15} aria-hidden="true" />
                    <h2 id="phone-related-title" className="phone-related-title">
                        Related · <span data-testid="phone-related-owner">{body?.name ?? name}</span>
                    </h2>
                    <button ref={close} type="button" className="phone-icon-button" aria-label="Close related sessions" data-testid="phone-related-close" onClick={onClose}>
                        <X size={17} />
                    </button>
                </header>
                </div>
                <div className="phone-related-body" data-testid="phone-related-body">
                    {failed ? (
                        <p className="phone-related-note">Couldn't read the related sessions from the Mac.</p>
                    ) : body === null ? (
                        <p className="phone-related-note">Reading…</p>
                    ) : total === 0 ? (
                        <p className="phone-related-note" data-testid="phone-related-empty">
                            No related sessions yet. Sessions an agent here opens or works in show up on their own; pairs added by hand on the Mac show
                            here too.
                        </p>
                    ) : (
                        RELATED_GROUPS.map((group) => (
                            <Fragment key={group.key}>
                                {/* «this session» sits with the siblings, between above and beside — as on the Mac */}
                                {group.key === 'beside' && (
                                    <div className="phone-related-self" data-testid="phone-related-self">
                                        ▸ {body.name} (this session)
                                    </div>
                                )}
                                {body[group.key].length > 0 && (
                                    <div className="phone-related-group" data-testid="phone-related-group" data-related-tree={group.tree}>
                                        <div className="phone-related-group-title">{group.title}</div>
                                        {body[group.key].map(row)}
                                    </div>
                                )}
                            </Fragment>
                        ))
                    )}
                </div>
            </section>
        </div>,
        document.body
    )
}
