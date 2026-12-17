import type { ChecklistAssignee, ChecklistItem } from './types'

/**
 * Bot names and the work state of a checklist item ("bot item"). A bot's name becomes the name
 * of its home folder, so it stays to lowercase letters, digits and dashes.
 */
export const BOT_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/

export function isBotName(value: unknown): value is string {
    return typeof value === 'string' && BOT_NAME_PATTERN.test(value)
}

/** The six states of a checklist item, the same words as Orca's bot items. */
export const ITEM_STATES = ['planned', 'working', 'waiting', 'needs_you', 'done', 'canceled'] as const
export type ItemState = (typeof ITEM_STATES)[number]

export const OPEN_ITEM_STATES: readonly ItemState[] = ['planned', 'working', 'waiting', 'needs_you']

/** Longer text is refused, never cut: the details belong in a file the item names. */
export const ITEM_WORK_LIMITS = {
    doneMeans: 2_000,
    wait: 200,
    askText: 8_000,
    replies: 5,
    reply: 80,
    answer: 8_000
} as const

/** "needs-you" (the CLI's spelling) is read as needs_you. Null for anything else. */
export function parseItemState(value: unknown): ItemState | null {
    if (typeof value !== 'string') return null
    const word = value.trim().toLowerCase().replace(/-/g, '_')
    return (ITEM_STATES as readonly string[]).includes(word) ? (word as ItemState) : null
}

/** Checked (doneAt) is done; otherwise the stored status, planned when there is none. */
export function itemState(item: Pick<ChecklistItem, 'doneAt' | 'status'>): ItemState {
    if (item.doneAt !== undefined) return 'done'
    return item.status ?? 'planned'
}

export function isItemClosed(item: Pick<ChecklistItem, 'doneAt' | 'status'>): boolean {
    const state = itemState(item)
    return state === 'done' || state === 'canceled'
}

/**
 * An assignee as a caller wrote it: "bot:<name>", "session:<id>", or the stored object shape.
 * "none", "" and null clear it. Undefined when the value is neither.
 */
export function parseAssignee(value: unknown): ChecklistAssignee | null | undefined {
    if (value === null || value === '' || value === 'none') return null
    if (typeof value === 'string') {
        const at = value.indexOf(':')
        if (at < 0) return undefined
        const kind = value.slice(0, at).trim()
        const ref = value.slice(at + 1).trim()
        return parseAssignee(kind === 'bot' ? { kind, name: ref } : { kind, id: ref })
    }
    if (!value || typeof value !== 'object') return undefined
    const input = value as Record<string, unknown>
    if (input.kind === 'bot' && isBotName(input.name)) return { kind: 'bot', name: input.name }
    if (input.kind === 'session' && typeof input.id === 'string' && input.id.trim()) return { kind: 'session', id: input.id.trim() }
    return undefined
}

export function assigneeKey(assignee: ChecklistAssignee): string {
    return assignee.kind === 'bot' ? `bot:${assignee.name}` : `session:${assignee.id}`
}

export function sameAssignee(a: ChecklistAssignee | undefined, b: ChecklistAssignee): boolean {
    return a !== undefined && assigneeKey(a) === assigneeKey(b)
}

/**
 * What a checklist's progress shows: done of the items still meant to be done — a canceled item
 * drops out of both counts. Complete when every item is done or canceled.
 */
export function checklistProgress(items: ReadonlyArray<Pick<ChecklistItem, 'doneAt' | 'status'>>): { done: number; total: number; complete: boolean } {
    const counted = items.filter((item) => itemState(item) !== 'canceled')
    const done = counted.filter((item) => item.doneAt !== undefined).length
    return { done, total: counted.length, complete: items.length > 0 && items.every(isItemClosed) }
}
