import React, { useState } from 'react'
import clsx from 'clsx'
import { formatAgo } from '../../utils/board'
import { YOUR_TURN_ROWS_SHOWN, type WorkTurn } from '../../utils/work'
import { isLinkAllowed } from '../../utils/terminalLinks'
import { markYourTurnDone } from '../../hooks/useYourTurn'
import { BotFace } from '../BotFace'
import { InboxKeptReply, InboxReplyBox, replyDrafts, replyNeedsLook } from '../Inbox/InboxReply'
import { Button } from '../ui'
import { BoardStatusIcon, type BoardCardModel } from './BoardCard'
import { Capped, goes, Section, useCardWords, useWork } from './WorkRows'

interface Row {
    turn: WorkTurn
    card: BoardCardModel
    kept?: boolean
    closed?: boolean
}

// A reply above can finish sending while the keyboard is on this row, changing its key.
function keepButtonFocus(row: HTMLDivElement | null) {
    if (!row) return
    return () => {
        const button = document.activeElement
        const list = row.parentElement
        if (!list || !button || !row.contains(button)) return
        const selector = ['[data-work-turn-done]', '[data-work-turn-reply]', '[data-work-turn-open]',
            '[data-work-turn-page]', '[data-testid="inbox-reply-kept"]'].find(one => button.matches(one))
        if (!selector) return
        const key = CSS.escape(row.dataset.workTurnKey!)
        queueMicrotask(() => {
            if (document.activeElement === document.body) {
                list.querySelector<HTMLButtonElement>(`[data-work-turn-key="${key}"] ${selector}`)?.focus()
            }
        })
    }
}

function TurnRow({ turn, card, kept, closed, now, linkSchemes, replying, toggle }: Row & {
    now: number; linkSchemes: readonly string[]; replying: boolean; toggle: (open: boolean) => void
}): React.ReactElement {
    const { display, onOpen, peekId } = useWork()
    const close = (): void => {
        toggle(false)
        requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(`[data-work-turn-reply="${CSS.escape(turn.key)}"]`)?.focus())
    }
    const requestId = turn.kind === 'request' ? turn.requestId : `work:${turn.key}`
    const { text, isSaid, reading } = useCardWords(card, !kept && turn.kind === 'finished')
    const isUnread = turn.kind === 'finished' && reading
    const isHidden = card.lineKind === 'line' && (!display.lastLine || ((card.chat || card.agent || card.bot) && !isSaid))
    const words = kept || isUnread || isHidden ? '' : text
    const url = turn.kind === 'request' && turn.url && isLinkAllowed(turn.url, linkSchemes) ? turn.url : null
    const done = turn.kind === 'request' ? () => void window.api.markInboxRead(turn.requestId)
        : turn.kind === 'finished' ? () => markYourTurnDone(turn.id, turn.at)
        : null
    const disabledReason = closed ? 'This session is closed' : card.exited ? 'The shell in this session has exited.'
        : !card.chat ? 'No agent in this session to read a reply — answer in its terminal' : null
    const canReply = kept || replying || (done && !disabledReason)
    const accepted = (): void => {
        if (turn.kind === 'request' && card.turnEndedAt !== undefined && card.turnEndedAt <= turn.at) markYourTurnDone(turn.id, card.turnEndedAt)
        if (!kept || turn.kind === 'finished') done?.()
        toggle(false)
    }
    return (
        <div ref={keepButtonFocus} data-work-turn-key={turn.key} data-work-turn={turn.id} data-turn-kind={turn.kind} className={clsx('rounded-[7px] hover:bg-white/[0.045]', peekId === turn.id && 'bg-ds-selected')}>
            <div className="flex min-h-14 items-center gap-3 px-3">
                {card.bot ? <BotFace bot={card.bot} size={20} /> : <BoardStatusIcon state={turn.kind === 'request' ? 'waiting' : turn.kind === 'error' ? 'error' : 'done'} size={14} />}
                <button type="button" data-work-turn-open={turn.id} disabled={closed} onClick={event => onOpen(turn.id, goes(event))} title="Click to open it beside the list" className="ds-focus min-w-0 flex-1 rounded py-2 text-left">
                    <span className="flex items-baseline gap-2">
                        <span className="truncate text-ds-label font-medium text-ds-ink">{card.name}</span>
                        {card.leadName && <span className="min-w-0 truncate text-ds-ink-2">{card.leadName}</span>}
                    </span>
                    <span className={clsx('line-clamp-2 break-words', turn.kind === 'error' ? 'text-ds-danger' : 'text-gray-300')} data-work-turn-text>{turn.kind === 'request' ? turn.text : words}</span>
                </button>
                {url && <Button data-work-turn-page onClick={() => void window.api.openExternal(url)}>Open page</Button>}
                {canReply
                    ? <Button data-work-turn-reply={turn.key} aria-expanded={replying} onClick={() => toggle(!replying)}>Reply</Button>
                    : !url && <Button data-work-turn-reply onClick={() => onOpen(turn.id, false)}>Open</Button>}
                {!kept && done && <Button data-work-turn-done disabled={isUnread} onClick={() => { done(); toggle(false) }}>Done</Button>}
                <span className="w-8 shrink-0 text-right tabular-nums text-gray-500">{formatAgo(turn.at, now)}</span>
            </div>
            {turn.kind !== 'error' && (replying
                ? <InboxReplyBox requestId={requestId} sessionId={turn.id} conversationId={card.conversationId} work={{ turn, card }}
                    disabledReason={disabledReason} onAccepted={accepted} onClose={close} />
                : <InboxKeptReply requestId={requestId} onOpen={() => toggle(true)} />)}
        </div>
    )
}

/** What waits on the person with no question menu on screen: requests, turns that ended unseen, failed turns. */
export function YourTurn({ turns, cards, now, linkSchemes, matches }: { matches?: (id: string) => boolean; turns: readonly WorkTurn[]; cards: ReadonlyMap<string, BoardCardModel>; now: number; linkSchemes: readonly string[] }): React.ReactElement | null {
    const drafts = replyDrafts.useAll()
    const [open, setOpen] = useState<ReadonlyMap<string, Row>>(new Map())
    const [order, setOrder] = useState<string[]>([])
    const rows = new Map<string, Row>()
    for (const turn of turns) {
        const card = cards.get(turn.id)
        if (card) rows.set(turn.key, { turn, card })
    }
    const retain = ({ turn, card }: Row): void => {
        if (rows.has(turn.key)) return
        const current = cards.get(turn.id)
        rows.set(turn.key, { turn, card: current ?? { ...card, chat: false }, kept: true, closed: !current })
    }
    for (const draft of drafts.values()) {
        const work = draft.context?.work
        if (work && (!matches || matches(work.turn.id)) && (draft.text || draft.status.state === 'sending' || replyNeedsLook(draft))) retain(work)
    }
    for (const row of open.values()) retain(row)
    if (!rows.size) return null
    const items = [...rows.values()].filter(row => !open.has(row.turn.key))
    let limit = Math.max(YOUR_TURN_ROWS_SHOWN, open.size + 1)
    order.forEach((key, index) => {
        const row = rows.get(key)
        if (!row || !open.has(key)) return
        items.splice(index, 0, row)
        limit = Math.max(limit, index + 1)
    })
    // A row crossing an editor must not move that editor's DOM node during IME composition.
    let openBefore = 0
    const positioned = items.map(row => {
        const { turn, card } = row
        if (open.has(turn.key)) {
            openBefore++
            return { row, key: turn.key }
        }
        const key = `${turn.key}:${turn.at}:${card.conversationId ?? ''}`
        return { row, key: openBefore ? `${openBefore}:${key}` : key }
    })
    const toggle = (row: Row, show: boolean): void => {
        if (show) setOrder(items.map(item => item.turn.key))
        setOpen(previous => {
            const next = new Map(previous)
            if (show) next.set(row.turn.key, row)
            else next.delete(row.turn.key)
            return next
        })
    }
    return (
        <Section name="your-turn" title="Your turn" count={items.length}>
            <Capped items={positioned} limit={limit} name="your-turn">
                {({ row, key }) => <TurnRow key={key} {...row} now={now} linkSchemes={linkSchemes}
                    replying={open.has(row.turn.key)} toggle={show => toggle(row, show)} />}
            </Capped>
        </Section>
    )
}
