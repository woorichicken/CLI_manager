import React, { useEffect } from 'react'
import { Reply, Send } from 'lucide-react'
import clsx from 'clsx'
import type { BoardCardModel } from '../Board/BoardCard'
import type { WorkTurn } from '../../utils/work'
import { DRAFT_TARGET_CHANGED, type ChatSendResult } from '../../../../shared/conversation'
import { keptDrafts, type KeptDraft } from '../../utils/keptDrafts'

type ReplyState =
    | { state: 'idle' }
    | { state: 'sending' }
    /** `check`: it may have gone, or goes with one key pressed there */
    | { state: 'sent' | 'queued' | 'rejected' | 'check'; message: string; retry?: string | null }

interface ReplyContext {
    sessionId: string
    origin: Promise<{ target?: string | null; changed: boolean }>
    work?: { turn: WorkTurn; card: BoardCardModel }
}

async function readOrigin(sessionId: string, conversationId?: string) {
    const read = () => window.api.getConversation(sessionId, 1).catch(() => null)
    const snapshot = await read() ?? (conversationId ? await read() : null)
    return {
        target: snapshot?.draftTarget,
        changed: !!conversationId && !!snapshot?.conversationId && snapshot.conversationId !== conversationId
    }
}

const IDLE: ReplyState = { state: 'idle' }
/** by request: closing the box, the popover or the row loses neither the words nor that they did not go */
export const replyDrafts = keptDrafts<ReplyState, ReplyContext>(IDLE)
/** Words that did not go, or a send that may not have: their request says so, and the bell. */
export const replyNeedsLook = (draft: KeptDraft<ReplyState, ReplyContext> | undefined): boolean =>
    draft !== undefined && (draft.status.state === 'check' || (draft.status.state === 'rejected' && draft.text.trim() !== ''))

const SENT_MESSAGE = 'Sent'
const QUEUED_MESSAGE = 'Queued — it goes in when the agent finishes its turn'

/**
 * The row's Reply button (report 5f9002d5). `disabledReason` set: the session is closed or runs no
 * agent, so there is nothing that would read the reply — the button stays, greyed, and says why.
 */
export function InboxReplyToggle({ open, disabledReason, onToggle }: { open: boolean; disabledReason: string | null; onToggle: () => void }) {
    const handleClick = (e: React.MouseEvent): void => {
        // The row behind it opens the session; this only opens the reply box.
        e.stopPropagation()
        if (!disabledReason) onToggle()
    }
    return (
        <button
            data-testid="inbox-reply-toggle"
            data-open={open ? 'true' : 'false'}
            onClick={handleClick}
            // Enter/Space click it natively and must not also reach the row (which opens the session);
            // Esc goes on to the popover, which closes.
            onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') e.stopPropagation()
            }}
            disabled={Boolean(disabledReason)}
            className={clsx(
                'shrink-0 -my-0.5 p-0.5 rounded text-gray-500 hover:bg-white/10 hover:text-blue-300 disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-gray-500',
                open && 'text-blue-300 bg-white/10'
            )}
            title={disabledReason ?? 'Reply\nSends your answer to this session, as the Chat view does. The request stays unread.'}
            aria-label="Reply"
        >
            <Reply size={12} />
        </button>
    )
}

/** Under a request whose reply box is closed: the reply still there, or that it did not go. */
export function InboxKeptReply({ requestId, onOpen }: { requestId: string; onOpen: (() => void) | null }) {
    const draft = replyDrafts.use(requestId)
    const { text, status } = draft
    if (status.state === 'sending' || !(text.trim() || replyNeedsLook(draft))) return null
    return (
        <button
            data-testid="inbox-reply-kept"
            data-state={status.state}
            onClick={onOpen ?? undefined}
            disabled={!onOpen}
            title={text || undefined}
            className={clsx('block max-w-full truncate px-3 pb-2 pl-8 text-left text-[11px] enabled:hover:underline', status.state === 'rejected' ? 'text-red-300' : status.state === 'check' ? 'text-amber-300' : 'text-gray-400')}
        >
            {status.state === 'rejected' ? `Reply not sent — ${status.message}` : status.state === 'check' ? `Check whether your reply went — ${status.message}` : `Unsent reply: ${text}`}
        </button>
    )
}

interface ReplyBoxProps {
    requestId: string
    sessionId: string
    conversationId?: string
    work?: ReplyContext['work']
    disabledReason?: string | null
    onClose: () => void
    onAccepted?: () => void
}

/**
 * The reply box under a request: the text goes to the session through the Chat view's send, so the
 * same rules hold — a question on the agent's screen or text left in its input box refuses it, a
 * working agent gets it when its turn ends, and the session gets no AI mark. Replying does not read
 * the request: only the check or Mark all read does (b165acc4).
 */
export function InboxReplyBox({ requestId, sessionId, conversationId, work, disabledReason, onClose, onAccepted }: ReplyBoxProps) {
    const { text, status } = replyDrafts.use(requestId)
    const edit = (text: string): void => {
        const draft = replyDrafts.get(requestId)
        const context = text && draft.text && draft.context
            ? { ...draft.context, work: work ?? draft.context.work }
            : text ? { sessionId, origin: readOrigin(sessionId, conversationId), work } : undefined
        replyDrafts.set(requestId, { text, context, status: draft.status.state === 'sending' ? draft.status : IDLE })
    }
    // what became of a send was read here; words that did not go stay, with why
    useEffect(() => () => {
        const { text: left, status: { state } } = replyDrafts.get(requestId)
        if (state === 'sent' || state === 'queued' || (state === 'check' && !left.trim())) replyDrafts.set(requestId, { status: IDLE })
    }, [requestId])
    const sending = status.state === 'sending'

    const send = async (): Promise<void> => {
        const draft = replyDrafts.get(requestId)
        const context = draft.context
        if (disabledReason || draft.status.state === 'sending' || !draft.text.trim() || context?.sessionId !== sessionId) return
        const retry = draft.status.state === 'rejected' ? draft.status.retry : undefined
        const origin = retry === undefined ? context.origin : Promise.resolve({ target: retry, changed: false })
        if (retry !== undefined) replyDrafts.set(requestId, { context: { ...context, origin } })
        const result = await replyDrafts.send<ChatSendResult>(
            requestId,
            { state: 'sending' },
            async (words) => {
                const { target, changed } = await origin
                if (changed) return { status: 'rejected', reason: 'conversation_changed', currentTarget: target ?? null, message: DRAFT_TARGET_CHANGED }
                return window.api.sendChatMessage(sessionId, words, target === undefined ? undefined : { draftTarget: target }).catch(() => ({
                    status: 'rejected' as const, reason: 'not_running' as const, message: 'Could not reach the session.'
                }))
            },
            (result) => {
                // the person answers the question (or clears the box there) and sends again
                if (result.status === 'rejected') {
                    const retry = result.reason === 'conversation_changed' && !replyDrafts.get(requestId).text ? result.currentTarget : undefined
                    return { status: { state: result.reason === 'not_submitted' ? 'check' : 'rejected', message: result.message, retry }, back: true }
                }
                if (result.status === 'queued') return { status: { state: 'queued', message: result.notice ?? QUEUED_MESSAGE }, back: false }
                return { status: result.notice ? { state: 'check', message: result.notice } : { state: 'sent', message: SENT_MESSAGE }, back: false }
            }
        )
        if (result.status === 'queued' || (result.status === 'sent' && !result.notice)) onAccepted?.()
    }

    const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
        // A key that ends a Korean/Japanese composition belongs to the IME: it neither sends nor closes.
        const composing = e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229
        if (e.key === 'Escape') {
            // The popover closes on Esc from the document; the first Esc closes only this box.
            e.stopPropagation()
            if (!composing) onClose()
            return
        }
        // Enter sends, Shift+Enter is a new line.
        if (e.key === 'Enter' && !e.shiftKey && !composing) {
            e.preventDefault()
            if (!e.repeat) void send()
        }
    }

    return (
        <div data-testid="inbox-reply" className="px-3 pb-2 pl-8">
            <div className="flex items-end gap-1.5">
                <textarea
                    data-testid="inbox-reply-input"
                    autoFocus
                    readOnly={!!onAccepted && sending}
                    rows={2}
                    value={text}
                    onChange={e => edit(e.target.value)}
                    onKeyDown={handleKeyDown}
                    placeholder="Reply to this session…"
                    className="flex-1 min-w-0 resize-none rounded border border-white/15 bg-black/30 px-2 py-1 text-xs text-gray-200 placeholder:text-gray-500 outline-none focus:border-blue-500/70"
                />
                <button
                    data-testid="inbox-reply-send"
                    onClick={() => void send()}
                    disabled={!!disabledReason || sending || !text.trim()}
                    className="shrink-0 p-1.5 rounded text-blue-300 hover:bg-white/10 disabled:opacity-40 disabled:hover:bg-transparent"
                    title={disabledReason ?? 'Send (Enter)'}
                    aria-label="Send reply"
                >
                    <Send size={12} />
                </button>
            </div>
            <p
                data-testid="inbox-reply-status"
                data-state={status.state}
                role="status"
                className={clsx(
                    'mt-1 text-[10px]',
                    status.state === 'rejected' ? 'text-red-300' : status.state === 'check' ? 'text-amber-300' : status.state === 'idle' || status.state === 'sending' ? 'text-gray-500' : 'text-green-300'
                )}
            >
                {status.state === 'idle'
                    ? disabledReason ?? 'Enter to send · Shift+Enter for a new line · Esc to close'
                    : status.state === 'sending'
                        ? 'Sending…'
                        : status.message}
            </p>
        </div>
    )
}
