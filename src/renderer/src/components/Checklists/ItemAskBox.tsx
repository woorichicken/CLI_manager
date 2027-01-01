import React, { useEffect, useRef, useState } from 'react'
import clsx from 'clsx'
import { Check, Send } from 'lucide-react'
import { Button } from '../ui'
import type { ChecklistItemAsk } from '../../../../shared/types'
import { ITEM_WORK_LIMITS } from '../../../../shared/bots'
import { NO_ANSWER, answerDrafts, answerKey, setAnswer, useAnswerSeen, withMaybe, withoutMaybe, type Answered, type AnswerStatus, type QuestionId } from '../../utils/answerDrafts'

const LINE_BUTTON = 'shrink-0 px-1 rounded text-gray-500 hover:text-gray-200 hover:bg-white/10'

interface ItemAskBoxProps {
    /** The Mac the checklist is on, when that is another. */
    owner?: string
    checklistId: string
    itemId: string
    ask: ChecklistItemAsk
    askedBy?: string
    /** Where the answer goes; this Mac's checklist when not given (a bot on another Mac answers on that Mac). */
    onAnswer?: (text: string) => Promise<Answered>
    /** Marks the question read, or unread again. Not given for another Mac's: its app does not know of it, and no button is drawn. */
    onRead?: (read: boolean) => Promise<{ ok: true } | { ok: false; message: string }>
    /** The question is not here whole yet: nobody answers one they have read half of. */
    reading?: boolean
    /** Esc in the box: it closes what the box is in — the words are kept. */
    onEscape?: () => void
}

/** `said`: what its Mac took, until the question here says so too. */
function useAskRead(ask: ChecklistItemAsk, mark: ItemAskBoxProps['onRead']) {
    const question: QuestionId = ask.id ?? ask.at
    const saved = !!ask.readAt
    const [said, setSaid] = useState<{ question: QuestionId; read: boolean } | null>(null)
    const [problem, setProblem] = useState<{ question: QuestionId; text: string } | null>(null)
    const [asking, setAsking] = useState(false)
    const isAsking = useRef(false)
    useEffect(() => setSaid(null), [saved])
    const read = said?.question === question ? said.read : saved
    const toggle = async (): Promise<void> => {
        if (!mark || isAsking.current) return
        isAsking.current = true
        setAsking(true)
        setProblem(null)
        const result = await mark(!read).catch(() => ({ ok: false as const, message: 'Could not mark it.' }))
        isAsking.current = false
        setAsking(false)
        if (result.ok) setSaid({ question, read: !read })
        else setProblem({ question, text: result.message })
    }
    return { read, asking, toggle, problem: problem?.question === question ? problem.text : null }
}

/** One press answers once: neither the second click of a double-click nor a key held down goes on to a question that came up in between. */
const oncePerPress = (act: () => void): Pick<React.ComponentProps<'button'>, 'onClick' | 'onKeyDown'> => ({
    onClick: (e) => {
        if (e.detail < 2) act()
    },
    onKeyDown: (e) => {
        if (e.key === 'Enter' && e.repeat) e.preventDefault()
    }
})

/**
 * A needs_you item's question: the words, a button per quick reply, and a box for an answer in
 * the user's own words. Answering sends it to main, which moves the item back to working.
 */
export function ItemAskBox({ owner, checklistId, itemId, ask, askedBy, onAnswer, onRead, reading = false, onEscape }: ItemAskBoxProps) {
    const key = answerKey(owner, checklistId, itemId)
    const { text, status } = answerDrafts.use(key)
    const { sending, error } = status
    const question: QuestionId = ask.id ?? ask.at
    const markRead = onRead ?? (owner ? undefined : (read: boolean) => window.api.markChecklistQuestionRead(checklistId, itemId, read, ask.id))
    const { read, asking, toggle, problem } = useAskRead(ask, markRead)

    const deliver = (words: string): Promise<Answered> =>
        (onAnswer ? onAnswer(words.trim()) : window.api.answerChecklistItem(checklistId, itemId, words.trim(), ask.id)).catch((): Answered => ({ ok: false, message: 'Could not send the answer.' }))
    const set = (change: Partial<AnswerStatus>, words?: string): void => setAnswer(key, change, words)
    const busy = (): boolean => reading || answerDrafts.get(key).status.sending

    const answerTyped = async (): Promise<void> => {
        if (busy() || !text.trim()) return
        if (status.typedFor !== question) {
            set({ typedFor: question, error: 'The question changed while you were typing — send again to answer this one.' })
            return
        }
        const sent = text
        await answerDrafts.send(key, { ...NO_ANSWER, sending: true, maybe: status.maybe }, deliver, (result) => {
            // words typed meanwhile were begun for the question shown then; those that come back, for this one
            const { text: since, status: now } = answerDrafts.get(key)
            if (result.ok) return { status: { ...(since ? now : NO_ANSWER), sending: false, maybe: withoutMaybe(now.maybe, sent) }, back: false }
            if (result.unknown) return { status: { ...now, sending: false, maybe: withMaybe(now.maybe, { text: sent, question, why: result.message }) }, back: false }
            return { status: { ...now, sending: false, error: result.message, typedFor: question }, back: true }
        })
    }
    const answerWith = async (reply: string, recordOnly = false): Promise<void> => {
        if (busy()) return
        set({ sending: true, error: null })
        const result: Answered = recordOnly
            ? await window.api.answerChecklistItem(checklistId, itemId, reply, ask.id, 'record').catch((): Answered => ({ ok: false, message: 'Could not record the answer.' }))
            : await deliver(reply)
        const left = answerDrafts.get(key)
        const { maybe } = left.status
        if (!result.ok) {
            set({ sending: false, ...(result.unknown ? { maybe: withMaybe(maybe, { text: reply, question, why: result.message }) } : { error: result.message }) })
            return
        }
        // the quick reply was the answer, not the words left in the box for that question; any others are for what comes next
        const answered = !recordOnly && left.text === text && left.status.typedFor === question
        set({ sending: false, maybe: withoutMaybe(maybe, reply), ...(answered ? { typedFor: null } : {}) }, answered ? '' : undefined)
    }

    const keys = (e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
        e.stopPropagation()
        if (e.key === 'Escape' && !e.nativeEvent.isComposing) onEscape?.()
        if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            // a key held down is one press: it does not also answer the question it was just told about
            if (!e.repeat) void answerTyped()
        }
    }

    return (
        <div data-testid="checklist-item-ask" data-read={read} className={clsx('mt-1 rounded border px-2 py-1.5', read ? 'border-ds-line bg-white/5' : 'border-amber-500/30 bg-amber-500/5')}>
            <div className="flex items-start gap-2">
                <p data-testid="checklist-item-ask-text" className={clsx('flex-1 min-w-0 max-h-32 overflow-y-auto whitespace-pre-wrap break-words text-[11px] leading-4', markRead && 'py-1.5', read ? 'text-ds-ink' : 'text-amber-100')}>
                    {ask.text}
                </p>
                {markRead && (
                    <Button
                        iconOnly
                        data-testid="checklist-item-ask-read"
                        aria-label={read ? 'Mark as unread' : 'Mark as read'}
                        title={read ? 'Read — still here to answer. Press to mark as unread' : 'Mark as read — it stays here to answer'}
                        aria-busy={asking || undefined}
                        className={clsx('-mr-1', read && 'bg-white/10', asking && 'opacity-60')}
                        onMouseDown={(e) => e.preventDefault()}
                        {...oncePerPress(() => void toggle())}
                    >
                        <Check aria-hidden />
                    </Button>
                )}
            </div>
            {reading && <p data-testid="checklist-item-ask-reading" className="mt-0.5 text-[10px] text-gray-500">Reading the rest of the question…</p>}
            {askedBy && <p className="mt-0.5 text-[10px] text-gray-500">asked by {askedBy}</p>}
            {ask.replies.length > 0 && (
                <div className="flex flex-wrap gap-1 mt-2">
                    {ask.replies.map((reply) => (
                        <button
                            key={reply}
                            data-testid="checklist-item-reply"
                            disabled={sending || reading}
                            {...oncePerPress(() => void answerWith(reply))}
                            className="rounded border border-amber-400/40 px-1.5 h-5 text-[11px] text-amber-100 hover:bg-amber-500/20 disabled:opacity-40"
                        >
                            {reply}
                        </button>
                    ))}
                </div>
            )}
            <div className="flex items-end gap-1 mt-1.5">
                <textarea
                    data-testid="checklist-item-answer-input"
                    rows={1}
                    value={text}
                    onChange={(e) => set({ error: null, ...(text ? {} : { typedFor: question }) }, e.target.value)}
                    onKeyDown={keys}
                    maxLength={ITEM_WORK_LIMITS.answer}
                    placeholder="Answer in your own words…"
                    className="flex-1 min-w-0 resize-none rounded bg-black/30 px-1.5 py-0.5 text-[11px] text-gray-200 placeholder:text-gray-500 outline-none focus:ring-1 focus:ring-amber-400/50"
                />
                <button
                    data-testid="checklist-item-answer-send"
                    disabled={sending || reading || !text.trim()}
                    {...oncePerPress(() => void answerTyped())}
                    className="shrink-0 p-1 rounded text-amber-200 hover:bg-white/10 disabled:opacity-40 disabled:hover:bg-transparent"
                    title="Send answer (Enter)"
                    aria-label="Send answer"
                >
                    <Send size={11} />
                </button>
            </div>
            {!owner && ask.id && (
                <button disabled={sending || reading} {...oncePerPress(() => void answerWith('In session', true))}
                    title="Mark as answered without sending another message" className="mt-1 text-ds-meta text-gray-400 hover:text-gray-200 disabled:opacity-40">
                    Already answered in session
                </button>
            )}
            {error && <p className="mt-1 text-[10px] text-red-300">{error}</p>}
            {problem && <p role="alert" className="mt-1 text-ds-meta text-ds-danger">{problem}</p>}
            <MaybeSent keyOf={key} question={question} />
        </div>
    )
}

/** Answers that may have gone: to look for, not to send again unread. One can go back only to the question it was for. */
function MaybeSent({ keyOf, question }: { keyOf: string; question?: QuestionId }) {
    const { text, status: { maybe, sending } } = answerDrafts.use(keyOf)
    return maybe.map((one) => (
        <div key={one.text} data-testid="checklist-item-answer-maybe" title={one.why} className="mt-1 flex items-start gap-1 text-[11px] leading-4 text-amber-300">
            <p className="flex-1 min-w-0 whitespace-pre-wrap break-words select-text">Check whether this answer went: {one.text}</p>
            {one.question === question && !text && !sending && (
                <button data-testid="checklist-item-answer-put-back" onClick={() => setAnswer(keyOf, { maybe: withoutMaybe(maybe, one.text), typedFor: one.question }, one.text)} className={LINE_BUTTON}>
                    Put back
                </button>
            )}
            <button data-testid="checklist-item-answer-maybe-discard" onClick={() => setAnswer(keyOf, { maybe: withoutMaybe(maybe, one.text) })} className={LINE_BUTTON}>
                Discard
            </button>
        </div>
    ))
}

interface ItemKeptAnswerProps extends Pick<ItemAskBoxProps, 'owner' | 'checklistId' | 'itemId'> {
    /** The item's own answer, as it is kept. */
    saved?: string
}

/** Where an item's box is not drawn (answered elsewhere, its Mac not reached): the answer written for it is still here. */
export function ItemKeptAnswer({ owner, checklistId, itemId, saved }: ItemKeptAnswerProps) {
    const key = answerKey(owner, checklistId, itemId)
    const { text, status } = answerDrafts.use(key)
    useAnswerSeen(key, saved)
    if (status.sending) return null
    return (
        <>
            {text.trim() && (
                <div data-testid="checklist-item-answer-kept" className="mt-1 flex items-start gap-1 text-[11px] leading-4 text-gray-400">
                    <p className="flex-1 min-w-0 whitespace-pre-wrap break-words select-text">Your unsent answer: {text}</p>
                    <button data-testid="checklist-item-answer-discard" onClick={() => setAnswer(key, { error: null, typedFor: null }, '')} className={LINE_BUTTON}>
                        Discard
                    </button>
                </div>
            )}
            <MaybeSent keyOf={key} />
        </>
    )
}
