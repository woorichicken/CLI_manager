import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Star, X } from 'lucide-react'
import { PHONE_API } from '../../../shared/phone'
import type { PhoneStar, PhoneStarsResponse, PhoneStarText } from '../../../shared/phoneStars'
import { formatInboxAge } from '../components/Inbox/inboxFormat'
import { getJson, PhoneApiError } from './api'
import { copyWords } from './DocSendSheet'
import { usePolled } from './usePolled'
import { useSheetDrag } from './useSheetDrag'
import './phone-dock.css'
import './phone-stars.css'

const POLL_MS = 5_000
const COPIED_MS = 1_500
export const STARS_ENTRY = 'phone-stars'
const STAR_ENTRY_PREFIX = `${STARS_ENTRY}:`

/** The star a history entry is on; null on the list's own entry. */
export const starOfEntry = (state: unknown): string | null => (typeof state === 'string' && state.startsWith(STAR_ENTRY_PREFIX) ? state.slice(STAR_ENTRY_PREFIX.length) : null)
export const isStarsEntry = (state: unknown): boolean => state === STARS_ENTRY || starOfEntry(state) !== null

const ago = (at: number): string => {
    const age = formatInboxAge(at)
    return age === 'just now' ? age : `${age} ago`
}

function StarRow({ star, onOpen }: { star: PhoneStar; onOpen: (id: string) => void }) {
    return (
        <button type="button" className="phone-star-row" data-testid="phone-star-row" data-star-id={star.id} data-closed={star.sessionId ? undefined : 'true'} onClick={() => onOpen(star.id)}>
            <span className="phone-star-words" data-testid="phone-star-words">{star.preview}</span>
            {star.note && <span className="phone-star-note" data-testid="phone-star-note">{star.note}</span>}
            <span className="phone-star-meta">
                <span className="phone-star-where">{star.by} · {star.sessionName}</span>
                {!star.sessionId && <span className="phone-star-closed">Closed</span>}
                <span className="phone-star-age">{formatInboxAge(star.saidAt)}</span>
            </span>
        </button>
    )
}

/** The Mac says this device may not have it: what was read before is not kept on screen. Null: the Mac did not answer. */
function refusalOf(error: unknown): string | null {
    return error instanceof PhoneApiError && [401, 403, 404].includes(error.status) ? error.message : null
}

/** Reads, with a refusal as an answer of its own: it takes the place of what was given before, as a lost connection does not. */
function readOrRefused<T extends object>(path: string): (signal: AbortSignal) => Promise<T | { refused: string }> {
    return async (signal) => {
        try {
            return await getJson<T>(path, { signal })
        } catch (error) {
            const refused = refusalOf(error)
            if (refused === null) throw error
            return { refused }
        }
    }
}

/** The words the Mac kept with a star, asked for as long as they are on screen. The list has their beginning only. */
function StarSheet({ id, star, onClose, onOpenSession }: { id: string; star: PhoneStar | null; onClose: () => void; onOpenSession: (sessionId: string) => void }) {
    const { sheet, scrim, grab } = useSheetDrag(onClose)
    const closeButton = useRef<HTMLButtonElement>(null)
    // it can leave the list before its words are asked for again
    const [shown, setShown] = useState(star)
    if (star && star !== shown) setShown(star)
    const { value, failed } = usePolled(useMemo(() => readOrRefused<PhoneStarText>(`${PHONE_API.stars}/${encodeURIComponent(id)}`), [id]), POLL_MS)
    const refused = value && 'refused' in value ? value.refused : null
    const text = value && 'text' in value ? value.text : null
    const problem = refused ?? (text !== null || failed === null ? null : failed instanceof PhoneApiError ? failed.message : 'Couldn’t read it — the Mac did not answer.')
    const about = refused === null ? shown : null
    const [copied, setCopied] = useState<'copied' | 'refused' | null>(null)

    useEffect(() => {
        closeButton.current?.focus()
        const key = (event: KeyboardEvent): void => { if (event.key === 'Escape') onClose() }
        document.addEventListener('keydown', key)
        return () => document.removeEventListener('keydown', key)
    }, [onClose])

    const copy = async (): Promise<void> => {
        if (text === null) return
        setCopied((await copyWords(text)) ? 'copied' : 'refused')
        window.setTimeout(() => setCopied(null), COPIED_MS)
    }

    return createPortal(
        <div className="phone-end-layer">
            <div ref={scrim} className="phone-end-scrim" aria-hidden="true" onClick={onClose} />
            <section ref={sheet} className="phone-end-sheet phone-star-sheet" role="dialog" aria-modal="true" aria-labelledby="phone-star-title" data-testid="phone-star-sheet">
                <div className="phone-sheet-grab phone-end-grab" {...grab}>
                    <div className="phone-sheet-handle" aria-hidden="true" />
                    <h2 id="phone-star-title" className="phone-end-title">{about && !about.sessionId ? 'This session is closed' : 'Starred message'}</h2>
                </div>
                <div className="phone-star-kept">
                    <div className="phone-star-text" data-testid="phone-star-text" data-whole={text === null ? undefined : 'true'}>{text ?? about?.preview ?? (problem ? '' : 'Reading…')}</div>
                    {about?.note && <p className="phone-star-note">{about.note}</p>}
                    {about && <p className="phone-star-from">{about.by} · {about.sessionName} · {about.workspaceName} · {ago(about.saidAt)}</p>}
                </div>
                {problem && <p className="phone-end-error" role="alert" data-testid="phone-star-problem">{problem}</p>}
                {about && !about.sessionId && <p className="phone-end-note" data-testid="phone-star-closed-note">The words were kept with the star. Open the conversation again from the ★ list on the Mac.</p>}
                <div className="phone-end-foot phone-star-foot">
                    <button type="button" className="phone-end-button" data-testid="phone-star-copy" disabled={text === null} onClick={() => void copy()}>
                        {copied === 'copied' ? 'Copied' : copied === 'refused' ? 'Couldn’t copy' : 'Copy text'}
                    </button>
                    {about?.sessionId && (
                        <button type="button" className="phone-end-button" data-testid="phone-star-open" onClick={() => onOpenSession(about.sessionId!)}>Open chat</button>
                    )}
                    <button ref={closeButton} type="button" className="phone-end-button" data-testid="phone-star-close" onClick={onClose}>Close</button>
                </div>
            </section>
        </div>,
        document.body
    )
}

const readStars = readOrRefused<PhoneStarsResponse>(PHONE_API.stars)
const messages = (count: number): string => `${count} starred message${count === 1 ? '' : 's'}`

/** What the list leaves out, so that it does not pass for the Mac's whole list. */
function leftOut({ older, macOnly }: PhoneStarsResponse): string | null {
    const said = [
        ...(older > 0 ? [`${older} older`] : []),
        ...(macOnly > 0 ? [`${messages(macOnly)} of sessions that this phone does not list`] : [])
    ]
    return said.length > 0 ? `Only on the Mac: ${said.join(', and ')}.` : null
}

/**
 * The Mac's starred messages on the phone, to read (decision 0032, amended 2026-12-26). One star is a history entry of
 * its own: Back goes star → list → where the panel was opened, and from its session back to the star.
 */
export function PhoneStarredPanel({ onClose, onOpenSession }: { onClose: () => void; onOpenSession: (sessionId: string) => void }) {
    const [opened, setOpened] = useState<string | null>(() => starOfEntry(window.history.state))
    const { value, failed } = usePolled(readStars, POLL_MS)
    const refused = value && 'refused' in value ? value.refused : null
    const list = value && 'stars' in value ? value : null
    const stars = list?.stars ?? null
    const note = list && leftOut(list)

    useEffect(() => {
        const pop = (): void => setOpened(starOfEntry(window.history.state))
        window.addEventListener('popstate', pop)
        return () => window.removeEventListener('popstate', pop)
    }, [])
    const open = useCallback((id: string): void => {
        window.history.pushState(`${STAR_ENTRY_PREFIX}${id}`, '', window.location.href)
        setOpened(id)
    }, [])
    const closeStar = useCallback((): void => window.history.back(), [])

    return (
        <section className="phone-dock-panel phone-stars-panel" data-testid="phone-stars-panel" aria-label="Starred messages">
            <header className="phone-dock-head">
                <Star size={16} className="phone-stars-icon" fill="currentColor" aria-hidden="true" />
                <span className="phone-dock-title">Starred</span>
                <span className="phone-dock-order" data-testid="phone-stars-count">{stars && stars.length > 0 ? stars.length : ''}</span>
                <button type="button" className="phone-icon-button" aria-label="Close Starred" data-testid="phone-stars-close" onClick={onClose}>
                    <X size={18} />
                </button>
            </header>
            {failed !== null && <div className="phone-offline" role="status">{stars ? 'Reconnecting to the Mac…' : 'Could not read the starred messages. Trying again…'}</div>}
            <div className="phone-dock-list" data-testid="phone-stars-list">
                {refused !== null && <p className="phone-stars-note" role="alert">{refused}</p>}
                {!stars && refused === null && failed === null && <p className="phone-stars-note">Reading…</p>}
                {stars?.length === 0 && !note && (
                    <p className="phone-stars-note" data-testid="phone-stars-empty">No starred messages yet. On the Mac, press the star under an answer or your own message in Chat.</p>
                )}
                {stars?.map((star) => <StarRow key={star.id} star={star} onOpen={open} />)}
                {note && <p className="phone-stars-note" data-testid="phone-stars-left-out">{note}</p>}
            </div>
            {opened && <StarSheet key={opened} id={opened} star={stars?.find((star) => star.id === opened) ?? null} onClose={closeStar} onOpenSession={onOpenSession} />}
        </section>
    )
}
