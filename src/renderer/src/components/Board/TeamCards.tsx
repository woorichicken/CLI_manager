import clsx from 'clsx'
import type { ReactElement } from 'react'
import { Check, Flag } from 'lucide-react'
import { teamContents, wideTeam, type Branch } from '../../utils/workViews'
import { BotFace } from '../BotFace'
import { RemoteHostMark } from '../RemoteHostMark'
import { BoardStatusIcon, EXITED_LABEL, type BoardCardModel } from './BoardCard'
import { cardAttributes, Extras, goes, Matched, rowTitle, useWork, Words } from './WorkRows'
import { BundleCounts, SleepingBot, TurnCounts, ViewLine } from './WorkViewRows'
import { Button } from '../ui'
import { useTurnAction, type Row } from './WorkTurns'
import type { ViewModel } from './WorkViews'

const ROW = 'ds-focus flex w-full min-w-0 rounded-md text-left hover:bg-white/5'
const GRID = 'grid gap-2.5 grid-cols-[repeat(auto-fit,minmax(min(100%,max(240px,30%)),1fr))]'
const INNER_GRID = 'grid gap-2.5 grid-cols-[repeat(auto-fit,minmax(min(100%,max(215px,30%)),1fr))]'

function Detail({ card }: { card: BoardCardModel }) {
    const { display } = useWork()
    return (
        <>
            {(display.lastLine || card.lineKind !== 'line') && <span className="flex min-w-0"><Words card={card} /></span>}
            <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 empty:hidden">
                {card.exited && <span data-board-card-exited className="text-ds-danger">{EXITED_LABEL}</span>}
                <Extras card={card} />
            </span>
        </>
    )
}

function TeamDone({ item }: { item: Row }) {
    const { done, problem, isUnread } = useTurnAction(item.card, item.turn)
    if (!done) return null
    return <>
        <Button iconOnly aria-label="Done" title="Done" data-work-turn-done={item.turn.key} disabled={isUnread}
            className="absolute right-0 top-0.5 !size-5 !opacity-0 group-hover/action:!opacity-100 group-focus-within/action:!opacity-100 disabled:!text-gray-500"
            onClick={event => {
                const button = event.currentTarget.previousElementSibling as HTMLButtonElement
                const team = button.closest('[data-work-team]')
                button.focus({ preventScroll: true })
                done()
                queueMicrotask(() => {
                    if (document.activeElement !== document.body) return
                    const target = button.isConnected ? button : team?.querySelector<HTMLElement>('[data-board-card]')
                    target?.focus({ preventScroll: true })
                })
            }}><Check /></Button>
        {problem && <p role="alert" data-work-turn-problem className="text-ds-danger">{problem}</p>}
    </>
}

function TeamLine({ model, id, children }: { model: ViewModel; id: string; children: ReactElement }) {
    const item = model.byId.get(id)?.find(row => !row.kept && row.turn.kind !== 'error')
    return (
        <div className={clsx('relative min-w-0', item && 'group/action')}>
            {children}
            {item && <TeamDone item={item} />}
        </div>
    )
}

function Time({ card }: { card: BoardCardModel }) {
    const { display } = useWork()
    if (!display.time) return <span className="w-5 shrink-0" />
    return <span data-board-card-time className="min-w-5 shrink-0 text-right text-ds-meta tabular-nums text-gray-500 group-hover/action:opacity-0 group-focus-within/action:opacity-0">{card.ago}</span>
}

function CardName({ card, head = false }: { card: BoardCardModel; head?: boolean }) {
    return (
        <>
            <span data-board-card-name className={clsx('min-w-0 flex-1 truncate text-ds-ink', head ? 'text-ds-label font-semibold' : 'font-medium')}>
                <Matched text={card.name} />
            </span>
            {card.remoteHost && <RemoteHostMark host={card.remoteHost} sessionId={card.id} cwd={card.remoteCwd} iconOnly />}
        </>
    )
}

function Member({ card, team, row, model }: { card: BoardCardModel; team: string; row: Branch; model: ViewModel }) {
    const { display, onShow, peekId } = useWork()
    return (
        <li>
            <TeamLine model={model} id={card.id}>
                <button type="button" {...cardAttributes(card)} title={rowTitle(card, 'Click to open it beside the team')}
                    className={clsx(ROW, 'items-start gap-2 py-1.5', peekId === card.id && 'bg-ds-selected')}
                    onClick={event => onShow(card.id, goes(event))}>
                    {row.bot ? <BotFace bot={row.bot.face} size={16} />
                        : row.kind === 'lead' && <Flag size={14} className="mt-0.5 shrink-0 text-rose-400" />}
                    <span className="mt-0.5"><BoardStatusIcon state={card.state} /></span>
                    <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5">
                            <CardName card={card} />
                            {display.leadName && card.leadName && card.leadName !== team && (
                                <span className="max-w-[30%] truncate text-ds-ink-2" data-board-card-lead><Matched text={card.leadName} /></span>
                            )}
                            <Time card={card} />
                        </span>
                        <Detail card={card} />
                    </span>
                </button>
            </TeamLine>
        </li>
    )
}

function Team({ root, model, innerCard = false }: { root: Branch; model: ViewModel; innerCard?: boolean }) {
    const { display, onOpen, peekId } = useWork()
    const { all, inner, work, members, more } = teamContents(root, model.attention, innerCard)
    const visible = model.filtered ? [...members, ...work] : members
    const card = model.cards.get(root.id)
    const wide = !innerCard && wideTeam(root)
    if (!card && !root.bot) return null
    return (
        <li data-work-team={root.id} className={clsx('flex min-w-0 flex-col border', wide
            ? 'rounded-xl border-amber-400/35 p-3.5'
            : ['rounded-[10px] border-ds-line p-3', innerCard ? 'bg-white/[0.035]' : 'bg-white/[0.02]'])}>
            {wide ? <ViewLine row={root} model={model} wide /> : !card ? <SleepingBot row={root} model={model} /> : (
                <TeamLine model={model} id={root.id}>
                    <button type="button" {...cardAttributes(card)} title={rowTitle(card, 'Click to open this team')}
                        className={clsx(ROW, 'flex-col gap-1', peekId === root.id && 'bg-ds-selected')}
                        onClick={event => onOpen(root.id, goes(event))}>
                        <span className="flex w-full min-w-0 items-center gap-2">
                            {card.bot ? <BotFace bot={card.bot} size={innerCard ? 22 : 26} />
                                : root.kind === 'lead' ? <Flag size={14} className="shrink-0 text-rose-400" /> : <BoardStatusIcon state={card.state} />}
                            <span className={clsx('flex min-w-0 flex-1 items-center gap-1', !root.match && 'opacity-60')}>
                                <CardName card={card} head />
                            </span>
                            {display.counts && <TurnCounts rows={all} model={model} />}
                            {root.match && <Time card={card} />}
                        </span>
                        {root.match && <span className="w-full min-w-0"><Detail card={card} /></span>}
                    </button>
                </TeamLine>
            )}
            {visible.length > 0 && (
                <ul className={wide ? 'ml-10 mt-1' : 'mt-1.5 border-t border-ds-line pt-0.5'}>
                    {visible.map(row => {
                        const member = model.cards.get(row.id)
                        return member && <Member key={row.key} row={row} model={model} card={member} team={card?.name ?? ''} />
                    })}
                    {more > 0 && <li>
                        <button type="button" className="ds-focus rounded py-1 text-ds-ink-2 hover:text-ds-ink"
                            onClick={() => onOpen(root.id, false)}>+{more} more</button>
                    </li>}
                </ul>
            )}
            {!model.filtered && work.length > 0 && <div className="mt-auto flex min-w-0 flex-wrap items-center gap-2 pt-2 text-ds-ink-2">
                <BundleCounts rows={work} model={model} />
            </div>}
            {inner.length > 0 && <ul className={clsx(INNER_GRID, 'mt-2')}>
                {inner.map(row => <Team key={row.key} root={row} model={model} innerCard />)}
            </ul>}
        </li>
    )
}

export function TeamCards({ model }: { model: ViewModel }) {
    const wide = model.forest.filter(wideTeam)
    const regular = model.forest.filter(row => !wideTeam(row))
    return (
        <section aria-label="Teams" className="mb-6 space-y-3">
            {wide.length > 0 && <ul className="space-y-3">{wide.map(root => <Team key={root.key} root={root} model={model} />)}</ul>}
            {regular.length > 0 && <ul className={GRID}>{regular.map(root => <Team key={root.key} root={root} model={model} />)}</ul>}
        </section>
    )
}
