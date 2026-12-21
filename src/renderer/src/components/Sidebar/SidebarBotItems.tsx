import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Bot, ListChecks, X } from 'lucide-react'
import clsx from 'clsx'
import { botItemSections, type BotItemView } from '../../../../shared/botItems'
import type { ItemState } from '../../../../shared/bots'
import { MENU_Z_INDEX } from '../../constants/styles'
import { formatAgo } from '../../utils/board'
import { ItemAskBox } from '../Checklists/ItemAskBox'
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

export type BotAnswer = (item: BotItemView, text: string) => Promise<{ ok: true } | { ok: false; message: string }>

interface SidebarBotItemsProps {
    anchor: DOMRect
    bot: string
    /** A bot on another Mac: its host's mark in the head, and its items are that Mac's. */
    host?: { host: string; hostName: string }
    /** Null while the first read is under way. */
    items: BotItemView[] | null
    /** Why the last read failed — the last items are kept. */
    problem: string | null
    onAnswer: BotAnswer
    /** This Mac's items open in the header checklist panel; another Mac's checklists are not here. */
    onOpenChecklist?: (checklistId: string) => void
    onClose: () => void
}

function ItemLine({ item, onOpenChecklist, now }: { item: BotItemView; onOpenChecklist?: (checklistId: string) => void; now: number }): React.ReactElement {
    const closed = item.state === 'done' || item.state === 'canceled'
    const ago = closed ? formatAgo(item.closedAt ?? undefined, now) : ''
    const body = (
        <>
            <span className={clsx('shrink-0 rounded px-1 h-4 text-[10px] leading-4', STATE_PILL[item.state])} data-bot-item-state={item.state}>{STATE_LABEL[item.state]}</span>
            <span className="min-w-0 flex-1">
                <span className={clsx('block truncate text-[12px]', closed ? 'text-gray-500 line-through decoration-gray-600' : 'text-gray-200')} title={item.text}>
                    <span className="text-gray-500 tabular-nums">#{item.n}</span> {item.text}
                </span>
                <span className="block truncate text-[10.5px] text-gray-500" title={item.checklistTitle}>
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

function Heading({ children, count, name }: { children: React.ReactNode; count: number; name: string }): React.ReactElement {
    return (
        <div className="mt-2 mb-0.5 px-1 text-[10.5px] font-semibold uppercase tracking-wide text-gray-500" data-bot-items-heading={name}>
            {children} <span className="tabular-nums font-normal">({count})</span>
        </div>
    )
}

/**
 * A bot's work list (decision 0027, 2026-12-20): what waits on the person — each question with its quick replies and
 * a box for an answer in the person's own words — then what is up next (working, waiting, planned) and the last few done.
 * Opened from the count on the bot's row, beside the row; the row's press still talks to the bot. For a bot on another
 * Mac the items and the answers are that Mac's.
 */
export function SidebarBotItems({ anchor, bot, host, items, problem, onAnswer, onOpenChecklist, onClose }: SidebarBotItemsProps): React.ReactElement {
    const ref = useCloseOnOutside(onClose)
    const sections = useMemo(() => botItemSections(items ?? []), [items])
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
        const target = ref.current?.querySelector<HTMLElement>('[data-testid="checklist-item-reply"], [data-testid="checklist-item-answer-input"]') ?? ref.current?.querySelector<HTMLElement>('[data-bot-items-close]')
        target?.focus()
    }, [items, ref])

    return createPortal(
        <div
            ref={ref}
            role="dialog"
            aria-label={`${bot}'s items`}
            data-bot-items={host ? `${host.hostName}/${bot}` : bot}
            className="fixed rounded-lg border border-white/10 bg-[#1b1b22] shadow-2xl overflow-y-auto p-2 text-gray-200"
            style={{ left, top, width, maxHeight: window.innerHeight - VIEWPORT_MARGIN_PX * 2, zIndex: MENU_Z_INDEX }}
        >
            <div className="flex items-center gap-1.5 px-1">
                <Bot size={14} className="text-sky-300 shrink-0" />
                <span className="font-medium text-[13px] truncate">{bot}</span>
                {host && <RemoteHostMark host={host.host} />}
                <span className="flex-1" />
                <button type="button" data-bot-items-close onClick={onClose} title="Close (Esc)" aria-label="Close" className="p-0.5 rounded text-gray-400 hover:text-white hover:bg-white/10">
                    <X size={13} />
                </button>
            </div>
            {problem && <p className="mt-1 px-1 text-[10.5px] text-amber-300" role="alert" data-bot-items-problem>{items && items.length > 0 ? `Last list shown — ${problem}` : problem}</p>}
            {items === null && !problem && <p className="mt-2 px-1 text-[11px] text-gray-500" data-bot-items-loading>Reading {host ? `${host.hostName}'s` : 'the'} checklists…</p>}
            {empty && !problem && (
                <p className="mt-2 px-1 text-[11px] text-gray-500" data-bot-items-empty>
                    No items for {bot} yet. Give it work as a checklist item assigned to <span className="font-mono">bot:{bot}</span>.
                </p>
            )}
            {sections.needsYou.length > 0 && (
                <section data-bot-items-section="needs-you">
                    <Heading count={sections.needsYou.length} name="needs-you">Needs you</Heading>
                    {sections.needsYou.map((item) => (
                        <div key={`${item.checklistId}:${item.itemId}`} className="mb-1.5">
                            <ItemLine item={item} onOpenChecklist={onOpenChecklist} now={now} />
                            {item.ask && (
                                <ItemAskBox
                                    checklistId={item.checklistId}
                                    itemId={item.itemId}
                                    ask={{ id: item.ask.id ?? undefined, text: item.ask.text, replies: item.ask.replies, at: item.ask.at }}
                                    onAnswer={(text) => onAnswer(item, text)}
                                />
                            )}
                        </div>
                    ))}
                </section>
            )}
            {sections.upNext.length > 0 && (
                <section data-bot-items-section="up-next">
                    <Heading count={sections.upNext.length} name="up-next">Up next</Heading>
                    {sections.upNext.map((item) => <ItemLine key={`${item.checklistId}:${item.itemId}`} item={item} onOpenChecklist={onOpenChecklist} now={now} />)}
                </section>
            )}
            {sections.done.length > 0 && (
                <section data-bot-items-section="done">
                    <Heading count={sections.done.length + sections.doneMore} name="done">Recently done</Heading>
                    {sections.done.map((item) => <ItemLine key={`${item.checklistId}:${item.itemId}`} item={item} onOpenChecklist={onOpenChecklist} now={now} />)}
                    {sections.doneMore > 0 && <p className="px-1 text-[10.5px] text-gray-500" data-bot-items-done-more={sections.doneMore}>and {sections.doneMore} more</p>}
                </section>
            )}
            {onOpenChecklist && items && items.length > 0 && (
                <p className="mt-2 px-1 flex items-center gap-1 text-[10.5px] text-gray-500">
                    <ListChecks size={11} /> A row opens its checklist.
                </p>
            )}
        </div>,
        document.body
    )
}
