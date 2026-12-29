import { useMemo } from 'react'
import { CornerUpLeft, X } from 'lucide-react'
import { splitReply, type FileComment, type ReplyTo } from '../../../../shared/replyTo'
import { Button } from '../ui'
import { useChatActions } from './chatContext'
import { clockTime } from './chatLib'

const oneLine = (quote: string): string => quote.replace(/\s+/g, ' ').trim()
const placeOf = ({ path, section }: FileComment): string => [path.split('/').pop(), section].filter(Boolean).join(' · ')

function QuoteCard({ kind, who, title, quote, onRemove }: { kind: 'reply' | 'comment'; who: string; title: string; quote: string; onRemove: () => void }) {
    return (
        <div className="chat-reply-card" data-testid={`chat-${kind}-card`}>
            <div className="chat-reply-text" title={title}>
                <span className="chat-reply-who">
                    <CornerUpLeft size={12} aria-hidden="true" /> {who}
                </span>
                <span className="chat-reply-words">{oneLine(quote)}</span>
            </div>
            <Button iconOnly className="chat-reply-remove" data-testid={`chat-${kind}-remove`} title="Take the quote off" aria-label="Take the quote off" onPointerDown={(event) => event.preventDefault()} onClick={onRemove}>
                <X />
            </Button>
        </div>
    )
}

export function ReplyCard({ reply, agentName, onRemove }: { reply: ReplyTo; agentName: string; onRemove: () => void }) {
    const who = reply.target === 'user' ? 'your message' : agentName
    return <QuoteCard kind="reply" who={`Reply to ${who}${reply.at ? ` · ${clockTime(reply.at)}` : ''}`} title={reply.quote} quote={reply.quote} onRemove={onRemove} />
}

export function CommentCard({ comment, onRemove }: { comment: FileComment; onRemove: () => void }) {
    return <QuoteCard kind="comment" who={placeOf(comment)} title={`${comment.path}\n\n${comment.quote}`} quote={comment.quote} onRemove={onRemove} />
}

export function ReplyQuote({ reply }: { reply: ReplyTo }) {
    const replies = useChatActions()?.replies
    const mine = reply.target === 'user'
    return (
        <button type="button" className="chat-reply-quote" data-testid="chat-reply-quote" title={mine ? 'Go to your message' : 'Go to this answer'} onClick={() => replies?.show(reply)}>
            <span className="chat-reply-who">
                {mine ? 'You' : replies?.agentName ?? 'The agent'}
                {reply.at && ` · ${clockTime(reply.at)}`}
            </span>
            <span className="chat-reply-words">{oneLine(reply.quote)}</span>
        </button>
    )
}

export function CommentQuote({ comment }: { comment: FileComment }) {
    const actions = useChatActions()
    return (
        <button type="button" className="chat-reply-quote" data-testid="chat-comment-quote" title={comment.path} disabled={!actions?.canOpenPaths} onClick={() => actions?.openPath(comment.path)}>
            <span className="chat-reply-who">{placeOf(comment)}</span>
            <span className="chat-reply-words">{oneLine(comment.quote)}</span>
        </button>
    )
}

/** A message on its way or waiting, as its bubble will read. */
export function MessageWords({ text }: { text: string }) {
    const { reply, comment, words } = useMemo(() => splitReply(text), [text])
    return (
        <>
            {reply && <ReplyQuote reply={reply} />}
            {comment && <CommentQuote comment={comment} />}
            {words}
        </>
    )
}
