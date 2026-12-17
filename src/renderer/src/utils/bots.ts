import type { Checklist, ChecklistItem, SessionScreenState } from '../../../shared/types'
import { isBotName, itemState, OPEN_ITEM_STATES, type BotView, type ItemState } from '../../../shared/bots'

/** Needs you rows shown before «Show N more» (Orca's needs-you-fold, MIT @04039cd44a). */
export const NEEDS_YOU_CAP = 5
/** Rows under a bot card's Up next. */
export const UP_NEXT_ROWS = 3
/** How often the Bots tab lists the bots folder while it is in front (a bot made over the API appears). */
export const BOTS_REFRESH_MS = 5000

/** One checklist item that is a bot's — where it lives and its number there. */
export interface BotItemRef {
    key: string
    checklistId: string
    checklistTitle: string
    itemId: string
    /** 1-based place in its checklist, the number «[Item #n …]» and `clim checklist` use. */
    n: number
    text: string
    state: ItemState
    bot: string
}

export interface NeedsYouRow extends BotItemRef {
    /** The question's first non-empty line. */
    question: string
    replies: string[]
    askedAt: number
    /** The question this row shows; the answer is sent for it and refused if it changed. */
    askId?: string
}

/** Every checklist item assigned to a bot, in header order (checklists as given, items as added). */
export function botItems(checklists: readonly Checklist[]): BotItemRef[] {
    const rows: BotItemRef[] = []
    for (const checklist of checklists) {
        checklist.items.forEach((item, index) => {
            if (item.assignee?.kind !== 'bot') return
            rows.push({
                key: `${checklist.id}:${item.id}`,
                checklistId: checklist.id,
                checklistTitle: checklist.title,
                itemId: item.id,
                n: index + 1,
                text: item.text,
                state: itemState(item),
                bot: item.assignee.name
            })
        })
    }
    return rows
}

export function firstLine(text: string): string {
    return text.split(/\r?\n/).map((line) => line.trim()).find((line) => line.length > 0) ?? ''
}

/**
 * Every bot's needs_you items: the question asked longest ago first (it has waited longest), then header order.
 * Items given to a session are the checklist panel's, not this tab's.
 */
export function needsYouRows(checklists: readonly Checklist[]): NeedsYouRow[] {
    const byKey = new Map<string, ChecklistItem>()
    for (const checklist of checklists) for (const item of checklist.items) byKey.set(`${checklist.id}:${item.id}`, item)
    const rows = botItems(checklists)
        .filter((row) => row.state === 'needs_you')
        .map((row, order) => {
            const ask = byKey.get(row.key)?.ask
            return { row: { ...row, question: firstLine(ask?.text ?? ''), replies: ask?.replies ?? [], askedAt: ask?.at ?? 0, askId: ask?.id }, order }
        })
    rows.sort((a, b) => a.row.askedAt - b.row.askedAt || a.order - b.order)
    return rows.map(({ row }) => row)
}

/**
 * Which rows show: the first five, then «Show N more» — but a fold never hides exactly one row (Orca's list-overflow:
 * that row shows instead). `expanded` shows them all.
 */
export function foldNeedsYou<T>(rows: readonly T[], expanded: boolean): { visible: T[]; hidden: number } {
    if (expanded || rows.length <= NEEDS_YOU_CAP + 1) return { visible: [...rows], hidden: 0 }
    return { visible: rows.slice(0, NEEDS_YOU_CAP), hidden: rows.length - NEEDS_YOU_CAP }
}

/** A bot's open items — the API's count (`BotView.openItems`, OPEN_ITEM_STATES): all but done and canceled. */
export function openItemCount(items: readonly BotItemRef[], bot: string): number {
    return items.filter((row) => row.bot === bot && OPEN_ITEM_STATES.includes(row.state)).length
}

/** A bot's Up next: what it is working on, then what is planned — each in checklist order. */
export function upNext(items: readonly BotItemRef[], bot: string, limit = UP_NEXT_ROWS): BotItemRef[] {
    const mine = items.filter((row) => row.bot === bot)
    return [...mine.filter((row) => row.state === 'working'), ...mine.filter((row) => row.state === 'planned')].slice(0, limit)
}

/** A bot card's state: its session's, or asleep when it has none. */
export type BotState = SessionScreenState | 'asleep'

export function botState(sessionId: string | null, stateOf: (id: string) => SessionScreenState | undefined): BotState {
    if (!sessionId) return 'asleep'
    return stateOf(sessionId) ?? 'idle'
}

/**
 * The session that is the bot's, read from the window's sessions (`TerminalSession.bot`): they change the moment a
 * session is marked, woken or closed, while the bots list is read only every few seconds.
 */
export function botSessionId(bot: string, sessions: ReadonlyArray<{ id: string; bot?: string }>): string | null {
    return sessions.find((session) => session.bot === bot)?.id ?? null
}

function sameMemory(a: BotView['memory'] | undefined, b: BotView['memory'] | undefined): boolean {
    if (!a || !b) return a === b
    return (
        a.lines === b.lines &&
        a.tidiedAt === b.tidiedAt &&
        a.canUndo === b.canUndo &&
        a.changedSinceTidy === b.changedSinceTidy &&
        (a.lastRefusal?.at ?? null) === (b.lastRefusal?.at ?? null)
    )
}

/** Same bots, homes, sessions and memory — a refresh that brings nothing new keeps the old list (no render). */
export function sameBots(a: readonly BotView[], b: readonly BotView[]): boolean {
    return (
        a.length === b.length &&
        a.every((bot, i) => bot.name === b[i].name && bot.home === b[i].home && bot.sessionId === b[i].sessionId && sameMemory(bot.memory, b[i].memory))
    )
}

/** Why a wake cannot go yet, or null. One line, not empty. */
export function wakePromptProblem(text: string): string | null {
    if (!text.trim()) return 'Write what the bot should do first.'
    if (/[\r\n]/.test(text)) return 'One line only.'
    return null
}

/** Why a new bot's name cannot be used, or null (the same rule as main's `isBotName`). */
export function botNameProblem(name: string, taken: readonly string[]): string | null {
    if (!name) return 'Name it first.'
    if (!isBotName(name)) return 'Lowercase letters, digits and dashes, up to 32 — the folder gets this name.'
    if (taken.includes(name)) return `A bot named ${name} already exists.`
    return null
}
