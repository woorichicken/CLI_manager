import React from 'react'
import clsx from 'clsx'
import { formatAgo } from '../../utils/board'
import { YOUR_TURN_ROWS_SHOWN, type WorkTurn } from '../../utils/work'
import { isLinkAllowed } from '../../utils/terminalLinks'
import { markYourTurnDone } from '../../hooks/useYourTurn'
import { BotFace } from '../BotFace'
import { Button } from '../ui'
import { BoardStatusIcon, type BoardCardModel } from './BoardCard'
import { Capped, goes, Section, useCardWords, useWork } from './WorkRows'

function TurnRow({ turn, card, now, linkSchemes }: { turn: WorkTurn; card: BoardCardModel; now: number; linkSchemes: readonly string[] }): React.ReactElement {
    const { display, onShow } = useWork()
    const { text, isSaid, reading } = useCardWords(card)
    // Done closes what the row says: nothing of an earlier turn stands here, and Done waits for this one's words
    const isUnread = turn.kind === 'finished' && reading
    const isHidden = card.lineKind === 'line' && (!display.lastLine || (card.chat && !isSaid))
    const words = isUnread || isHidden ? '' : text
    const url = turn.kind === 'request' && turn.url && isLinkAllowed(turn.url, linkSchemes) ? turn.url : null
    const done = turn.kind === 'request' ? () => void window.api.markInboxRead(turn.requestId)
        : turn.kind === 'finished' ? () => markYourTurnDone(turn.id, turn.at)
        : null
    return (
        <div data-work-turn={turn.id} data-turn-kind={turn.kind} className="flex min-h-14 items-center gap-3 rounded-[7px] px-3 hover:bg-white/[0.045]">
            {card.bot ? <BotFace bot={card.bot} size={20} /> : <BoardStatusIcon state={turn.kind === 'request' ? 'waiting' : turn.kind === 'error' ? 'error' : 'done'} size={14} />}
            <button type="button" data-work-turn-open={turn.id} onClick={event => onShow(turn.id, goes(event))} title="Click to open it beside the list" className="ds-focus min-w-0 flex-1 rounded py-2 text-left">
                <span className="flex items-baseline gap-2">
                    <span className="truncate text-ds-label font-medium text-ds-ink">{card.name}</span>
                    {card.leadName && <span className="min-w-0 truncate text-ds-ink-2">{card.leadName}</span>}
                </span>
                <span className={clsx('line-clamp-2 break-words', turn.kind === 'error' ? 'text-ds-danger' : 'text-gray-300')} data-work-turn-text>{turn.kind === 'request' ? turn.text : words}</span>
            </button>
            {url && <Button data-work-turn-page onClick={() => void window.api.openExternal(url)}>Open page</Button>}
            {!url && <Button data-work-turn-reply onClick={() => onShow(turn.id, false)}>{turn.kind === 'error' ? 'Open' : 'Reply'}</Button>}
            {done && <Button data-work-turn-done disabled={isUnread} onClick={done}>Done</Button>}
            <span className="w-8 shrink-0 text-right tabular-nums text-gray-500">{formatAgo(turn.at, now)}</span>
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
                    return card ? <TurnRow key={turn.key} turn={turn} card={card} now={now} linkSchemes={linkSchemes} /> : null
                }}
            </Capped>
        </Section>
    )
}
