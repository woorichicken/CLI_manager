import { isItemClosed } from './bots'
import type { ChecklistItem } from './types'

/** A checklist item's deadline: a local day, `YYYY-MM-DD`, or a local minute, `YYYY-MM-DD HH:MM`. Kept as written on every Mac. */

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/

export const ITEM_DUE_FORMAT = 'due must be YYYY-MM-DD or YYYY-MM-DD HH:MM, or null to clear it'

/** True for a real calendar date written YYYY-MM-DD (2026-02-30 is refused). In UTC: a place can have skipped a day that others had. */
export function isDueDate(value: string): boolean {
    const match = DAY.exec(value)
    if (!match) return false
    const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])]
    const date = new Date(Date.UTC(year, month - 1, day))
    return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

export function isItemDue(value: unknown): value is string {
    if (typeof value !== 'string' || !isDueDate(value.slice(0, 10))) return false
    return value.length === 10 || (value[10] === ' ' && TIME.test(value.slice(11)))
}

/** The local minute as `YYYY-MM-DD HH:MM`: what a deadline is compared with. */
export function localMinute(date = new Date()): string {
    const pad = (n: number): string => String(n).padStart(2, '0')
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** A day without a time ends after every time of that day. */
const endOf = (due: string): string => (due.length === 10 ? `${due} 24:00` : due)

export const isItemDuePast = (due: string, now: string): boolean => endOf(due) <= now

/** What to do next: open items by nearest deadline, open ones without one, then the done and canceled — equal ones as they were. */
export function itemsByDue<T extends Pick<ChecklistItem, 'due' | 'doneAt' | 'status'>>(items: readonly T[]): T[] {
    const key = (item: T): string => (isItemClosed(item) ? '~~' : item.due ? endOf(item.due) : '~')
    return [...items].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0))
}
