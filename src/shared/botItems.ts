import { ITEM_STATES, ITEM_WORK_LIMITS, type ItemState } from './bots'
import type { Checklist } from './types'

/**
 * One checklist item given to a bot, as the sidebar's items list shows it — read from this Mac's checklists or from
 * another Mac's `GET /v1/checklist-items` (decision 0027, 2026-12-20).
 */
export interface BotItemView {
    checklistId: string
    checklistTitle: string
    itemId: string
    /** 1-based place in its checklist — the number «[Item #n …]» and `clim checklist` use. */
    n: number
    text: string
    state: ItemState
    wait: string | null
    /** `readAt`: when the person marked it read, null while unread. Absent: its Mac's app is from before that. */
    ask: { id: string | null; text: string; replies: string[]; at: number; readAt?: number | null } | null
    answer: { text: string; at: number } | null
    /** When it was done or canceled (canceled: the last change), else null. */
    closedAt: number | null
}

export interface BotItemSections {
    needsYou: BotItemView[]
    upNext: BotItemView[]
    /** The last few done or canceled, newest first. */
    done: BotItemView[]
    /** Done or canceled items not shown. */
    doneMore: number
}

/** A part of a bot's items list; the sidebar's counts open the list at one. */
export type BotItemsPart = 'needs-you' | 'up-next' | 'done'
export const BOT_ITEMS_PARTS: readonly BotItemsPart[] = ['needs-you', 'up-next', 'done']

/** Questions shown before «Show all»: with more, what is up next would be off the list's foot (d1831b21). */
export const BOT_ITEMS_QUESTIONS_SHOWN = 3
/** How many done or canceled items the list shows. */
export const BOT_ITEMS_DONE_SHOWN = 3
/** Items one answer from another Mac may carry — its checklists hold at most 100 checklists of 100 items. */
export const REMOTE_BOT_ITEMS_MAX = 500
const ID = /^[A-Za-z0-9_-]{1,64}$/
const TEXT_MAX = 200
const TITLE_MAX = 200

/** Up next: what runs now first, then what waits, then what is planned. */
const UP_NEXT_ORDER: readonly ItemState[] = ['working', 'waiting', 'planned']

/** Needs you (asked longest ago first), up next, and the last few done — the list as the sidebar draws it. */
export function botItemSections(items: readonly BotItemView[]): BotItemSections {
    const order = new Map(items.map((item, index) => [item, index]))
    const byOrder = (a: BotItemView, b: BotItemView): number => (order.get(a) ?? 0) - (order.get(b) ?? 0)
    const needsYou = items.filter((item) => item.state === 'needs_you').sort((a, b) => (a.ask?.at ?? 0) - (b.ask?.at ?? 0) || byOrder(a, b))
    const upNext = items
        .filter((item) => UP_NEXT_ORDER.includes(item.state))
        .sort((a, b) => UP_NEXT_ORDER.indexOf(a.state) - UP_NEXT_ORDER.indexOf(b.state) || byOrder(a, b))
    const closed = items.filter((item) => item.state === 'done' || item.state === 'canceled').sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0) || byOrder(a, b))
    return { needsYou, upNext, done: closed.slice(0, BOT_ITEMS_DONE_SHOWN), doneMore: Math.max(0, closed.length - BOT_ITEMS_DONE_SHOWN) }
}

/** This Mac's checklist items given to `bot`, in header order. */
export function botItemsOf(checklists: readonly Checklist[], bot: string): BotItemView[] {
    const rows: BotItemView[] = []
    for (const checklist of checklists) {
        checklist.items.forEach((item, index) => {
            if (item.assignee?.kind !== 'bot' || item.assignee.name !== bot) return
            const state: ItemState = item.doneAt ? 'done' : item.status ?? 'planned'
            rows.push({
                checklistId: checklist.id,
                checklistTitle: checklist.title,
                itemId: item.id,
                n: index + 1,
                text: item.text,
                state,
                wait: item.wait ?? null,
                ask: item.ask ? { id: item.ask.id ?? null, text: item.ask.text, replies: item.ask.replies, at: item.ask.at, readAt: item.ask.readAt ?? null } : null,
                answer: item.answer ? { text: item.answer.text, at: item.answer.at } : null,
                closedAt: item.doneAt ?? (state === 'canceled' ? item.updatedAt ?? null : null)
            })
        })
    }
    return rows
}

function text(value: unknown, max: number): string | null {
    if (typeof value !== 'string') return null
    return value.length > max ? `${value.slice(0, max - 1)}…` : value
}

function time(value: unknown): number | null {
    if (typeof value !== 'string') return null
    const at = Date.parse(value)
    return Number.isFinite(at) ? at : null
}

/**
 * The items in another Mac's `GET /v1/checklist-items?assignee=bot:<name>` answer, each checked again here — the answer
 * comes from another machine: ids, states, lengths and counts as this app's own limits, an item of another assignee
 * dropped.
 */
export function parseRemoteBotItems(body: unknown, bot: string): BotItemView[] {
    const raw = body && typeof body === 'object' ? (body as { items?: unknown }).items : undefined
    if (!Array.isArray(raw)) return []
    const rows: BotItemView[] = []
    const seen = new Set<string>()
    for (const entry of raw) {
        if (rows.length >= REMOTE_BOT_ITEMS_MAX) break
        if (!entry || typeof entry !== 'object') continue
        const item = entry as Record<string, unknown>
        const assignee = item.assignee as { kind?: unknown; name?: unknown } | null | undefined
        if (assignee?.kind !== 'bot' || assignee.name !== bot) continue
        if (typeof item.checklistId !== 'string' || !ID.test(item.checklistId) || typeof item.id !== 'string' || !ID.test(item.id)) continue
        const key = `${item.checklistId}:${item.id}`
        if (seen.has(key)) continue
        const state = (ITEM_STATES as readonly unknown[]).includes(item.status) ? (item.status as ItemState) : null
        const words = text(item.text, TEXT_MAX)
        if (!state || words === null) continue
        const n = typeof item.n === 'number' && Number.isInteger(item.n) && item.n > 0 && item.n <= 10_000 ? item.n : 0
        if (!n) continue
        seen.add(key)
        const ask = item.ask && typeof item.ask === 'object' ? (item.ask as Record<string, unknown>) : null
        const askText = ask ? text(ask.text, ITEM_WORK_LIMITS.askText) : null
        const replies = ask && Array.isArray(ask.replies)
            ? ask.replies.filter((reply): reply is string => typeof reply === 'string' && reply.trim().length > 0).slice(0, ITEM_WORK_LIMITS.replies).map((reply) => reply.slice(0, ITEM_WORK_LIMITS.reply))
            : []
        const answer = item.answer && typeof item.answer === 'object' ? (item.answer as Record<string, unknown>) : null
        const answerText = answer ? text(answer.text, ITEM_WORK_LIMITS.answer) : null
        rows.push({
            checklistId: item.checklistId,
            checklistTitle: text(item.checklistTitle, TITLE_MAX) ?? '',
            itemId: item.id,
            n,
            text: words,
            state,
            wait: text(item.wait, ITEM_WORK_LIMITS.wait),
            ask: ask && askText !== null
                ? { id: typeof ask.id === 'string' && ID.test(ask.id) ? ask.id : null, text: askText, replies, at: time(ask.at) ?? 0, ...('readAt' in ask ? { readAt: time(ask.readAt) } : {}) }
                : null,
            answer: answer && answerText !== null ? { text: answerText, at: time(answer.at) ?? 0 } : null,
            closedAt: state === 'done' ? time(item.doneAt) : state === 'canceled' ? time(item.updatedAt) : null
        })
    }
    return rows
}

/** What a list from another Mac says: its items, or why the last read failed (the last items kept). */
export interface RemoteBotItems {
    items: BotItemView[]
    problem: string | null
    /** The read the list comes from (epoch ms), null before the first one. */
    readAt: number | null
}

export type RemoteBotAnswerResult =
    | { ok: true }
    | { ok: false; message: string; /** The answer may have reached that Mac — read the list again before sending again. */ unknown?: true; /** That Mac got the answer and did not take it. */ refused?: true }
