import React from 'react'
import { Send } from 'lucide-react'
import type { ChecklistItemAsk } from '../../../../shared/types'
import { ITEM_WORK_LIMITS } from '../../../../shared/bots'
import { keptDrafts } from '../../utils/keptDrafts'

type Answered = { ok: true } | { ok: false; message: string }
interface AnswerStatus {
    sending: boolean
    error: string | null
}
const IDLE: AnswerStatus = { sending: false, error: null }
const SENDING: AnswerStatus = { sending: true, error: null }
/** by question: closing the list it is in does not lose the answer being written */
const answers = keptDrafts<AnswerStatus>(IDLE)

interface ItemAskBoxProps {
    checklistId: string
    itemId: string
    ask: ChecklistItemAsk
    askedBy?: string
    /** Where the answer goes; this Mac's checklist when not given (a bot on another Mac answers on that Mac). */
    onAnswer?: (text: string) => Promise<Answered>
    /** The question is not here whole yet: nobody answers one they have read half of. */
    reading?: boolean
}

/**
 * A needs_you item's question: the words, a button per quick reply, and a box for an answer in
 * the user's own words. Answering sends it to main, which moves the item back to working.
 */
export function ItemAskBox({ checklistId, itemId, ask, askedBy, onAnswer, reading = false }: ItemAskBoxProps) {
    const question = `${checklistId}/${itemId}/${ask.id ?? ask.at}`
    const { text, status } = answers.use(question)
    const { sending, error } = status

    const deliver = (words: string): Promise<Answered> =>
        (onAnswer ? onAnswer(words.trim()) : window.api.answerChecklistItem(checklistId, itemId, words.trim(), ask.id)).catch((): Answered => ({ ok: false, message: 'Could not send the answer.' }))
    const statusAfter = (result: Answered): AnswerStatus => (result.ok ? IDLE : { sending: false, error: result.message })
    const busy = (): boolean => reading || answers.get(question).status.sending
    const answer = async (): Promise<void> => {
        if (busy() || !text.trim()) return
        await answers.send(question, SENDING, deliver, (result) => ({ status: statusAfter(result), back: !result.ok }))
    }
    /** A quick reply is not the words in the box: those stay. */
    const answerWith = async (reply: string): Promise<void> => {
        if (busy()) return
        answers.set(question, { status: SENDING })
        answers.set(question, { status: statusAfter(await deliver(reply)) })
    }

    const keys = (e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
        e.stopPropagation()
        if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            void answer()
        }
    }

    return (
        <div data-testid="checklist-item-ask" className="mt-1 rounded border border-amber-500/30 bg-amber-500/5 px-2 py-1.5">
            <p data-testid="checklist-item-ask-text" className="max-h-32 overflow-y-auto whitespace-pre-wrap break-words text-[11px] leading-4 text-amber-100">
                {ask.text}
            </p>
            {reading && <p data-testid="checklist-item-ask-reading" className="mt-0.5 text-[10px] text-gray-500">Reading the rest of the question…</p>}
            {askedBy && <p className="mt-0.5 text-[10px] text-gray-500">asked by {askedBy}</p>}
            {ask.replies.length > 0 && (
                <div className="flex flex-wrap gap-1 mt-1.5">
                    {ask.replies.map((reply) => (
                        <button
                            key={reply}
                            data-testid="checklist-item-reply"
                            disabled={sending || reading}
                            onClick={() => void answerWith(reply)}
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
                    onChange={(e) => answers.set(question, { text: e.target.value, status: sending ? SENDING : IDLE })}
                    onKeyDown={keys}
                    maxLength={ITEM_WORK_LIMITS.answer}
                    placeholder="Answer in your own words…"
                    className="flex-1 min-w-0 resize-none rounded bg-black/30 px-1.5 py-0.5 text-[11px] text-gray-200 placeholder:text-gray-500 outline-none focus:ring-1 focus:ring-amber-400/50"
                />
                <button
                    data-testid="checklist-item-answer-send"
                    disabled={sending || reading || !text.trim()}
                    onClick={() => void answer()}
                    className="shrink-0 p-1 rounded text-amber-200 hover:bg-white/10 disabled:opacity-40 disabled:hover:bg-transparent"
                    title="Send answer (Enter)"
                    aria-label="Send answer"
                >
                    <Send size={11} />
                </button>
            </div>
            {error && <p className="mt-1 text-[10px] text-red-300">{error}</p>}
        </div>
    )
}
