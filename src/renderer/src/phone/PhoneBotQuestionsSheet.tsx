import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Send, X } from 'lucide-react'
import { PHONE_API, type PhoneBotAnswerResponse, type PhoneBotQuestion, type PhoneBotQuestionsResponse } from '../../../shared/phone'
import { ITEM_WORK_LIMITS } from '../../../shared/bots'
import { getJson, PhoneApiError, postJson } from './api'
import { useSheetDrag } from './useSheetDrag'

export const BOT_QUESTIONS_ENTRY = 'phone-bot-questions'

const questionKey = (question: PhoneBotQuestion): string => `${question.checklistId}:${question.itemId}:${question.askId ?? ''}`

export function PhoneBotQuestionsSheet({
    bot,
    canAnswer,
    onClose,
    onAnswered
}: {
    bot: string
    canAnswer: boolean
    onClose: () => void
    onAnswered: () => void
}) {
    const [questions, setQuestions] = useState<PhoneBotQuestion[] | null>(null)
    const [loadFailed, setLoadFailed] = useState(false)
    const [drafts, setDrafts] = useState<Record<string, string>>({})
    const [sending, setSending] = useState<string | null>(null)
    const [notice, setNotice] = useState<string | null>(null)
    const dismiss = useCallback((): void => {
        if (window.history.state === BOT_QUESTIONS_ENTRY) window.history.back()
        else onClose()
    }, [onClose])
    const { sheet, scrim, grab } = useSheetDrag(dismiss, sending === null)
    const closeButton = useRef<HTMLButtonElement>(null)

    useEffect(() => {
        if (window.history.state !== BOT_QUESTIONS_ENTRY) window.history.pushState(BOT_QUESTIONS_ENTRY, '', window.location.href)
        const pop = (): void => {
            if (window.history.state !== BOT_QUESTIONS_ENTRY) onClose()
        }
        window.addEventListener('popstate', pop)
        return () => window.removeEventListener('popstate', pop)
    }, [onClose])

    const load = useCallback(async (): Promise<void> => {
        try {
            const body = await getJson<PhoneBotQuestionsResponse>(`${PHONE_API.bots}/${encodeURIComponent(bot)}/questions`)
            setQuestions(body.questions)
            setLoadFailed(false)
        } catch {
            setLoadFailed(true)
        }
    }, [bot])

    useEffect(() => {
        void load()
    }, [load])

    useEffect(() => {
        closeButton.current?.focus()
        const key = (event: KeyboardEvent): void => {
            if (event.key === 'Escape') dismiss()
        }
        document.addEventListener('keydown', key)
        return () => document.removeEventListener('keydown', key)
    }, [dismiss])

    const answer = async (question: PhoneBotQuestion, words: string): Promise<void> => {
        const text = words.trim()
        if (!canAnswer || sending || !text) return
        const key = questionKey(question)
        setSending(key)
        setNotice(null)
        try {
            await postJson<PhoneBotAnswerResponse>(PHONE_API.botAnswer, {
                checklistId: question.checklistId,
                itemId: question.itemId,
                text,
                ...(question.askId ? { askId: question.askId } : {})
            })
            setDrafts((before) => ({ ...before, [key]: '' }))
            onAnswered()
        } catch (failure) {
            setNotice(failure instanceof PhoneApiError ? failure.message : "Couldn't send it — the Mac did not answer.")
        } finally {
            setSending(null)
            await load()
        }
    }

    return createPortal(
        <div className="phone-end-layer phone-bot-layer">
            <div ref={scrim} className="phone-end-scrim" aria-hidden="true" onClick={dismiss} />
            <section ref={sheet} className="phone-end-sheet phone-bot-sheet" role="dialog" aria-modal="true" aria-labelledby="phone-bot-sheet-title" data-testid="phone-bot-questions">
                <div className="phone-sheet-grab phone-bot-sheet-head" {...grab}>
                    <div className="phone-sheet-handle" aria-hidden="true" />
                    <div className="phone-bot-sheet-title-row">
                        <h2 id="phone-bot-sheet-title" className="phone-end-title">
                            <strong>{bot}</strong> asks
                        </h2>
                        <button ref={closeButton} type="button" className="phone-bot-sheet-close" aria-label="Close" data-testid="phone-bot-questions-close" onClick={dismiss}>
                            <X size={18} />
                        </button>
                    </div>
                </div>
                {notice && (
                    <p className="phone-end-error" role="alert" data-testid="phone-bot-answer-problem">
                        {notice}
                    </p>
                )}
                <div className="phone-bot-sheet-body">
                    {!questions && !loadFailed && <p className="phone-end-note">Loading…</p>}
                    {loadFailed && <p className="phone-end-error" role="alert">Couldn't read the questions — the Mac did not answer.</p>}
                    {questions && questions.length === 0 && (
                        <p className="phone-end-note" data-testid="phone-bot-questions-empty">
                            Nothing waiting for you.
                        </p>
                    )}
                    {questions?.map((question) => {
                        const key = questionKey(question)
                        const draft = drafts[key] ?? ''
                        const busy = sending !== null
                        return (
                            <article key={key} className="phone-bot-ask" data-testid="phone-bot-question" data-item-id={question.itemId}>
                                <p className="phone-bot-ask-item">
                                    {question.checklistTitle} · #{question.n} {question.text}
                                </p>
                                <p className="phone-bot-ask-text" data-testid="phone-bot-question-text">
                                    {question.question}
                                </p>
                                {canAnswer && question.replies.length > 0 && (
                                    <div className="phone-bot-ask-replies">
                                        {question.replies.map((reply) => (
                                            <button
                                                key={reply}
                                                type="button"
                                                className="phone-bot-ask-reply"
                                                data-testid="phone-bot-reply"
                                                disabled={busy}
                                                onClick={() => void answer(question, reply)}
                                            >
                                                {reply}
                                            </button>
                                        ))}
                                    </div>
                                )}
                                {canAnswer ? (
                                    <form
                                        className="phone-bot-ask-own"
                                        onSubmit={(event) => {
                                            event.preventDefault()
                                            void answer(question, draft)
                                        }}
                                    >
                                        <textarea
                                            rows={1}
                                            value={draft}
                                            maxLength={ITEM_WORK_LIMITS.answer}
                                            placeholder="Answer in your own words…"
                                            aria-label="Your answer"
                                            data-testid="phone-bot-answer-input"
                                            onChange={(event) => {
                                                const value = event.target.value
                                                setDrafts((before) => ({ ...before, [key]: value }))
                                            }}
                                        />
                                        <button type="submit" className="phone-bot-ask-send" aria-label="Send answer" data-testid="phone-bot-answer-send" disabled={busy || !draft.trim()}>
                                            <Send size={16} />
                                        </button>
                                    </form>
                                ) : (
                                    <p className="phone-end-note">This device can only watch — answer from the Mac or a device that can type.</p>
                                )}
                            </article>
                        )
                    })}
                </div>
            </section>
        </div>,
        document.body
    )
}
