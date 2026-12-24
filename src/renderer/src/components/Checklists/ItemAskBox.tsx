import React, { useRef, useState } from 'react'
import { Send } from 'lucide-react'
import type { ChecklistItemAsk } from '../../../../shared/types'
import { ITEM_WORK_LIMITS } from '../../../../shared/bots'

interface ItemAskBoxProps {
    checklistId: string
    itemId: string
    ask: ChecklistItemAsk
    askedBy?: string
    /** Where the answer goes; this Mac's checklist when not given (a bot on another Mac answers on that Mac). */
    onAnswer?: (text: string) => Promise<{ ok: true } | { ok: false; message: string }>
    /** The question is not here whole yet: nobody answers one they have read half of. */
    reading?: boolean
}

/**
 * A needs_you item's question: the words, a button per quick reply, and a box for an answer in
 * the user's own words. Answering sends it to main, which moves the item back to working.
 */
export function ItemAskBox({ checklistId, itemId, ask, askedBy, onAnswer, reading = false }: ItemAskBoxProps) {
    const [text, setText] = useState('')
    const [sending, setSending] = useState(false)
    const [error, setError] = useState<string | null>(null)
    // the question the words in the box were begun for
    const typedFor = useRef(ask.id)

    const answer = async (words: string): Promise<void> => {
        if (sending || reading || !words.trim()) return
        setSending(true)
        const result = onAnswer ? await onAnswer(words.trim()) : await window.api.answerChecklistItem(checklistId, itemId, words.trim(), ask.id)
        setSending(false)
        if (result.ok) setText('')
        else setError(result.message)
    }

    const answerTyped = (): void => {
        if (text.trim() && typedFor.current !== ask.id) {
            typedFor.current = ask.id
            setError('The question changed while you were typing — send again to answer this one.')
            return
        }
        void answer(text)
    }

    const keys = (e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
        e.stopPropagation()
        if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            // a key held down is one press: it does not also answer the question it was just told about
            if (!e.repeat) answerTyped()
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
                            onClick={() => void answer(reply)}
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
                    onChange={(e) => {
                        if (!text) typedFor.current = ask.id
                        setText(e.target.value)
                        setError(null)
                    }}
                    onKeyDown={keys}
                    maxLength={ITEM_WORK_LIMITS.answer}
                    placeholder="Answer in your own words…"
                    className="flex-1 min-w-0 resize-none rounded bg-black/30 px-1.5 py-0.5 text-[11px] text-gray-200 placeholder:text-gray-500 outline-none focus:ring-1 focus:ring-amber-400/50"
                />
                <button
                    data-testid="checklist-item-answer-send"
                    disabled={sending || reading || !text.trim()}
                    onClick={(e) => {
                        // nor does the second click of a double-click
                        if (e.detail < 2) answerTyped()
                    }}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter' && e.repeat) e.preventDefault()
                    }}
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
