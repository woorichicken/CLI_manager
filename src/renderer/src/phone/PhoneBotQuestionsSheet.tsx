import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, ChevronRight, Send, X } from 'lucide-react'
import { PHONE_API, type PhoneBotAnswerResponse, type PhoneBotQuestion, type PhoneBotQuestionsResponse, type PhoneBotReadResponse, type PhoneBotTodo } from '../../../shared/phone'
import { ITEM_WORK_LIMITS, type ItemState } from '../../../shared/bots'
import { BOT_ITEMS_QUESTIONS_SHOWN, type BotItemsPart } from '../../../shared/botItems'
import { useFoldedBotItems } from '../hooks/useFoldedBotItems'
import type { PhoneSentAnswer } from '../../../shared/phoneInbox'
import { getJson, PhoneApiError, postJson, writeLimit } from './api'
import { PhoneAnswerDelivery } from './PhoneAnswerDelivery'
import { readAnswerDraft, saveAnswerDraft } from './answerDrafts'
import { useSheetDrag } from './useSheetDrag'

export const BOT_QUESTIONS_ENTRY = 'phone-bot-questions'
/** Waking a bot can take a minute; its answer's row says when it is known. */
const SENDING_POLL_MS = 1_500

const questionKey = (question: PhoneBotQuestion): string => `phone-bot-answer:${question.checklistId}:${question.itemId}:${question.askId ?? question.askedAt}`

const TODO_STATE: Partial<Record<ItemState, string>> = { working: 'Working', waiting: 'Waiting', planned: 'Planned' }

function Part({ name, label, count, folded, onToggle, children }: { name: BotItemsPart; label: string; count: number; folded: boolean; onToggle: (part: BotItemsPart) => void; children: ReactNode }) {
    return (
        <section className="phone-bot-part" data-testid={`phone-bot-part-${name}`} data-folded={folded ? 'true' : undefined}>
            <button type="button" className="phone-bot-part-head" aria-expanded={!folded} onClick={() => onToggle(name)}>
                {folded ? <ChevronRight size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
                <span>{label} ({count})</span>
            </button>
            {!folded && children}
        </section>
    )
}

/** What a bot asks and what it has to do — the Mac's list without its done items, folded the same way (d1831b21). */
export function PhoneBotQuestionsSheet({
    bot,
    title,
    openedAt,
    canAnswer,
    onClose,
    onAnswered
}: {
    /** the real name, which the routes take */
    bot: string
    /** the name it is shown by */
    title: string
    /** the part whose count was tapped */
    openedAt: BotItemsPart
    canAnswer: boolean
    onClose: () => void
    onAnswered: () => void
}) {
    const [questions, setQuestions] = useState<PhoneBotQuestion[] | null>(null)
    const [upNext, setUpNext] = useState<PhoneBotTodo[]>([])
    const [sent, setSent] = useState<PhoneSentAnswer[]>([])
    const [allQuestions, setAllQuestions] = useState(false)
    const { isFolded, toggle } = useFoldedBotItems(openedAt)
    const body = useRef<HTMLDivElement>(null)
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

    const reads = useRef({ asked: 0, shown: 0 })
    /** What the Mac took, for the lists asked for before it: one asked for later says it itself. */
    const marks = useRef(new Map<string, { read: boolean; asked: number }>())
    const withMarks = useCallback((listed: PhoneBotQuestion[], turn: number): PhoneBotQuestion[] => listed.map((question) => {
        const mark = marks.current.get(questionKey(question))
        return mark && turn <= mark.asked ? { ...question, read: mark.read || undefined } : question
    }), [])
    const load = useCallback(async (): Promise<void> => {
        const turn = ++reads.current.asked
        try {
            const answer = await getJson<PhoneBotQuestionsResponse>(`${PHONE_API.bots}/${encodeURIComponent(bot)}/questions`)
            if (turn < reads.current.shown) return
            reads.current.shown = turn
            setQuestions(withMarks(answer.questions, turn))
            setUpNext(answer.upNext)
            setSent(answer.sent ?? [])
            setLoadFailed(false)
        } catch {
            setLoadFailed(true)
        }
    }, [bot, withMarks])

    useEffect(() => {
        void load()
    }, [load])

    const onItsWay = sent.some((row) => row.state === 'sending')
    useEffect(() => {
        if (!onItsWay) return
        const timer = window.setInterval(() => {
            if (document.visibilityState === 'visible') void load()
        }, SENDING_POLL_MS)
        return () => window.clearInterval(timer)
    }, [onItsWay, load])

    const loaded = questions !== null
    useEffect(() => {
        if (loaded && openedAt === 'up-next') body.current?.querySelector('[data-testid="phone-bot-part-up-next"]')?.scrollIntoView({ block: 'nearest' })
    }, [loaded, openedAt])

    useEffect(() => {
        closeButton.current?.focus()
        const key = (event: KeyboardEvent): void => {
            if (event.key === 'Escape') dismiss()
        }
        document.addEventListener('keydown', key)
        return () => document.removeEventListener('keydown', key)
    }, [dismiss])

    /** kept past the sheet and the page, for this question only */
    const write = (key: string, text: string): void => {
        saveAnswerDraft(key, text)
        setDrafts((before) => ({ ...before, [key]: text }))
    }

    const answer = async (question: PhoneBotQuestion, words: string, draft: string): Promise<void> => {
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
            // another tab, or this sheet opened again, may keep newer words for it
            if (readAnswerDraft(key) === draft) saveAnswerDraft(key, '')
            setDrafts((before) => before[key] === draft ? { ...before, [key]: '' } : before)
            onAnswered()
        } catch (failure) {
            setNotice(failure instanceof PhoneApiError ? failure.message : "Couldn't send it — the Mac did not answer.")
        } finally {
            setSending(null)
            await load()
        }
    }

    const marking = useRef(new Set<string>())
    const markRead = async (question: PhoneBotQuestion): Promise<void> => {
        const key = questionKey(question)
        if (marking.current.has(key)) return
        marking.current.add(key)
        setNotice(null)
        try {
            await postJson<PhoneBotReadResponse>(PHONE_API.botRead, {
                checklistId: question.checklistId,
                itemId: question.itemId,
                read: !question.read,
                ...(question.askId ? { askId: question.askId } : {})
            }, { signal: writeLimit() })
            const { asked, shown } = reads.current
            marks.current.set(key, { read: !question.read, asked })
            setQuestions((now) => now && withMarks(now, shown))
            onAnswered()
        } catch (failure) {
            setNotice(failure instanceof PhoneApiError ? failure.message : "Couldn't mark it — the Mac did not answer.")
        } finally {
            marking.current.delete(key)
            void load()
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
                            <strong>{title}</strong>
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
                <div ref={body} className="phone-bot-sheet-body">
                    {!questions && !loadFailed && <p className="phone-end-note">Loading…</p>}
                    {loadFailed && <p className="phone-end-error" role="alert">Couldn't read the questions — the Mac did not answer.</p>}
                    {sent.map((row) => (
                        <PhoneAnswerDelivery key={`${row.itemId}/${row.answerId ?? ''}`} row={row} canSend={canAnswer} onSent={() => void load()} />
                    ))}
                    {questions && (
                        <Part name="needs-you" label="Needs you" count={questions.length} folded={isFolded('needs-you')} onToggle={toggle}>
                            {questions.length === 0 && (
                                <p className="phone-end-note" data-testid="phone-bot-questions-empty">
                                    Nothing waiting for you.
                                </p>
                            )}
                            {(allQuestions ? questions : questions.slice(0, BOT_ITEMS_QUESTIONS_SHOWN)).map((question) => {
                                const key = questionKey(question)
                                const draft = drafts[key] ?? readAnswerDraft(key)
                                const busy = sending !== null
                                return (
                                    <article key={key} className="phone-bot-ask" data-testid="phone-bot-question" data-item-id={question.itemId} data-read={question.read}>
                                        <div className="phone-bot-ask-head">
                                            <p className="phone-bot-ask-item">
                                                {question.checklistTitle} · #{question.n} {question.text}
                                            </p>
                                            {canAnswer && (
                                                <button
                                                    type="button"
                                                    className="phone-bot-ask-read"
                                                    data-testid="phone-bot-question-read"
                                                    aria-label={question.read ? 'Mark as unread' : 'Mark as read'}
                                                    onMouseDown={(event) => event.preventDefault()}
                                                    onClick={(event) => {
                                                        if (event.detail < 2) void markRead(question)
                                                    }}
                                                >
                                                    <Check size={16} aria-hidden="true" />
                                                </button>
                                            )}
                                        </div>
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
                                                        onClick={() => void answer(question, reply, draft)}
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
                                                    void answer(question, draft, draft)
                                                }}
                                            >
                                                <textarea
                                                    rows={1}
                                                    value={draft}
                                                    maxLength={ITEM_WORK_LIMITS.answer}
                                                    placeholder="Answer in your own words…"
                                                    aria-label="Your answer"
                                                    data-testid="phone-bot-answer-input"
                                                    onChange={(event) => write(key, event.target.value)}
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
                            {!allQuestions && questions.length > BOT_ITEMS_QUESTIONS_SHOWN && (
                                <button type="button" className="phone-bot-all" data-testid="phone-bot-all-questions" onClick={() => setAllQuestions(true)}>
                                    Show all {questions.length} questions
                                </button>
                            )}
                        </Part>
                    )}
                    {questions && (
                        <Part name="up-next" label="Up next" count={upNext.length} folded={isFolded('up-next')} onToggle={toggle}>
                            {upNext.length === 0 && <p className="phone-end-note">Nothing to do yet.</p>}
                            {upNext.map((item) => (
                                <div key={`${item.checklistId}:${item.itemId}`} className="phone-bot-todo-row" data-testid="phone-bot-todo-row">
                                    <span className="phone-bot-todo-state" data-state={item.state}>{TODO_STATE[item.state]}</span>
                                    <span className="phone-bot-todo-text">
                                        #{item.n} {item.text}
                                        <span className="phone-bot-todo-where">{item.checklistTitle}{item.state === 'waiting' && item.wait ? ` · waiting on ${item.wait}` : ''}</span>
                                    </span>
                                </div>
                            ))}
                        </Part>
                    )}
                </div>
            </section>
        </div>,
        document.body
    )
}
