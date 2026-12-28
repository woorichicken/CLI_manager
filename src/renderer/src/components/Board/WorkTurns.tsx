import React, { useRef, useState } from 'react'
import clsx from 'clsx'
import { formatAgo } from '../../utils/board'
import { YOUR_TURN_ROWS_SHOWN, type WorkTurn } from '../../utils/work'
import { isLinkAllowed } from '../../utils/terminalLinks'
import { markYourTurnDone } from '../../hooks/useYourTurn'
import { BotFace } from '../BotFace'
import { InboxKeptReply, InboxReplyBox } from '../Inbox/InboxReply'
import { Button } from '../ui'
import { BoardStatusIcon, type BoardCardModel } from './BoardCard'
import { Capped, goes, Section, useCardWords, useWork } from './WorkRows'

function TurnRow({ turn, card, now, linkSchemes }: { turn: WorkTurn; card: BoardCardModel; now: number; linkSchemes: readonly string[] }): React.ReactElement {
    const { display, onOpen, peekId } = useWork()
    const [replying, setReplying] = useState(false)
    const reply = useRef<HTMLButtonElement>(null)
    const requestId = turn.kind === 'request' ? turn.requestId : `work:${turn.key}:${turn.at}:${card.conversationId ?? ''}`
    const { text, isSaid, reading } = useCardWords(card, turn.kind === 'finished')
    const isUnread = turn.kind === 'finished' && reading
    const isHidden = card.lineKind === 'line' && (!display.lastLine || ((card.chat || card.agent || card.bot) && !isSaid))
    const words = isUnread || isHidden ? '' : text
    const url = turn.kind === 'request' && turn.url && isLinkAllowed(turn.url, linkSchemes) ? turn.url : null
    const done = turn.kind === 'request' ? () => void window.api.markInboxRead(turn.requestId)
        : turn.kind === 'finished' ? () => markYourTurnDone(turn.id, turn.at)
        : null
    const canReply = done && card.chat && !card.exited
    const accepted = (): void => {
        if (turn.kind === 'request' && card.turnEndedAt !== undefined && card.turnEndedAt <= turn.at) markYourTurnDone(turn.id, card.turnEndedAt)
        done?.()
    }
    return (
        <div data-work-turn={turn.id} data-turn-kind={turn.kind} className={clsx('rounded-[7px] hover:bg-white/[0.045]', peekId === turn.id && 'bg-ds-selected')}>
            <div className="flex min-h-14 items-center gap-3 px-3">
                {card.bot ? <BotFace bot={card.bot} size={20} /> : <BoardStatusIcon state={turn.kind === 'request' ? 'waiting' : turn.kind === 'error' ? 'error' : 'done'} size={14} />}
                <button type="button" data-work-turn-open={turn.id} onClick={event => onOpen(turn.id, goes(event))} title="Click to open it beside the list" className="ds-focus min-w-0 flex-1 rounded py-2 text-left">
                    <span className="flex items-baseline gap-2">
                        <span className="truncate text-ds-label font-medium text-ds-ink">{card.name}</span>
                        {card.leadName && <span className="min-w-0 truncate text-ds-ink-2">{card.leadName}</span>}
                    </span>
                    <span className={clsx('line-clamp-2 break-words', turn.kind === 'error' ? 'text-ds-danger' : 'text-gray-300')} data-work-turn-text>{turn.kind === 'request' ? turn.text : words}</span>
                </button>
                {url && <Button data-work-turn-page onClick={() => void window.api.openExternal(url)}>Open page</Button>}
                {canReply
                    ? <Button ref={reply} data-work-turn-reply aria-expanded={replying} onClick={() => setReplying(open => !open)}>Reply</Button>
                    : !url && <Button data-work-turn-reply onClick={() => onOpen(turn.id, false)}>Open</Button>}
                {done && <Button data-work-turn-done disabled={isUnread} onClick={done}>Done</Button>}
                <span className="w-8 shrink-0 text-right tabular-nums text-gray-500">{formatAgo(turn.at, now)}</span>
            </div>
            {canReply && (replying
                ? <InboxReplyBox requestId={requestId} sessionId={turn.id} onAccepted={accepted} onClose={() => { setReplying(false); reply.current?.focus() }} />
                : <InboxKeptReply requestId={requestId} onOpen={() => setReplying(true)} />)}
        </div>
    )
}

/** What waits on the person with no question menu on screen: requests, turns that ended unseen, failed turns. */
export function YourTurn({ turns, cards, now, linkSchemes }: { turns: readonly WorkTurn[]; cards: ReadonlyMap<string, BoardCardModel>; now: number; linkSchemes: readonly string[] }): React.ReactElement | null {
    if (turns.length === 0) return null
    return (
        <Section name="your-turn" title="Your turn" count={turns.length}>
            <Capped items={turns} limit={YOUR_TURN_ROWS_SHOWN} name="your-turn">
                {turn => {
                    const card = cards.get(turn.id)
                    return card ? <TurnRow key={`${turn.key}:${turn.at}:${card.conversationId ?? ''}`} turn={turn} card={card} now={now} linkSchemes={linkSchemes} /> : null
                }}
            </Capped>
        </Section>
    )
}
