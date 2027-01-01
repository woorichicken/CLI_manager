import React, { createContext, useContext, useState } from 'react'
import { ChevronDown, ChevronRight, Flag, Pin, PinOff } from 'lucide-react'
import clsx from 'clsx'
import type { SessionScreenState } from '../../../../shared/types'
import type { BoardDisplay } from '../../utils/board'
import { shortSessionId, splitMore } from '../../utils/board'
import type { BelowCounts, WorkTreeRow } from '../../utils/work'
import { matchesWorkId, workHighlights } from '../../utils/workSearch'
import { hasPrimaryModifier } from '../../utils/platform'
import { pressAction } from '../../utils/sessionPeek'
import { useLastWords } from '../../hooks/useLastWords'
import { judgedState } from '../../hooks/useSessionScreenStatus'
import type { BotFaceInfo } from '../../hooks/useBotFaces'
import { BotFace, botFaceTitle } from '../BotFace'
import { Button } from '../ui'
import { RemoteHostMark } from '../RemoteHostMark'
import { BOARD_STATE_LABELS, BoardAgentMark, BoardStatusIcon, EXITED_LABEL, type BoardCardModel } from './BoardCard'

/** The same for every row of the page. */
export interface WorkRowsContext {
    highlights?: readonly string[]
    pinned?: ReadonlySet<string>
    onPin?: (id: string) => void
    display: BoardDisplay
    /** the page is in front: a row may read its session's last words */
    live: boolean
    /** the session in the panel beside the page */
    peekId: string | null
    /** a press on a session: the panel, or the session itself (`go`) */
    onShow: (id: string, go: boolean) => void
    onOpen: (id: string, go: boolean) => void
}

export const WorkContext = createContext<WorkRowsContext | null>(null)

export function useWork(): WorkRowsContext {
    const value = useContext(WorkContext)
    if (!value) throw new Error('Work rows are drawn inside WorkContext')
    return value
}

const ROW = 'group w-full flex items-center gap-3 rounded-[7px] px-3 text-left min-w-0 hover:bg-white/[0.045] ds-focus'
const LINE = 'relative after:absolute after:bottom-0 after:left-12 after:right-3 after:h-px after:bg-white/[0.06] last:after:hidden'
const NAME = 'truncate text-ds-label font-medium'
const WORDS = 'flex-1 min-w-0 truncate'
const AGO = 'w-8 shrink-0 text-right tabular-nums text-gray-500'
/** Icons of a lead's sessions drawn on its row; the count beside them covers the rest. */
const DOTS_SHOWN = 8

export const cardTurn = (card: BoardCardModel): string => `${card.conversationId ?? ''}:${card.turnEndedAt ?? judgedState(card)}${card.seenFollowUp ? ':seen' : ''}`

interface CardWords {
    text: string
    /** the agent's own words, not the last line on screen */
    isSaid: boolean
    /** this turn's words are not read yet: `text` may be an earlier one's */
    reading: boolean
}

/** What a session's row says: its question or error, else the agent's last words, else the last line on screen. */
export function useCardWords(card: BoardCardModel, finished = false): CardWords {
    const { display, live } = useWork()
    const state = judgedState(card)
    const quiet = state === 'idle' || state === 'done'
    const hasTurn = card.turnEndedAt !== undefined || card.quietSince !== undefined
    const turn = cardTurn(card)
    const version = live && display.lastLine && quiet && card.chat && hasTurn ? `${turn}:${card.quietSince ?? ''}` : null
    const last = useLastWords(card.id, turn, version, finished, card.remoteHost)
    const isSaid = quiet && last.turn === turn && card.lineKind === 'line' && last.words !== ''
    return { text: isSaid ? last.words : card.line, isSaid, reading: version !== null && last.turn !== turn }
}

const WORDS_TONE: Record<BoardCardModel['lineKind'], string> = { question: 'text-gray-100', error: 'text-ds-danger', line: 'text-ds-ink-2' }

export const goes = (event: React.MouseEvent): boolean => pressAction(event.detail, hasPrimaryModifier(event)) === 'go'

export function Section({ name, title, count, children }: { name: string; title: React.ReactNode; count: number; children: React.ReactNode }): React.ReactElement {
    return (
        <section className="mb-6" data-work-section={name}>
            <h2 className="mb-2 flex items-center gap-1.5 text-ds-control font-medium text-ds-ink-2">
                {title} <span className="text-gray-500 tabular-nums" data-work-section-count>{count}</span>
            </h2>
            {children}
        </section>
    )
}

/** The first rows of a long list, and «+N more» for the rest. */
export function Capped<T>({ items, limit, name, className, children }: { items: readonly T[]; limit: number; name: string; className?: string; children: (item: T) => React.ReactNode }): React.ReactElement {
    const [expanded, setExpanded] = useState(false)
    const { shown, more } = splitMore(items, limit, expanded)
    return (
        <>
            <div className={className ?? '-mx-3'}>{shown.map(children)}</div>
            {more > 0 && (
                <button type="button" data-board-more={name} onClick={() => setExpanded(true)} className="ds-focus mt-1 h-7 rounded px-2 text-ds-control text-ds-ink-2 hover:text-ds-ink">
                    +{more} more
                </button>
            )}
        </>
    )
}

export function Matched({ text }: { text: string }): React.ReactElement {
    const { highlights } = useWork()
    if (!highlights?.length) return <>{text}</>
    return <>{workHighlights(text, highlights).map((part, i) => part.hit
        ? <mark key={i} className="rounded-sm bg-blue-500/35 text-ds-ink">{part.text}</mark> : part.text)}</>
}

/** The parts the eye menu adds to a row. */
export function Extras({ card }: { card: BoardCardModel }): React.ReactElement {
    const { display, highlights } = useWork()
    const tags = card.tags.map(tag => '#' + tag).join(' ')
    const tagMatch = highlights?.some(word => tags.normalize('NFC').toLowerCase().includes(word))
    const prefix = highlights?.filter(word => matchesWorkId(card.id, word)).sort((a, b) => b.length - a.length)[0]
    const alias = card.bot?.name
    const aliasMatch = alias && highlights?.some(word => alias.normalize('NFC').toLowerCase().includes(word) && !card.name.normalize('NFC').toLowerCase().includes(word))
    return (
        <>
            {aliasMatch && <span className="max-w-32 truncate text-ds-ink-2"><Matched text={alias} /></span>}
            {(display.tags || tagMatch) && card.tags.length > 0 && <span className="shrink-0 max-w-32 truncate text-gray-500" data-board-card-tags><Matched text={tags} /></span>}
            {display.workspace && <span className="shrink-0 max-w-32 truncate text-gray-500" data-board-card-workspace>{card.workspaceName}</span>}
            {(display.sessionId || prefix) && <span className="shrink-0 font-mono text-gray-500" data-board-card-id>#{prefix ? <Matched text={prefix} /> : shortSessionId(card.id)}</span>}
            {display.agentLogo && <BoardAgentMark agent={card.agent} templateId={card.templateId} />}
        </>
    )
}

function Marks({ card }: { card: BoardCardModel }): React.ReactElement {
    return (
        <>
            {card.exited && <span className="shrink-0 rounded px-1 text-ds-meta text-ds-danger bg-red-500/15" data-board-card-exited>{EXITED_LABEL}</span>}
            {card.remoteHost && <RemoteHostMark host={card.remoteHost} sessionId={card.id} cwd={card.remoteCwd} compact />}
        </>
    )
}

export function Words({ card, plain }: { card: BoardCardModel; plain?: boolean }): React.ReactElement {
    const { display } = useWork()
    const { text } = useCardWords(card)
    const shown = display.lastLine || card.lineKind !== 'line'
    return <span className={clsx(WORDS, plain && card.lineKind === 'question' ? WORDS_TONE.line : WORDS_TONE[card.lineKind])} data-board-card-line={card.lineKind}>{shown ? text : ''}</span>
}

export const rowTitle = (card: BoardCardModel, press: string): string =>
    `${card.bot ? botFaceTitle(card.bot) : card.name} — ${card.exited ? EXITED_LABEL : BOARD_STATE_LABELS[card.state]}\n${press} · ⌘ Click or Enter to go to the session · Right-click for its menu`

export const cardAttributes = (card: BoardCardModel): Record<string, string | undefined> => ({
    'data-board-card': card.id,
    'data-state': card.state,
    'data-exited': card.exited ? 'true' : undefined
})

export function Pinnable({ card, children }: { card: BoardCardModel; children: React.ReactElement }): React.ReactElement {
    const { onPin, pinned } = useWork()
    if (!onPin) return children
    if (card.bot) return <div className="min-w-0 flex-1 pr-7">{children}</div>
    const isPinned = pinned?.has(card.id) ?? false
    const Icon = isPinned ? PinOff : Pin
    const label = isPinned ? 'Unpin' : 'Pin'
    return (
        <div className="group/pin flex min-w-0 flex-1 items-center">
            {children}
            <Button iconOnly aria-label={`${label} ${card.name}`} title={label} aria-pressed={isPinned} data-work-pin={card.id}
                className="opacity-0 group-hover/pin:opacity-100 group-focus-within/pin:opacity-100"
                onClick={() => onPin(card.id)}><Icon /></Button>
        </div>
    )
}

export const SessionRow = React.memo(function SessionRow({ card }: { card: BoardCardModel }): React.ReactElement {
    const { display, onShow, onOpen, pinned, peekId } = useWork()
    const quiet = card.state === 'idle'
    return (
        <Pinnable card={card}>
            <button type="button" {...cardAttributes(card)} onClick={event => (pinned?.has(card.id) ? onOpen : onShow)(card.id, goes(event))} title={rowTitle(card, 'Click to open it beside the list')} className={clsx(ROW, 'h-10', peekId === card.id && 'bg-ds-selected')}>
                <BoardStatusIcon state={card.state} size={14} />
                <span className="flex w-44 shrink-0 items-center gap-2 min-w-0">
                    {card.bot && <BotFace bot={card.bot} size={18} />}
                    <span className={clsx(NAME, quiet ? 'text-ds-ink-2 !font-normal' : 'text-ds-ink')} data-board-card-name><Matched text={card.name} /></span>
                    <Marks card={card} />
                </span>
                <Words card={card} />
                <Extras card={card} />
                {display.leadName && <span className="w-32 shrink-0 truncate text-right text-gray-500" data-board-card-lead><Matched text={card.bot ? 'Bot' : card.leadName ?? ''} /></span>}
                {display.time && <span className={AGO} data-board-card-time>{card.ago}</span>}
            </button>
        </Pinnable>
    )
})

const BELOW_STATES: Array<Exclude<SessionScreenState, 'idle'>> = ['waiting', 'error', 'done', 'working']

function Below({ counts }: { counts: BelowCounts }): React.ReactElement | null {
    if (counts.total === 0) return null
    return (
        <span className="flex shrink-0 items-center gap-3 text-ds-ink-2" data-work-below={counts.total}>
            <span className="tabular-nums">{counts.total} below</span>
            {BELOW_STATES.filter(state => counts[state] > 0).map(state => (
                <span key={state} className="flex items-center gap-1" title={BOARD_STATE_LABELS[state]} data-work-below-state={state}>
                    <BoardStatusIcon state={state} size={12} /><b className="font-medium text-ds-ink tabular-nums">{counts[state]}</b>
                </span>
            ))}
        </span>
    )
}

/** A bot's row: awake with its session's words, or asleep. */
export function BotRow({ face, card, below, toDo, onOpen, onWake, waking, problem }: {
    face: BotFaceInfo
    card: BoardCardModel | null
    below: BelowCounts
    toDo: number
    onOpen: (id: string, go: boolean) => void
    onWake: () => void
    waking: boolean
    problem: string | null
}): React.ReactElement {
    const { display, peekId } = useWork()
    const name = face.displayName ?? face.name
    return (
        <button
            type="button"
            data-work-bot={face.hostName ? `${face.hostName}/${face.name}` : face.name}
            data-awake={card ? 'true' : 'false'}
            {...(card ? cardAttributes(card) : {})}
            onClick={event => (card ? onOpen(card.id, goes(event)) : onWake())}
            title={card ? rowTitle(card, below.total > 0 ? 'Click to open it with its sessions' : 'Click to open it beside the list') : `${botFaceTitle(face)} — asleep\nClick to wake it`}
            className={clsx(ROW, LINE, 'h-12', card && peekId === card.id && 'bg-ds-selected')}
        >
            <BotFace bot={face} size={24} awake={card !== null} />
            <span className="flex w-36 shrink-0 items-center gap-2 min-w-0">
                <span className={clsx(NAME, card ? 'text-ds-ink' : 'text-ds-ink-2 !font-normal')} data-board-card-name><Matched text={name} /></span>
                {card && (card.state === 'working' || card.state === 'error') && <BoardStatusIcon state={card.state} size={12} />}
                {card && <Marks card={card} />}
            </span>
            {problem ? <span className={clsx(WORDS, 'text-ds-danger')} role="alert">{problem}</span>
                : card ? <Words card={card} plain />
                : <span className={clsx(WORDS, 'text-gray-500')}>{waking ? 'Waking…' : 'Asleep'}</span>}
            {card && <Extras card={card} />}
            {display.counts && <Below counts={below} />}
            {display.counts && toDo > 0 && <span className="shrink-0 tabular-nums text-gray-500" data-work-todo={toDo}>{toDo} to do</span>}
            {display.time && <span className={AGO} data-board-card-time>{card?.ago ?? ''}</span>}
        </button>
    )
}

function MemberDots({ states }: { states: readonly SessionScreenState[] }): React.ReactElement | null {
    if (states.length === 0) return null
    const finished = states.filter(state => state === 'idle' || state === 'done').length
    return (
        <span className="flex shrink-0 items-center gap-1.5 text-gray-500" title={`${finished} of ${states.length} finished`} data-work-members={states.length}>
            {states.slice(0, DOTS_SHOWN).map((state, index) => <BoardStatusIcon key={index} state={state} size={13} />)}
            <span className="ml-1 tabular-nums">{finished}/{states.length}</span>
        </span>
    )
}

/** A lead's row in the list; `members`: the states of the sessions under it, the most urgent first. */
export function LeadRow({ card, members, onOpen }: { card: BoardCardModel; members: readonly SessionScreenState[]; onOpen: (id: string, go: boolean) => void }): React.ReactElement {
    const { display, peekId } = useWork()
    return (
        <Pinnable card={card}>
            <button type="button" data-work-lead={card.id} {...cardAttributes(card)} onClick={event => onOpen(card.id, goes(event))} title={rowTitle(card, members.length > 0 ? 'Click to open it with its sessions' : 'Click to open it beside the list')} className={clsx(ROW, 'h-11', peekId === card.id && 'bg-ds-selected')}>
                <BoardStatusIcon state={card.state} size={14} />
                <span className="flex w-44 shrink-0 items-center gap-1.5 min-w-0">
                    <Flag size={13} className="shrink-0 text-rose-400" />
                    <span className={clsx(NAME, 'text-ds-ink')} data-board-card-name><Matched text={card.name} /></span>
                    <Marks card={card} />
                </span>
                <Words card={card} />
                <Extras card={card} />
                {display.counts && <MemberDots states={members} />}
                {display.time && <span className={AGO} data-board-card-time>{card.ago}</span>}
            </button>
        </Pinnable>
    )
}

const TREE_STEP_PX = 24

/** `aside`: a row a filter would drop, kept to say whose the rows under it are. */
export function TreeRow({ row, card, members, isLead, aside, onToggle }: { row: WorkTreeRow; card: BoardCardModel; members: readonly SessionScreenState[]; isLead: boolean; aside?: boolean; onToggle?: (id: string) => void }): React.ReactElement {
    const { display, onShow, peekId } = useWork()
    const folds = onToggle && row.depth > 0 && row.below.length > 0
    const Chevron = row.open ? ChevronDown : ChevronRight
    return (
        <div className="relative flex items-center" style={{ paddingLeft: row.depth * TREE_STEP_PX }} data-work-tree-row={card.id} data-depth={row.depth} data-aside={aside ? 'true' : undefined}>
            {Array.from({ length: row.depth }, (_, level) => <i key={level} aria-hidden="true" className="absolute inset-y-0 w-px bg-white/10" style={{ left: level * TREE_STEP_PX + 18 }} />)}
            <span className="w-5 shrink-0">
                {folds && (
                    <button type="button" data-work-tree-fold={card.id} aria-expanded={row.open} aria-label={`${row.open ? 'Fold' : 'Unfold'} ${card.name}`} onClick={() => onToggle(card.id)} className="ds-focus grid size-5 place-items-center rounded text-gray-500 hover:bg-white/10 hover:text-ds-ink">
                        <Chevron size={13} />
                    </button>
                )}
            </span>
            <Pinnable card={card}>
                <button type="button" {...cardAttributes(card)} onClick={event => onShow(card.id, goes(event))} title={rowTitle(card, 'Click to open it beside the list')} className={clsx(ROW, 'h-9 !px-2 !gap-2', aside && 'opacity-60', peekId === card.id && 'bg-ds-selected')}>
                    {card.bot && <BotFace bot={card.bot} size={18} />}
                    <BoardStatusIcon state={card.state} size={14} />
                    {isLead && <Flag size={13} className="shrink-0 text-rose-400" />}
                    <span className={clsx(NAME, 'max-w-[45%] shrink-0', card.state === 'idle' ? 'text-ds-ink-2 !font-normal' : 'text-ds-ink')} data-board-card-name><Matched text={card.name} /></span>
                    <Marks card={card} />
                    <Words card={card} />
                    <Extras card={card} />
                    {display.counts && row.depth > 0 && <MemberDots states={members} />}
                    {display.time && <span className={AGO} data-board-card-time>{card.ago}</span>}
                </button>
            </Pinnable>
        </div>
    )
}
