import React, { useEffect, useState } from 'react'
import clsx from 'clsx'
import { ChevronDown, ChevronRight } from 'lucide-react'
import type { WorkTurn } from '../../utils/work'
import { boardEmptyMessage } from '../../utils/board'
import { flatten, treeChildren, wideTeam, type Branch } from '../../utils/workViews'
import { Button } from '../ui'
import type { BoardCardModel } from './BoardCard'
import { Section, useWork } from './WorkRows'
import { BundleCounts, Reply, ViewLine } from './WorkViewRows'
import { useReplyRows, useTurnGroups, type Row } from './WorkTurns'
import { TeamCards } from './TeamCards'
import type { WorkBot } from './useWorkBots'
import type { WorkQuestion } from './WorkQuestions'

interface Props {
    view: 'tree' | 'teams'
    forest: Branch[]
    loose: string[]
    cards: ReadonlyMap<string, BoardCardModel>
    turns: readonly WorkTurn[]
    questions: readonly WorkQuestion[]
    now: number
    linkSchemes: readonly string[]
    filtered?: boolean
    matches?: (id: string) => boolean
    wake?: (bot: WorkBot) => void
    waking?: string | null
    hasPins?: boolean
    problem?: { key: string; text: string } | null
}

export interface ViewModel extends Props {
    folds: Set<string>
    setFolds: (next: Set<string>) => void
    attention: ReadonlySet<string>
    replies: ReturnType<typeof useReplyRows>
    byId: Map<string, Row[]>
    asks: Map<string, number>
}

const FOLDS = 'work-tree-folds'
const MAX_FOLDS = 500
function savedFolds(): Set<string> {
    try {
        const saved = JSON.parse(localStorage.getItem(FOLDS) ?? '[]')
        if (Array.isArray(saved)) return new Set(saved.filter(key => typeof key === 'string').slice(-MAX_FOLDS))
    } catch {}
    return new Set()
}

function Forest({ model }: { model: ViewModel }) {
    const { peekId } = useWork()
    const { folds, setFolds } = model
    const toggle = (key: string) => {
        const next = new Set(folds)
        if (!next.delete(key)) next.add(key)
        if (next.size > MAX_FOLDS) next.delete(next.values().next().value!)
        setFolds(next)
    }
    const branch = (row: Branch, depth: number): React.ReactElement => {
        const folded = !model.filtered && folds.has(row.key)
        const Arrow = folded ? ChevronRight : ChevronDown
        const bundle = 'work:' + row.key
        const moreKey = 'more:' + row.key
        const expanded = folds.has(bundle)
        const WorkArrow = expanded ? ChevronDown : ChevronRight
        const { rows, more, work } = treeChildren(row, model.attention, peekId, !!model.filtered || folds.has(moreKey), !!model.filtered || expanded)
        const name = model.cards.get(row.id)?.name ?? row.bot?.face.name
        return (
            <li key={row.key} className={clsx('min-w-0', depth === 0 && 'py-1')} data-work-branch={row.key} data-aside={!row.match || undefined}>
                <div className="flex min-w-0 items-center">
                    {row.children.length && !model.filtered
                        ? <Button iconOnly aria-label={(folded ? 'Unfold ' : 'Fold ') + name} data-work-fold={row.id} aria-expanded={!folded}
                            onClick={() => toggle(row.key)} className="!border-transparent !text-gray-500"><Arrow /></Button>
                        : <span className="w-7 shrink-0" />}
                    <ViewLine model={model} row={row} root={!depth} folded={folded} />
                </div>
                {!folded && row.children.length > 0 && (
                    <ul className={clsx('min-w-0 border-l border-ds-line', depth < 5 && 'ml-[13px] pl-3')}>
                        {rows.map(child => branch(child, depth + 1))}
                        {more > 0 && <li><Button className="!border-transparent !text-ds-ink-2" onClick={() => toggle(moreKey)}>+{more} more</Button></li>}
                        {work.length > 0 && !model.filtered && (
                            <li><Button data-work-bundle={row.id} aria-expanded={expanded} className="!h-auto min-h-[30px] !border-transparent !text-ds-ink-2" onClick={() => toggle(bundle)}>
                                <WorkArrow /><BundleCounts rows={work} model={model} />
                            </Button></li>
                        )}
                    </ul>
                )}
            </li>
        )
    }
    return <ul className="divide-y divide-white/[0.07]">{model.forest.map(row => branch(row, 0))}</ul>
}

export function WorkViews(props: Props) {
    const { view, forest, loose, cards, turns, now, matches, questions } = props
    const [folds, setFolds] = useState(savedFolds)
    useEffect(() => {
        try { localStorage.setItem(FOLDS, JSON.stringify([...folds])) } catch {}
    }, [folds])
    const { waiting } = useTurnGroups(turns, cards, now)
    const replies = useReplyRows(waiting, cards, matches)
    const branches = forest.flatMap(flatten)
    const hidden = new Set<string>()
    if (view === 'tree' && !props.filtered) {
        for (const row of branches) if (folds.has(row.key)) {
            for (const child of row.children.flatMap(flatten)) hidden.add(child.id)
        }
    }
    const inline = new Set((view === 'tree' ? branches : forest.filter(wideTeam)).filter(row => row.match).map(row => row.id))
    loose.forEach(id => inline.add(id))
    const asks = new Map<string, number>()
    const attention = new Set<string>()
    for (const row of branches) {
        const state = cards.get(row.id)?.state
        const items = row.bot?.face.hostId === null ? questions.filter(q => q.kind === 'item' && q.face.name === row.bot!.face.name).length : 0
        const count = items + Number(state === 'waiting')
        if (count) asks.set(row.id, count)
        if (count || state === 'error') attention.add(row.id)
    }
    const byId = new Map<string, Row[]>()
    const extra: Row[] = []
    for (const { row } of replies.positioned) {
        const { turn } = row
        attention.add(turn.id)
        const list = byId.get(turn.id) ?? []
        list.push(row)
        byId.set(turn.id, list)
        const needsEditor = row.kept || replies.open.has(turn.key) || replies.drafted.has(turn.key)
        if (hidden.has(turn.id) ? needsEditor : !inline.has(turn.id) && (view === 'tree' || needsEditor)) extra.push(row)
    }
    const model = { ...props, byId, asks, attention, replies, folds, setFolds }
    return (
        <>
            {extra.length > 0 && <Section name="your-turn" title="Your turn" count={extra.length}>
                {extra.map(row => <Reply key={row.turn.key} item={row} model={model} />)}
            </Section>}
            {view === 'tree' ? <Forest model={model} /> : <TeamCards model={model} />}
            {loose.length > 0 && <Section name="loose" title="Other sessions" count={loose.length}>
                {loose.map(id => <ViewLine key={id} row={{ id, key: id, match: true, children: [], kind: cards.get(id)?.talk ? 'talk' : 'work' }} model={model} />)}
            </Section>}
            {!forest.length && !loose.length && !extra.length && !props.hasPins && !questions.length &&
                <p data-board-empty className="py-6 text-gray-500">{boardEmptyMessage(!!props.filtered)}</p>}
        </>
    )
}
