import React from 'react'
import clsx from 'clsx'
import { Flag, MessageSquare } from 'lucide-react'
import { countStates } from '../../utils/board'
import { flatten, type Branch } from '../../utils/workViews'
import { BotFace } from '../BotFace'
import { RemoteHostMark } from '../RemoteHostMark'
import { BoardStatusIcon, EXITED_LABEL } from './BoardCard'
import { BotRow, Extras, Matched, Pinnable, Words, cardAttributes, goes, rowTitle, useWork } from './WorkRows'
import { TurnRow, type Row } from './WorkTurns'
import type { ViewModel } from './WorkViews'

export function TurnCounts({ rows, model }: { rows: Branch[]; model: ViewModel }) {
    const { display } = useWork()
    if (!display.counts) return null
    let turns = 0
    let waiting = 0
    for (const row of rows) {
        waiting += model.asks.get(row.id) ?? 0
        turns += model.byId.get(row.id)?.filter(item => !item.kept && item.turn.kind !== 'error').length ?? 0
    }
    return turns || waiting ? (
        <span className="inline-flex shrink-0 items-center gap-2 tabular-nums">
            {turns > 0 && <span className="inline-flex items-center gap-1" title="Your turn" data-work-turn-count={turns}><BoardStatusIcon state="done" />{turns}</span>}
            {waiting > 0 && <span className="inline-flex items-center gap-1 text-ds-warning" title="Waiting for you" data-work-ask-count={waiting}><BoardStatusIcon state="waiting" />{waiting}</span>}
        </span>
    ) : null
}

export function BundleCounts({ rows, model }: { rows: Branch[]; model: ViewModel }) {
    const { display } = useWork()
    const counts = countStates(rows.map(row => row.id), id => model.cards.get(id)?.state ?? 'idle')
    return (
        <span className="flex flex-wrap items-center gap-2 text-ds-ink-2 tabular-nums">
            {rows.length} work
            {display.counts && (['working', 'idle', 'done', 'waiting', 'error'] as const).map(state => counts[state] > 0 &&
                <span key={state} className="inline-flex items-center gap-1"><BoardStatusIcon state={state} size={12} />{counts[state]}</span>)}
        </span>
    )
}

export function SleepingBot({ row, model }: { row: Branch; model: ViewModel }) {
    const bot = row.bot!
    return <BotRow face={bot.face} card={null} below={{ total: 0, done: 0, error: 0, working: 0, waiting: 0 }}
        toDo={bot.toDo} onOpen={() => {}} onWake={() => model.wake?.(bot)} waking={model.waking === bot.key}
        problem={model.problem?.key === bot.key ? model.problem.text : null} />
}

export function Reply({ item, model, children }: { item: Row; model: ViewModel; children?: React.ReactNode }) {
    const { replies, now, linkSchemes } = model
    return <TurnRow {...item} now={now} linkSchemes={linkSchemes} replying={replies.open.has(item.turn.key)}
        toggle={show => replies.toggle(item, show)}>{children}</TurnRow>
}

function keepLineFocus(button: HTMLButtonElement | null) {
    if (!button) return
    return () => {
        if (document.activeElement !== button) return
        const line = button.closest('[data-work-line]')
        queueMicrotask(() => {
            if (document.activeElement === document.body) line?.querySelector<HTMLElement>('[data-board-card]')?.focus({ preventScroll: true })
        })
    }
}

export function ViewLine({ row, model, wide, root, folded }: {
    row: Branch; model: ViewModel; wide?: boolean; root?: boolean; folded?: boolean
}) {
    const { display, peekId, onShow, onOpen } = useWork()
    if (row.bot?.sessionId === null) return <SleepingBot row={row} model={model} />
    const card = model.cards.get(row.id)
    if (!card) return null
    const big = wide || (root && row.bot)
    const items = model.byId.get(row.id) ?? []
    const turn = items[0]?.turn
    const name = (
        <button ref={keepLineFocus} type="button" {...cardAttributes(card)} data-work-turn-open={turn && row.id}
            onClick={event => (wide ? onOpen : onShow)(row.id, goes(event))}
            title={rowTitle(card, wide ? 'Click to open this team' : 'Click to open it beside the list')}
            className={clsx('ds-focus flex min-w-[min(100%,130px)] flex-1 items-center gap-2 rounded-md py-1 text-left hover:bg-white/[0.045]', !turn && 'w-full', !row.match && 'opacity-60', big ? 'min-h-[46px]' : 'min-h-9', peekId === row.id && 'bg-ds-selected')}>
            {row.bot ? <BotFace bot={row.bot.face} size={wide ? 30 : big ? 28 : 20} />
                : row.kind === 'lead' ? <Flag size={14} className="shrink-0 text-rose-400" />
                : row.kind === 'talk' && <MessageSquare size={14} className="shrink-0 text-ds-ink-2" />}
            <BoardStatusIcon state={card.state} />
            <span data-board-card-name className={clsx('min-w-0 max-w-[46%] shrink-0 truncate text-ds-label', big ? 'font-semibold' : 'font-medium', turn || big ? 'text-ds-ink' : 'text-ds-ink-2')}><Matched text={card.name} /></span>
            {card.remoteHost && <RemoteHostMark host={card.remoteHost} sessionId={card.id} cwd={card.remoteCwd} iconOnly />}
            {turn?.kind === 'request' ? <span data-work-turn-text className="min-w-0 flex-1 truncate text-ds-ink">{turn.text}</span>
                : row.match && <Words card={card} />}
            {card.exited && <span className="truncate text-ds-danger" data-board-card-exited>{EXITED_LABEL}</span>}
            <span className="flex min-w-0 items-center gap-2 overflow-hidden"><Extras card={card} /></span>
            {(wide || folded) && <TurnCounts rows={wide ? flatten(row).filter(item => item.match) : row.children.flatMap(flatten)} model={model} />}
            {display.counts && !!row.bot?.toDo && <span className="truncate text-ds-ink-2">{row.bot.toDo} to do</span>}
            {!turn && display.time && <span className="ml-auto w-8 shrink-0 text-right tabular-nums text-gray-500" data-board-card-time>{card.ago}</span>}
        </button>
    )
    return (
        <Pinnable card={card}>
            <div className="min-w-0 flex-1" data-work-line>
                {items.length ? items.map((item, i) => <Reply key={item.turn.key} item={item} model={model}>{i === 0 ? name : undefined}</Reply>) : name}
            </div>
        </Pinnable>
    )
}
