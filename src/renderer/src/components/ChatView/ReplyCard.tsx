import { useMemo } from 'react'
import { CornerUpLeft, X } from 'lucide-react'
import { splitReply, type ReplyTo } from '../../../../shared/replyTo'
import { useChatActions } from './chatContext'
import { clockTime } from './chatLib'

const oneLine = (quote: string): string => quote.replace(/\s+/g, ' ').trim()

/** Over the message box: the answer the next message replies to. */
export function ReplyCard({ reply, agentName, onRemove }: { reply: ReplyTo; agentName: string; onRemove: () => void }) {
    return (
        <div className="chat-reply-card" data-testid="chat-reply-card">
            <div className="chat-reply-text" title={reply.quote}>
                <span className="chat-reply-who">
                    <CornerUpLeft size={12} aria-hidden="true" /> Reply to {agentName}
                    {reply.at && ` · ${clockTime(reply.at)}`}
                </span>
                <span className="chat-reply-words">{oneLine(reply.quote)}</span>
            </div>
            <button type="button" className="chat-reply-remove" data-testid="chat-reply-remove" title="Take the quote off" aria-label="Take the quote off" onPointerDown={(event) => event.preventDefault()} onClick={onRemove}>
                <X size={14} />
            </button>
        </div>
    )
}

/** In the person's bubble, over their words: the answer it replies to, and the way to it. */
export function ReplyQuote({ reply }: { reply: ReplyTo }) {
    const answers = useChatActions()?.answers
    return (
        <button type="button" className="chat-reply-quote" data-testid="chat-reply-quote" title="Go to this answer" onClick={() => answers?.show(reply)}>
            <span className="chat-reply-who">
                {answers?.agentName ?? 'The agent'}
                {reply.at && ` · ${clockTime(reply.at)}`}
            </span>
            <span className="chat-reply-words">{oneLine(reply.quote)}</span>
        </button>
    )
}

/** A message on its way or waiting, as its bubble will read. */
export function MessageWords({ text }: { text: string }) {
    const { reply, words } = useMemo(() => splitReply(text), [text])
    return (
        <>
            {reply && <ReplyQuote reply={reply} />}
            {words}
        </>
    )
}
