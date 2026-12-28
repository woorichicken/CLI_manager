import React from 'react'
import { Pin } from 'lucide-react'
import type { SessionScreenState } from '../../../../shared/types'
import { boardEmptyMessage, mostUrgentFirst, statusBoard, type BoardNode, type StatusColumn } from '../../utils/board'
import { orderWorkTrees } from '../../utils/workSearch'
import { belowCounts, passingTreeRows, WORK_ROWS_SHOWN } from '../../utils/work'
import type { BoardCardModel } from './BoardCard'
import type { WorkBot } from './useWorkBots'
import { BotRow, Capped, LeadRow, Section, SessionRow, TreeRow, useWork } from './WorkRows'

const STATUS_TITLES: Record<StatusColumn['key'], string> = { needs: 'Needs you', done: 'Finished, not seen', working: 'Working', idle: 'Idle' }

type StateOf = (id: string) => SessionScreenState
type Cards = ReadonlyMap<string, BoardCardModel>
type Open = (id: string, go: boolean) => void

function SessionRows({ ids, cards, name }: { ids: readonly string[]; cards: Cards; name: string }): React.ReactElement {
    return (
        <Capped items={ids} limit={WORK_ROWS_SHOWN} name={name}>
            {id => {
                const card = cards.get(id)
                return card ? <SessionRow key={id} card={card} /> : null
            }}
        </Capped>
    )
}

/** One flat list, by what each session needs: Group ▾ Status, and whatever a filter leaves. */
export function StatusSections({ ids, cards, stateOf, filtered }: { ids: readonly string[]; cards: Cards; stateOf: StateOf; filtered: boolean }): React.ReactElement {
    if (ids.length === 0) return <p className="py-6 text-ds-control text-gray-500" data-board-empty>{boardEmptyMessage(filtered)}</p>
    return (
        <div data-board-group-body="status">
            {statusBoard(ids, stateOf).filter(column => column.ids.length > 0).map(column => (
                <div key={column.key} data-board-column={column.key}>
                    <Section name={column.key} title={STATUS_TITLES[column.key]} count={column.ids.length}><SessionRows ids={column.ids} cards={cards} name={column.key} /></Section>
                </div>
            ))}
        </div>
    )
}

/** Group ▾ Lead with a filter on: what passes, still under the bot or lead it belongs to. */
export function FilteredByLead({ trees, loose, looseTitle, cards, stateOf, isBot, isLead, passes, rank }: {
    trees: readonly BoardNode[]
    loose: readonly string[]
    looseTitle: string
    cards: Cards
    stateOf: StateOf
    isBot: (id: string) => boolean
    isLead: (id: string) => boolean
    rank: (id: string) => number
    passes: (id: string) => boolean
}): React.ReactElement {
    const { pinned } = useWork()
    const ordered = orderWorkTrees(trees, id => passes(id) ? rank(id) : 2)
    const shown = ordered.map(tree => ({
        id: tree.id, rows: passingTreeRows(tree, passes).filter(row => !pinned?.has(row.id))
    })).filter(tree => tree.rows.length > 0)
    const bots = shown.filter(tree => isBot(tree.id))
    const leads = shown.filter(tree => !isBot(tree.id))
    const rest = loose.filter(passes).sort((a, b) => rank(a) - rank(b))
    if (shown.length + rest.length === 0) return <p className="py-6 text-ds-control text-gray-500" data-board-empty>{boardEmptyMessage(true)}</p>
    const section = (name: string, title: string, list: typeof shown): React.ReactNode => list.length > 0 && (
        <Section name={name} title={title} count={list.flatMap(tree => tree.rows).filter(row => passes(row.id)).length}>
            <Capped items={list} limit={WORK_ROWS_SHOWN} name={name} className="-mx-3 flex flex-col gap-3">
                {tree => (
                    <div key={tree.id} data-work-filtered-tree={tree.id}>
                        {tree.rows.map(row => {
                            const card = cards.get(row.id)
                            return card ? <TreeRow key={row.id} row={row} card={card} isLead={!card.bot && (row.below.length > 0 || isLead(row.id))} aside={!passes(row.id)} members={mostUrgentFirst(row.below, stateOf).map(stateOf)} /> : null
                        })}
                    </div>
                )}
            </Capped>
        </Section>
    )
    return (
        <div data-board-group-body="lead">
            {section('bots', 'Bots', bots)}
            {section('leads', 'Leads', leads)}
            <LooseSection ids={rest} cards={cards} title={looseTitle} />
        </div>
    )
}

export function BotSection({ bots, cards, nodes, stateOf, onOpen, onWake, waking, problem }: {
    bots: readonly WorkBot[]
    cards: Cards
    nodes: ReadonlyMap<string, BoardNode>
    stateOf: StateOf
    onOpen: Open
    onWake: (bot: WorkBot) => void
    waking: string | null
    problem: { key: string; text: string } | null
}): React.ReactElement | null {
    const { onPin } = useWork()
    if (bots.length === 0) return null
    return (
        <Section name="bots" title="Bots" count={bots.length}>
            <div className={onPin ? '-mx-3 pr-7' : '-mx-3'}>
                {bots.map(bot => (
                    <BotRow
                        key={bot.key}
                        face={bot.face}
                        card={(bot.sessionId && cards.get(bot.sessionId)) || null}
                        below={belowCounts(bot.sessionId ? nodes.get(bot.sessionId) : undefined, stateOf)}
                        toDo={bot.toDo}
                        onOpen={onOpen}
                        onWake={() => onWake(bot)}
                        waking={waking === bot.key}
                        problem={problem?.key === bot.key ? problem.text : null}
                    />
                ))}
            </div>
        </Section>
    )
}

export function LeadSection({ leads, cards, stateOf, onOpen }: { leads: ReadonlyArray<{ id: string; below: string[] }>; cards: Cards; stateOf: StateOf; onOpen: Open }): React.ReactElement | null {
    if (leads.length === 0) return null
    return (
        <Section name="leads" title="Leads" count={leads.length}>
            <Capped items={leads} limit={WORK_ROWS_SHOWN} name="leads">
                {lead => {
                    const card = cards.get(lead.id)
                    return card ? <LeadRow key={lead.id} card={card} members={mostUrgentFirst(lead.below, stateOf).map(stateOf)} onOpen={onOpen} /> : null
                }}
            </Capped>
        </Section>
    )
}

export function LooseSection({ ids, cards, title }: { ids: readonly string[]; cards: Cards; title: string }): React.ReactElement | null {
    if (ids.length === 0) return null
    return <Section name="loose" title={title} count={ids.length}><SessionRows ids={ids} cards={cards} name="loose" /></Section>
}

export function PinnedSection({ ids, cards }: { ids: readonly string[]; cards: Cards }): React.ReactElement | null {
    if (!ids.length) return null
    return (
        <Section name="pinned" title={<><Pin size={13} /> Pinned</>} count={ids.length}>
            <SessionRows ids={ids} cards={cards} name="pinned" />
        </Section>
    )
}
