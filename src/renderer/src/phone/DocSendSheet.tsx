import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, ExternalLink } from 'lucide-react'
import type { ChatSendResult } from '../../../shared/conversation'
import type { PhoneDocTarget } from '../../../shared/phone'
import { PHONE_MAX_COMMENT_CHARS } from '../../../shared/phone'
import { InputBusyNote } from '../components/ChatView/InputBusyNote'
import { chatPath, getSessions, PhoneApiError, postJson } from './api'
import { commentTooLong, routeRefusal, sendOutcome, type SendOutcome } from './docMessages'

/**
 * What a document's comment is about to do, in the phone page's own hands: the words in full, who gets them, and the one
 * button that sends them (decision 0011). Nothing the document does can press it. It goes through the chat's own route,
 * so a question on screen or text in the Mac's box refuses it the way they refuse a typed message.
 */

/** A finger that opened this by pressing a button in the page would otherwise land on Send by staying put. */
const ARM_MS = 600

/** `tailscale serve` answers these itself when CLI Manager went away before its own answer. */
const GATEWAY_STATUSES = new Set([502, 503, 504])

type Refusal = Extract<SendOutcome, { kind: 'refused' }>

/** How long the button says «Copied» before it is a Copy button again. */
const COPIED_MS = 1500

/**
 * The phone page is http over USB (localhost) and https over Tailscale. Where the async clipboard is missing or refuses,
 * the older copy command still works from a press. False: neither did.
 */
export async function copyWords(text: string): Promise<boolean> {
    try {
        await navigator.clipboard.writeText(text)
        return true
    } catch {
        // below
    }
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    // on screen for the browser, out of sight for the person; readonly keeps the keyboard down
    area.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none'
    document.body.appendChild(area)
    area.select()
    try {
        return document.execCommand('copy')
    } catch {
        return false
    } finally {
        area.remove()
    }
}

export function DocSendSheet({ text, target: initial, onCancel, onDone, onOpenChat }: { text: string; target: PhoneDocTarget | null; onCancel: () => void; onDone: (notice: string, target: PhoneDocTarget) => void; onOpenChat: (sessionId: string) => void }) {
    const [target, setTarget] = useState(initial)
    const [choices, setChoices] = useState<PhoneDocTarget[] | null>(null)
    const [armed, setArmed] = useState(false)
    const [sending, setSending] = useState(false)
    const [refusal, setRefusal] = useState<Refusal | null>(null)
    const [busyDraft, setBusyDraft] = useState<string | null>(null)
    const [copied, setCopied] = useState<'idle' | 'copied' | 'failed'>('idle')
    const words = useRef<HTMLPreElement>(null)
    useEffect(() => {
        const timer = window.setTimeout(() => setArmed(true), ARM_MS)
        return () => window.clearTimeout(timer)
    }, [])
    useEffect(() => {
        if (copied !== 'copied') return
        const timer = window.setTimeout(() => setCopied('idle'), COPIED_MS)
        return () => window.clearTimeout(timer)
    }, [copied])

    // the same words Send would type, for a person who wants them somewhere else (review comment, 11-08)
    const copy = useCallback(async (): Promise<void> => {
        if (await copyWords(text)) return setCopied('copied')
        setCopied('failed')
        // selected, so the phone's own copy menu takes them in one press
        if (words.current) window.getSelection()?.selectAllChildren(words.current)
    }, [text])

    // once offered it stays: choosing clears the refusal, and the choice should still be on screen
    const [pick, setPick] = useState(initial === null)
    useEffect(() => {
        if (refusal?.pick) setPick(true)
    }, [refusal])
    useEffect(() => {
        if (!pick || choices) return
        let stale = false
        getSessions()
            .then((list) => {
                if (stale) return
                setChoices(list.sessions.flatMap((session) => (session.agent ? [{ id: session.id, name: session.name, agent: session.agent }] : [])))
            })
            .catch(() => undefined)
        return () => {
            stale = true
        }
    }, [pick, choices])

    const send = useCallback(
        async (clearDraft?: string): Promise<void> => {
            if (!target) return
            setSending(true)
            setRefusal(null)
            setBusyDraft(null)
            let outcome: SendOutcome
            try {
                const result = await postJson<ChatSendResult>(chatPath(target.id, 'send'), { text, ...(clearDraft !== undefined ? { clearDraft } : {}) })
                outcome = sendOutcome(result, target)
            } catch (error) {
                // the server's own gates (view only, the phone switched off) say so; without an answer it may be there already
                outcome = error instanceof PhoneApiError && !GATEWAY_STATUSES.has(error.status) ? routeRefusal(error.code, error.message) : { kind: 'refused', message: 'No answer from the Mac — this may have arrived. Look at the chat before you send it again.', retry: true, pick: false, openChat: true }
                // Send must not stay aimed at a session that is gone
                if (error instanceof PhoneApiError && error.code === 'unknown_session') setTarget(null)
            }
            setSending(false)
            if (outcome.kind === 'done') onDone(outcome.notice, target)
            else if (outcome.kind === 'busy') setBusyDraft(outcome.draft)
            else setRefusal(outcome)
        },
        [target, text, onDone]
    )

    const tooLong = commentTooLong(text)
    const blocked = refusal !== null && !refusal.retry
    return (
        <>
            <div className="phone-doc-scrim" aria-hidden="true" />
            <section className="phone-doc-sheet" role="dialog" aria-label="Send this comment" data-testid="phone-doc-sheet">
                <header className="phone-doc-sheet-head">
                    <span>Send to</span>
                    {pick && choices ? (
                        <select
                            className="phone-doc-select"
                            data-testid="phone-doc-target-select"
                            value={target?.id ?? ''}
                            onChange={(event) => {
                                setTarget(choices.find((choice) => choice.id === event.target.value) ?? null)
                                setRefusal(null)
                                setBusyDraft(null)
                            }}
                        >
                            {!choices.some((choice) => choice.id === target?.id) && <option value="">Choose a session…</option>}
                            {choices.map((choice) => (
                                <option key={choice.id} value={choice.id}>
                                    {choice.name}
                                </option>
                            ))}
                        </select>
                    ) : (
                        <strong data-testid="phone-doc-target">{target?.name ?? 'Choose a session…'}</strong>
                    )}
                </header>
                {/* all of it, scrolled: what a page wrote here goes to the agent as if typed */}
                <pre className="phone-doc-text" data-testid="phone-doc-text" ref={words}>
                    {text}
                </pre>
                {tooLong && (
                    <p className="phone-doc-sheet-note is-error" role="alert" data-testid="phone-doc-too-long">
                        <AlertTriangle size={12} aria-hidden="true" /> {text.length.toLocaleString()} characters. A comment can hold {PHONE_MAX_COMMENT_CHARS.toLocaleString()}.
                    </p>
                )}
                {copied === 'failed' && (
                    <p className="phone-doc-sheet-note is-error" role="alert" data-testid="phone-doc-copy-failed">
                        <AlertTriangle size={12} aria-hidden="true" /> Copy failed — select the text
                    </p>
                )}
                {busyDraft !== null && <InputBusyNote key={busyDraft} draft={busyDraft} onClearAndSend={() => void send(busyDraft)} onDismiss={() => setBusyDraft(null)} />}
                {refusal && (
                    <p className="phone-doc-sheet-note is-error" role="alert" data-testid="phone-doc-refusal">
                        <AlertTriangle size={12} aria-hidden="true" /> {refusal.message}
                    </p>
                )}
                <footer className="phone-doc-sheet-foot">
                    {refusal?.openChat && target && (
                        <button type="button" className="phone-doc-button" data-testid="phone-doc-open-chat" onClick={() => onOpenChat(target.id)}>
                            Open chat
                        </button>
                    )}
                    {/* a send on its way cannot be taken back: closing here would only hide its answer */}
                    <button type="button" className="phone-doc-button" data-testid="phone-doc-copy" onClick={() => void copy()}>
                        {copied === 'copied' ? 'Copied' : 'Copy'}
                    </button>
                    <button type="button" className="phone-doc-button" data-testid="phone-doc-cancel" disabled={sending} onClick={onCancel}>
                        Cancel
                    </button>
                    {!blocked && (
                        <button type="button" className="phone-doc-button is-primary" data-testid="phone-doc-send" disabled={!armed || sending || tooLong || !target || busyDraft !== null} onClick={() => void send()}>
                            {sending ? 'Sending…' : refusal ? 'Send again' : 'Send'}
                        </button>
                    )}
                </footer>
            </section>
        </>
    )
}

/** A link to the web: a real link for the person to press. The frame cannot open anything, and this page does not on its behalf. */
export function DocLinkSheet({ url, onCancel }: { url: string; onCancel: () => void }) {
    return (
        <>
            <div className="phone-doc-scrim" aria-hidden="true" />
            <section className="phone-doc-sheet" role="dialog" aria-label="Open this link" data-testid="phone-doc-sheet">
                <p className="phone-doc-url">{url}</p>
                <footer className="phone-doc-sheet-foot">
                    <button type="button" className="phone-doc-button" data-testid="phone-doc-cancel" onClick={onCancel}>
                        Cancel
                    </button>
                    <a className="phone-doc-button is-primary" href={url} target="_blank" rel="noopener noreferrer" data-testid="phone-doc-link" onClick={onCancel}>
                        <ExternalLink size={14} aria-hidden="true" /> Open link
                    </a>
                </footer>
            </section>
        </>
    )
}
