import React, { useMemo, useState } from 'react'
import { ChevronDown, ChevronLeft, Flag, Waypoints } from 'lucide-react'
import type { SessionScreenState } from '../../../../shared/types'
import { mostUrgentFirst, type BoardNode } from '../../utils/board'
import { pathTo, TREE_ROWS_UNFOLDED, workTreeRows } from '../../utils/work'
import { BotFace } from '../BotFace'
import { BoardMenuButton } from './BoardMenu'
import type { BoardCardModel } from './BoardCard'
import { Questions, type WorkQuestion } from './WorkQuestions'
import { Section, TreeRow, useWork } from './WorkRows'

const ICON_BUTTON = 'ds-focus grid size-7 shrink-0 place-items-center rounded-[5px] text-ds-ink-2 hover:bg-white/10 hover:text-ds-ink'

/** The row above an opened bot's or lead's sessions: back, which one, and its map. */
export function WorkTreeBar({ card, openable, onOpen, onBack, onOpenMap }: { card: BoardCardModel; openable: readonly BoardCardModel[]; onOpen: (id: string) => void; onBack: () => void; onOpenMap: (id: string) => void }): React.ReactElement {
    return (
        <div className="flex h-12 shrink-0 items-center gap-1.5 border-b border-white/10 px-3.5" data-board-bar data-work-tree-bar={card.id}>
            <button type="button" data-work-back onClick={onBack} aria-label="Back to every row" title="Back (Esc)" className={ICON_BUTTON}><ChevronLeft size={15} /></button>
            <BoardMenuButton
                id="opened"
                ariaLabel={`Opened: ${card.name}`}
                kind="radio"
                width={260}
                label={<>
                    {card.bot ? <BotFace bot={card.bot} size={20} moves /> : <Flag size={13} className="text-rose-400" />}
                    <b className="max-w-72 truncate text-ds-label font-semibold text-white">{card.name}</b> <ChevronDown size={12} />
                </>}
                sections={[{ items: openable.map(one => ({ key: one.id, label: one.name, checked: one.id === card.id, hint: one.bot ? 'Bot' : 'Lead' })) }]}
                onToggle={onOpen}
            />
            <button type="button" data-work-map onClick={() => onOpenMap(card.id)} aria-label={`Show ${card.name} on the Map`} title="Show it on the Map" className={`${ICON_BUTTON} ml-auto`}><Waypoints size={14} /></button>
        </div>
    )
}

/** An opened bot or lead: the questions of its sessions, then the sessions as a tree. */
export function WorkTree({ root, cards, questions, stateOf, isLead, now }: {
    root: BoardNode
    cards: ReadonlyMap<string, BoardCardModel>
    questions: readonly WorkQuestion[]
    stateOf: (id: string) => SessionScreenState
    isLead: (id: string) => boolean
    now: number
}): React.ReactElement {
    const { peekId } = useWork()
    const [toggled, setToggled] = useState<ReadonlyMap<string, boolean>>(new Map())
    const rows = useMemo(() => {
        const shown = new Set(peekId ? pathTo(root, peekId) : [])
        const small = workTreeRows(root, () => true).length <= TREE_ROWS_UNFOLDED
        return workTreeRows(root, id => toggled.get(id) ?? (small || shown.has(id)))
    }, [root, peekId, toggled])
    const toggle = (id: string): void => {
        const open = rows.find(row => row.id === id)?.open ?? false
        setToggled(current => new Map(current).set(id, !open))
    }
    return (
        <>
            <Questions questions={questions} compact now={now} />
            <Section name="tree" title="Sessions" count={rows[0].below.length + 1}>
                <div className="-mx-3">
                    {rows.map(row => {
                        const card = cards.get(row.id)
                        return card ? <TreeRow key={row.id} row={row} card={card} isLead={isLead(row.id) || (row.depth > 0 && row.below.length > 0 && !card.bot)} members={mostUrgentFirst(row.below, stateOf).map(stateOf)} onToggle={toggle} /> : null
                    })}
                </div>
            </Section>
        </>
    )
}
