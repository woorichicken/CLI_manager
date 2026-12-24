import { useState } from 'react'
import { MessageSquare, RotateCw } from 'lucide-react'
import { PHONE_API, type PhoneBotAnswerResponse } from '../../../shared/phone'
import type { PhoneSendAgainRequest, PhoneSentAnswer } from '../../../shared/phoneInbox'
import { whyNotDelivered } from '../components/Checklists/AnswerDelivery'
import { PhoneApiError, postJson } from './api'
import './phone-inbox.css'

/** A phone between networks gets its button back after this; the Mac sends an answer once, however often it is asked. */
const SEND_TIMEOUT_MS = 20_000

const STATE_WORDS: Record<Exclude<PhoneSentAnswer['state'], 'sending'>, string> = {
    undelivered: 'Not delivered',
    unconfirmed: 'Not confirmed — look in its chat'
}

/** An answer its bot is not known to have: why, and Send again while it surely has not arrived (the Mac row's AnswerDelivery). */
export function PhoneAnswerDelivery({ row, title, canSend, onSent, onOpenChat }: {
    row: PhoneSentAnswer
    /** the name the bot is shown by; absent where its own sheet says it */
    title?: string
    canSend: boolean
    /** sent again, or refused: what the Mac has now is to be read */
    onSent: () => void
    onOpenChat?: () => void
}) {
    const [asking, setAsking] = useState(false)
    const [problem, setProblem] = useState<string | null>(null)
    const sending = asking || row.state === 'sending'

    const sendAgain = async (): Promise<void> => {
        if (sending) return
        setAsking(true)
        setProblem(null)
        const which: PhoneSendAgainRequest = { checklistId: row.checklistId, itemId: row.itemId, ...(row.answerId ? { answerId: row.answerId } : {}) }
        try {
            await postJson<PhoneBotAnswerResponse>(`${PHONE_API.inbox}/send-again`, which, { signal: AbortSignal.timeout(SEND_TIMEOUT_MS) })
        } catch (failure) {
            setProblem(failure instanceof PhoneApiError ? failure.message : "Couldn't send it — the Mac did not answer.")
        } finally {
            setAsking(false)
            onSent()
        }
    }

    return (
        <article className="phone-answer" data-testid="phone-answer" data-item-id={row.itemId} data-state={sending ? 'sending' : row.state}>
            <p className="phone-answer-item">
                {title ? `${title} · ` : ''}{row.checklistTitle} · #{row.n} {row.text}
            </p>
            <p className="phone-answer-words">
                <span className="phone-answer-label">Your answer</span> {row.answer}
            </p>
            <p className="phone-answer-why" role="status" data-testid="phone-answer-why">
                {sending ? 'Sending…' : `${STATE_WORDS[row.state as keyof typeof STATE_WORDS]}: ${whyNotDelivered(row.note ?? 'no reason was given')}`}
            </p>
            {problem && <p className="phone-answer-why" role="alert">{problem}</p>}
            <div className="phone-answer-foot">
                {canSend && row.state !== 'unconfirmed' && (
                    <button type="button" className="phone-inbox-action is-strong" data-testid="phone-answer-again" disabled={sending} onClick={() => void sendAgain()}>
                        <RotateCw size={14} aria-hidden="true" /> Send again
                    </button>
                )}
                {onOpenChat && (
                    <button type="button" className="phone-inbox-action" data-testid="phone-answer-chat" onClick={onOpenChat}>
                        <MessageSquare size={14} aria-hidden="true" /> Open chat
                    </button>
                )}
            </div>
        </article>
    )
}
