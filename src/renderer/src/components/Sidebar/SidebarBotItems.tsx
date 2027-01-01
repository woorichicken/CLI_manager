import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Button } from '../ui'
import { createPortal } from 'react-dom'
import { Bot, ChevronDown, ChevronRight, ListChecks, X } from 'lucide-react'
import clsx from 'clsx'
import { BOT_ITEMS_QUESTIONS_SHOWN, botItemSections, type BotItemsPart, type BotItemView } from '../../../../shared/botItems'
import type { ItemState } from '../../../../shared/bots'
import { MENU_Z_INDEX } from '../../constants/styles'
import { useFoldedBotItems } from '../../hooks/useFoldedBotItems'
import { formatAgo } from '../../utils/board'
import { ItemAskBox, ItemKeptAnswer } from '../Checklists/ItemAskBox'
import { answerDrafts, answerKey, type Answered } from '../../utils/answerDrafts'
import { RemoteHostMark } from '../RemoteHostMark'
import { useCloseOnOutside } from './ContextMenus'

const POPOVER_WIDTH_PX = 340
const VIEWPORT_MARGIN_PX = 8
/** The list opens beside the row it belongs to, this far from it. */
const ANCHOR_GAP_PX = 6

const STATE_LABEL: Record<ItemState, string> = {
    planned: 'Planned',
    working: 'Working',
    waiting: 'Waiting',
    needs_you: 'Needs you',
    done: 'Done',
    canceled: 'Canceled'
}
const STATE_PILL: Record<ItemState, string> = {
    planned: 'bg-white/5 text-gray-400',
    working: 'bg-sky-500/15 text-sky-200',
    waiting: 'bg-white/10 text-gray-300',
    needs_you: 'bg-amber-500/20 text-amber-200',
    done: 'bg-emerald-500/10 text-emerald-300',
    canceled: 'bg-white/5 text-gray-500'
}

/** `keepsBox`: with these items, the box the answer came from is still drawn. */
export type BotAnswer = (item: BotItemView, text: string, keepsBox: (items: readonly BotItemView[]) => boolean) => Promise<Answered>

interface SidebarBotItemsProps {
    anchor: DOMRect
    bot: string
    /** A bot on another Mac: its host's mark in the head, and its items are that Mac's. */
    host?: { hostId: string; host: string; hostName: string }
    /** The part whose count was pressed: unfolded and in view. Absent from the menu's Items…. */
    openedAt?: BotItemsPart
    /** Null while the first read is under way. */
    items: BotItemView[] | null
    /** Why the last read failed — the last items are kept. */
    problem: string | null
    onAnswer: BotAnswer
    /** On another Mac: marks the question read there. */
    onRead?: (item: BotItemView, read: boolean) => Promise<{ ok: true } | { ok: false; message: string }>
    /** This Mac's items open in the Checklists tab; another Mac's checklists are not here. */
    onOpenChecklist?: (checklistId: string) => void
    onClose: () => void
}

function ItemLine({ item, onOpenChecklist, now }: { item: BotItemView; onOpenChecklist?: (checklistId: string) => void; now: number }): React.ReactElement {
    const closed = item.state === 'done' || item.state === 'canceled'
    const ago = closed ? formatAgo(item.closedAt ?? undefined, now) : ''
    const body = (
        <>
            <span className={clsx('shrink-0 rounded px-1 h-4 text-ds-meta leading-4', STATE_PILL[item.state])} data-bot-item-state={item.state}>{STATE_LABEL[item.state]}</span>
            <span className="min-w-0 flex-1">
                <span className={clsx('block truncate text-ds-control', closed ? 'text-gray-500 line-through decoration-gray-600' : 'text-gray-200')} title={item.text}>
                    <span className="text-gray-500 tabular-nums">#{item.n}</span> {item.text}
                </span>
                <span className="block truncate text-ds-meta text-gray-500" title={item.checklistTitle}>
                    {item.checklistTitle}
                    {item.state === 'waiting' && item.wait ? ` · waiting on ${item.wait}` : ''}
                    {ago ? ` · ${ago === 'now' ? 'just now' : `${ago} ago`}` : ''}
                </span>
            </span>
        </>
    )
    const props = { 'data-bot-item': `${item.checklistId}:${item.itemId}` }
    if (!onOpenChecklist) return <div {...props} className="flex items-start gap-1.5 px-1 py-1">{body}</div>
    return (
        <button type="button" {...props} onClick={() => onOpenChecklist(item.checklistId)} title={`Open «${item.checklistTitle}»`} className="w-full text-left flex items-start gap-1.5 px-1 py-1 rounded hover:bg-white/5">
            {body}
        </button>
    )
}

const PART_LABEL: Record<BotItemsPart, string> = { 'needs-you': 'Needs you', 'up-next': 'Up next', done: 'Recently done' }

function Part({ name, count, waits = false, folded, onToggle, children }: { name: BotItemsPart; count: number; waits?: boolean; folded: boolean; onToggle: (part: BotItemsPart) => void; children: React.ReactNode }): React.ReactElement {
    const Chevron = folded ? ChevronRight : ChevronDown
    return (
        <section data-bot-items-section={name} data-folded={folded ? 'true' : undefined}>
            <button
                type="button"
                data-bot-items-heading={name}
                aria-expanded={!folded}
                onClick={() => onToggle(name)}
                className="mt-1.5 mb-0.5 w-full flex items-center gap-1 px-1 py-0.5 rounded text-left text-ds-meta font-semibold uppercase tracking-wide text-gray-500 hover:bg-white/5 hover:text-gray-300"
            >
                <Chevron size={11} className="shrink-0" aria-hidden="true" />
                <span>{PART_LABEL[name]} <span className={clsx('tabular-nums font-normal', waits && 'text-amber-300')}>({count})</span></span>
            </button>
            {!folded && children}
        </section>
    )
}

/**
 * A bot's work list (decision 0027, 2026-12-20): what waits on the person — each question with its quick replies and
 * a box for an answer in the person's own words — then what is up next (working, waiting, planned; its 0 is said too,
 * 9d5a3314) and the last few done. Each part folds, for every bot and the next time (d1831b21); past three questions the
 * rest wait behind «Show all», so what is up next stays on the list. Opened from a count on the bot's row, beside the
 * row; the row's press still talks to the bot. For a bot on another Mac the items and the answers are that Mac's.
 */
export function SidebarBotItems({ anchor, bot, host, openedAt, items, problem, onAnswer, onRead, onOpenChecklist, onClose }: SidebarBotItemsProps): React.ReactElement {
    const ref = useCloseOnOutside(onClose)
    const sections = useMemo(() => botItemSections(items ?? []), [items])
    const { isFolded, toggle } = useFoldedBotItems(openedAt ?? null)
    const [allQuestions, setAllQuestions] = useState(false)
    const answers = answerDrafts.useAll()
    // a question asked again goes to the end: one being answered stays in sight there, also once its words are taken out
    const answering = useRef(new Set<string>())
    const keyOf = (item: BotItemView): string => answerKey(host?.hostId, item.checklistId, item.itemId)
    const isDrawn = (item: BotItemView, at: number): boolean => allQuestions || at < BOT_ITEMS_QUESTIONS_SHOWN || answering.current.has(keyOf(item))
    const isDrawnNow = useRef(isDrawn)
    isDrawnNow.current = isDrawn
    const questions = sections.needsYou.filter((item, at) => {
        const kept = answers.get(keyOf(item))
        if (kept?.text.trim() || kept?.status.maybe.length) answering.current.add(keyOf(item))
        return isDrawn(item, at)
    })
    const keepsBoxOf = (item: BotItemView) => (next: readonly BotItemView[]): boolean =>
        botItemSections(next).needsYou.some((entry, at) => entry.ask !== null && keyOf(entry) === keyOf(item) && isDrawnNow.current(entry, at))
    const itemLine = (item: BotItemView): React.ReactElement => (
        <React.Fragment key={`${item.checklistId}:${item.itemId}`}>
            <ItemLine item={item} onOpenChecklist={onOpenChecklist} now={now} />
            <ItemKeptAnswer owner={host?.hostId} checklistId={item.checklistId} itemId={item.itemId} saved={item.answer?.text} />
        </React.Fragment>
    )
    const [now] = useState(() => Date.now())
    const width = Math.min(POPOVER_WIDTH_PX, window.innerWidth - VIEWPORT_MARGIN_PX * 2)
    const roomRight = window.innerWidth - anchor.right - ANCHOR_GAP_PX - VIEWPORT_MARGIN_PX >= width
    const left = roomRight ? anchor.right + ANCHOR_GAP_PX : Math.max(VIEWPORT_MARGIN_PX, Math.min(anchor.left, window.innerWidth - width - VIEWPORT_MARGIN_PX))
    const wantTop = roomRight ? anchor.top : anchor.bottom + ANCHOR_GAP_PX
    const [top, setTop] = useState(wantTop)
    useLayoutEffect(() => {
        const height = ref.current?.offsetHeight ?? 0
        setTop(Math.max(VIEWPORT_MARGIN_PX, Math.min(wantTop, window.innerHeight - height - VIEWPORT_MARGIN_PX)))
    })
    const empty = items !== null && items.length === 0
    // the keys come into the list as it opens — on the first quick reply once there is one (Tab walks on from there)
    const placedFocus = useRef(false)
    useEffect(() => {
        if (placedFocus.current || items === null) return
        placedFocus.current = true
        if (openedAt === 'up-next') {
            const heading = ref.current?.querySelector<HTMLElement>('[data-bot-items-heading="up-next"]')
            heading?.focus({ preventScroll: true })
            heading?.scrollIntoView({ block: 'nearest' })
            return
        }
        const target = ref.current?.querySelector<HTMLElement>('[data-testid="checklist-item-reply"], [data-testid="checklist-item-answer-input"]') ?? ref.current?.querySelector<HTMLElement>('[data-bot-items-close]')
        target?.focus()
    }, [items, openedAt, ref])

    return createPortal(
        <div
            ref={ref}
            role="dialog"
            aria-label={`${bot}'s items`}
            data-bot-items={host ? `${host.hostName}/${bot}` : bot}
            className="fixed no-drag rounded-lg border border-white/10 bg-ds-surface shadow-2xl overflow-y-auto p-2 text-gray-200"
            style={{ left, top, width, maxHeight: window.innerHeight - VIEWPORT_MARGIN_PX * 2, zIndex: MENU_Z_INDEX }}
        >
            <div className="flex items-center gap-1.5 px-1">
                <Bot size={14} className="text-sky-300 shrink-0" />
                <span className="font-medium text-ds-control truncate">{bot}</span>
                {host && <RemoteHostMark host={host.host} />}
                <span className="flex-1" />
                <button type="button" data-bot-items-close onClick={onClose} title="Close (Esc)" aria-label="Close" className="p-0.5 rounded text-gray-400 hover:text-white hover:bg-white/10">
                    <X size={13} />
                </button>
            </div>
            {problem && <p className="mt-1 px-1 text-ds-meta text-amber-300" role="alert" data-bot-items-problem>{items && items.length > 0 ? `Last list shown — ${problem}` : problem}</p>}
            {items === null && !problem && <p className="mt-2 px-1 text-ds-meta text-gray-500" data-bot-items-loading>Reading {host ? `${host.hostName}'s` : 'the'} checklists…</p>}
            {sections.needsYou.length > 0 && (
                <Part name="needs-you" count={sections.needsYou.length} waits={sections.needsYou.some((item) => !item.ask?.readAt)} folded={isFolded('needs-you')} onToggle={toggle}>
                    {questions.map((item) => (
                        <div key={`${item.checklistId}:${item.itemId}`} className="mb-1.5">
                            <ItemLine item={item} onOpenChecklist={onOpenChecklist} now={now} />
                            {item.ask && (
                                <ItemAskBox
                                    owner={host?.hostId}
                                    checklistId={item.checklistId}
                                    itemId={item.itemId}
                                    ask={{ id: item.ask.id ?? undefined, text: item.ask.text, replies: item.ask.replies, at: item.ask.at, readAt: item.ask.readAt }}
                                    onAnswer={(text) => onAnswer(item, text, keepsBoxOf(item))}
                                    onRead={onRead && item.ask.readAt !== undefined ? (read) => onRead(item, read) : undefined}
                                />
                            )}
                        </div>
                    ))}
                    {questions.length < sections.needsYou.length && (
                        <Button data-bot-items-all-questions onClick={() => setAllQuestions(true)} className="my-1">
                            Show all {sections.needsYou.length} questions
                        </Button>
                    )}
                </Part>
            )}
            {items !== null && !(problem && empty) && (
                <Part name="up-next" count={sections.upNext.length} folded={isFolded('up-next')} onToggle={toggle}>
                    {sections.upNext.length === 0 && (
                        <p className="px-1 text-ds-meta text-gray-500" data-bot-items-empty>
                            Nothing to do yet. Give {bot} work as a checklist item assigned to <span className="font-mono">bot:{bot}</span>.
                        </p>
                    )}
                    {sections.upNext.map((item) => itemLine(item))}
                </Part>
            )}
            {sections.done.length > 0 && (
                <Part name="done" count={sections.done.length + sections.doneMore} folded={isFolded('done')} onToggle={toggle}>
                    {sections.done.map((item) => itemLine(item))}
                    {sections.doneMore > 0 && <p className="px-1 text-ds-meta text-gray-500" data-bot-items-done-more={sections.doneMore}>and {sections.doneMore} more</p>}
                </Part>
            )}
            {onOpenChecklist && items && items.length > 0 && (
                <p className="mt-2 px-1 flex items-center gap-1 text-ds-meta text-gray-500">
                    <ListChecks size={11} /> A row opens its checklist.
                </p>
            )}
        </div>,
        document.body
    )
}
