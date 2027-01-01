import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { CHAT_AGENT_NAMES } from '../../../shared/conversation'
import { PHONE_API, type PhoneEndResponse, type PhoneSession } from '../../../shared/phone'
import { PhoneApiError, postJson } from './api'
import { useSheetDrag } from './useSheetDrag'

/**
 * The question before the phone ends a session (f683eafe r2): the session's name, what happens,
 * Cancel focused — a tap that only meant to close the menu lands on Cancel, Escape and the scrim too.
 * End asks the Mac to close it the way the Control API does (POST /api/phone/end). The Mac's own
 * close asks «Terminate running processes?» from the process list; the phone has the list's state
 * instead, so a session at work or waiting for an answer says so in one more line.
 * Drawn over the whole page (a portal): the drawer it opens from may be transformed or clipped.
 */

/** What ending interrupts, from the state the list shows; null when nothing is going on. */
export function endWarning(session: Pick<PhoneSession, 'agent' | 'state' | 'host' | 'hostState' | 'hostOwned' | 'runsOn'>): string | null {
    const who = session.agent ? CHAT_AGENT_NAMES[session.agent] : null
    if (session.runsOn || session.hostOwned) {
        if (session.state === 'waiting') return `${who ?? 'The session'} is waiting for your answer.`
        if (session.state === 'working') return `${who ?? 'The session'} is still working.`
        return null
    }
    if (session.hostState && session.hostState !== 'connected' && (session.state === 'waiting' || session.state === 'working'))
        return `${who ?? 'The session'} is ${session.state === 'waiting' ? 'waiting for your answer' : 'still working'} — it may keep running on ${session.host}.`
    if (session.state === 'waiting') return `${who ?? 'The session'} is waiting for your answer — ending drops the question.`
    if (session.state === 'working') return who ? `${who} is still working — it will be stopped.` : 'Something is still running — it will be stopped.'
    return null
}
export function PhoneEndSheet({
    session,
    onCancel,
    onEnded
}: {
    session: PhoneSession
    onCancel: () => void
    /** the Mac closed it: the list can drop the row before its next read */
    onEnded: (id: string) => void
}) {
    const cancel = useRef<HTMLButtonElement>(null)
    const [ending, setEnding] = useState(false)
    /**
     * Cancel, Escape, the scrim and a pull close the sheet — not while End's request is on the way: the session ends
     * anyway, and a sheet gone by Cancel would say it did not (PR #292 review).
     */
    const endingRef = useRef(false)
    endingRef.current = ending
    const cancelIfIdle = useCallback((): void => {
        if (!endingRef.current) onCancel()
    }, [onCancel])
    // pulled down by its handle or title it closes as Cancel does — nothing ends (c6d99ee3)
    const { sheet, scrim, grab } = useSheetDrag(cancelIfIdle, !ending)
    const [error, setError] = useState<string | null>(null)
    const [loss, setLoss] = useState<PhoneApiError | null>(null)
    const warning = endWarning(session)
    const runsOn = session.runsOn ?? (session.hostOwned ? `on ${session.host || 'the other Mac'}` : null)
    useEffect(() => { if (loss && (session.host || runsOn)) setLoss(null) }, [loss, session.host, runsOn])

    useEffect(() => {
        cancel.current?.focus()
        const key = (event: KeyboardEvent): void => {
            if (event.key === 'Escape') cancelIfIdle()
            // focus stays in the sheet: Tab walks its buttons round (a keyboard on a tablet)
            if (event.key === 'Tab' && sheet.current) {
                const buttons = Array.from(sheet.current.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
                if (buttons.length === 0) return
                const at = buttons.indexOf(document.activeElement as HTMLButtonElement)
                const next = event.shiftKey ? (at <= 0 ? buttons.length - 1 : at - 1) : (at < 0 || at === buttons.length - 1 ? 0 : at + 1)
                event.preventDefault()
                buttons[next].focus()
            }
        }
        document.addEventListener('keydown', key)
        return () => document.removeEventListener('keydown', key)
    }, [cancelIfIdle])

    const end = async (): Promise<void> => {
        if (endingRef.current) return
        // at once, not at the next render: a tap on the scrim right after End is still a no
        endingRef.current = true
        setEnding(true)
        setError(null)
        try {
            const result = await postJson<PhoneEndResponse | { status: 'rejected' }>(`${PHONE_API.end}/${encodeURIComponent(session.id)}`, { confirmedLoss: loss?.code ?? null })
            if (result?.status === 'ended') onEnded(session.id)
            else {
                setEnding(false)
                setError(result?.status === 'rejected' ? 'This device was disconnected from the Mac.' : 'The Mac did not confirm the change.')
            }
        } catch (failure) {
            setEnding(false)
            // already closed on the Mac (or from another phone): the row goes, as if this End did it
            if (failure instanceof PhoneApiError && failure.status === 404) onEnded(session.id)
            else if (failure instanceof PhoneApiError && failure.status === 409 && failure.code.startsWith('end_loss_')) setLoss(failure)
            else if (failure instanceof PhoneApiError && failure.status === 401) setError('This device was disconnected from the Mac.')
            else if (failure instanceof PhoneApiError && failure.status === 403) setError('This device can only watch.')
            else setError("Couldn't end it — the Mac did not answer.")
        }
    }

    return createPortal(
        <div className="phone-end-layer">
            <div ref={scrim} className="phone-end-scrim" aria-hidden="true" onClick={cancelIfIdle} />
            <section ref={sheet} className="phone-end-sheet" role="alertdialog" aria-modal="true" aria-labelledby="phone-end-title" aria-describedby="phone-end-note" data-testid="phone-end-sheet">
                <div className="phone-sheet-grab phone-end-grab" data-testid="phone-end-grab" {...grab}>
                    <div className="phone-sheet-handle" aria-hidden="true" />
                    <h2 id="phone-end-title" className="phone-end-title">
                        {runsOn ? 'Close' : 'End'} <strong>{session.name}</strong>?
                    </h2>
                    <p id="phone-end-note" className="phone-end-note">
                        {runsOn
                            ? `The session leaves this Mac’s list and keeps running ${runsOn}.`
                            : 'The terminal closes and the session leaves the list.'}
                    </p>
                </div>
                {warning && (
                    <p className="phone-end-warning" data-testid="phone-end-warning" data-state={session.state}>
                        {warning}
                    </p>
                )}
                {loss && <p className="phone-end-warning" role="alert">{loss.message}</p>}
                {error && (
                    <p className="phone-end-error" role="alert" data-testid="phone-end-error">
                        {error}
                    </p>
                )}
                <footer className="phone-end-foot">
                    <button ref={cancel} type="button" className="phone-end-button" data-testid="phone-end-cancel" disabled={ending} onClick={cancelIfIdle}>
                        Cancel
                    </button>
                    <button type="button" className="phone-end-button is-danger" data-testid="phone-end-confirm" disabled={ending} onClick={() => void end()}>
                        {runsOn ? (ending ? 'Closing…' : 'Close') : (ending ? 'Ending…' : loss ? 'End anyway' : 'End')}
                    </button>
                </footer>
            </section>
        </div>,
        document.body
    )
}
