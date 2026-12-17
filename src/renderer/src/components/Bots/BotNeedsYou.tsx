import React, { useState } from 'react'
import { Bot, Send } from 'lucide-react'
import { ITEM_WORK_LIMITS } from '../../../../shared/bots'
import { foldNeedsYou, type NeedsYouRow } from '../../utils/bots'

/**
 * Every bot's needs_you items, oldest question first: the question's first line, its quick replies and a box for an
 * answer in the person's own words. Five rows, then «Show N more» (Orca's needs-you fold). Answering goes the checklist
 * panel's way — main records it, moves the item back to working and wakes the bot with «[Item #n …] answered».
 */
export function BotNeedsYou({ rows }: { rows: readonly NeedsYouRow[] }): React.ReactElement | null {
    const [expanded, setExpanded] = useState(false)
    if (rows.length === 0) return null
    const { visible, hidden } = foldNeedsYou(rows, expanded)
    return (
        <section data-bots-needs-you className="space-y-1.5">
            <h2 className="flex items-center gap-2 text-[11px] uppercase tracking-wider text-amber-300/90">
                Needs you <span className="text-gray-500 normal-case tracking-normal">{rows.length}</span>
            </h2>
            {visible.map((row) => <NeedRow key={row.key} row={row} />)}
            {hidden > 0 && (
                <button
                    type="button"
                    data-bots-needs-more
                    onClick={() => setExpanded(true)}
                    className="h-6 px-2 rounded text-[11px] text-gray-400 hover:bg-white/10 hover:text-gray-200"
                >
                    Show {hidden} more
                </button>
            )}
            {expanded && foldNeedsYou(rows, false).hidden > 0 && (
                <button
                    type="button"
                    data-bots-needs-less
                    onClick={() => setExpanded(false)}
                    className="h-6 px-2 rounded text-[11px] text-gray-400 hover:bg-white/10 hover:text-gray-200"
                >
                    Show fewer
                </button>
            )}
        </section>
    )
}

function NeedRow({ row }: { row: NeedsYouRow }): React.ReactElement {
    const [text, setText] = useState('')
    const [sending, setSending] = useState(false)
    const [error, setError] = useState<string | null>(null)

    const answer = async (words: string): Promise<void> => {
        if (sending || !words.trim()) return
        setSending(true)
        setError(null)
        const result = await window.api.answerChecklistItem(row.checklistId, row.itemId, words.trim(), row.askId)
        setSending(false)
        if (result.ok) setText('')
        else setError(result.message)
    }

    const keys = (event: React.KeyboardEvent<HTMLInputElement>): void => {
        if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            event.preventDefault()
            void answer(text)
        }
    }

    return (
        <div data-bots-need={row.key} data-bot={row.bot} className="rounded-[7px] border border-amber-400/45 bg-amber-400/[0.05] px-2.5 py-2">
            <div className="flex items-center gap-1.5 text-[11px] text-gray-400 min-w-0">
                <Bot size={12} className="shrink-0 text-amber-300" />
                <span className="shrink-0 text-gray-200" data-bots-need-bot>{row.bot}</span>
                <span className="truncate min-w-0" title={`${row.checklistTitle} › #${row.n} ${row.text}`}>
                    {row.checklistTitle} › #{row.n} {row.text}
                </span>
            </div>
            <p data-bots-need-question className="mt-1 truncate text-xs text-amber-100" title={row.question}>{row.question || 'A question without words'}</p>
            <div className="mt-1.5 flex flex-wrap items-center gap-1">
                {row.replies.map((reply) => (
                    <button
                        key={reply}
                        type="button"
                        data-bots-need-reply={reply}
                        disabled={sending}
                        onClick={() => void answer(reply)}
                        className="h-6 rounded border border-amber-400/40 px-2 text-[11px] text-amber-100 hover:bg-amber-500/20 disabled:opacity-40"
                    >
                        {reply}
                    </button>
                ))}
                <div className="flex flex-1 min-w-[160px] items-center gap-1">
                    <input
                        data-bots-need-input
                        value={text}
                        onChange={(event) => { setText(event.target.value); setError(null) }}
                        onKeyDown={keys}
                        maxLength={ITEM_WORK_LIMITS.answer}
                        placeholder="Answer in your own words…"
                        aria-label={`Answer ${row.bot}`}
                        className="flex-1 min-w-0 h-6 rounded bg-black/30 px-1.5 text-[11px] text-gray-200 placeholder:text-gray-500 outline-none focus:ring-1 focus:ring-amber-400/50"
                    />
                    <button
                        type="button"
                        data-bots-need-send
                        disabled={sending || !text.trim()}
                        onClick={() => void answer(text)}
                        className="shrink-0 p-1 rounded text-amber-200 hover:bg-white/10 disabled:opacity-40 disabled:hover:bg-transparent"
                        title="Send answer (Enter)"
                        aria-label="Send answer"
                    >
                        <Send size={12} />
                    </button>
                </div>
            </div>
            {error && <p className="mt-1 text-[10px] text-red-300">{error}</p>}
        </div>
    )
}
