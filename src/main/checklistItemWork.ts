import { randomUUID } from 'crypto'
import type { ChecklistAnswerWake, ChecklistAssignee, ChecklistItem } from '../shared/types'
import { isItemDue, ITEM_DUE_FORMAT } from '../shared/itemDue'
import { answerGoesTo, ITEM_STATES, ITEM_WORK_LIMITS, isItemClosed, itemState, parseAssignee, parseItemState, type ItemState, canSendAnswerAgain } from '../shared/bots'

/**
 * The work side of a checklist item — who does it, its state, what done means, what it waits
 * on, and the question it puts to the user (needs_you). Checks what a caller sent and applies
 * it to an item; the store saves. Text over a limit is refused, never cut.
 */

export interface ItemWorkPatch {
    assignee?: ChecklistAssignee | null
    status?: ItemState
    doneMeans?: string | null
    wait?: string | null
    due?: string | null
    ask?: { text: string; replies: string[] }
}

export type WorkErrorCode = 'bad_request' | 'ask_required' | 'not_needs_you' | 'ask_changed' | 'answer_pending'
export type WorkCheck<T> = ({ ok: true } & T) | { ok: false; code: WorkErrorCode; message: string }

/** The HTTP status of each refusal (Control API). */
export const WORK_ERROR_STATUS: Record<WorkErrorCode, number> = {
    bad_request: 400,
    ask_required: 400,
    not_needs_you: 409,
    ask_changed: 409,
    answer_pending: 409
}

/**
 * How long a wake still under way holds a new question back. A wake left "pending" by an app that quit
 * mid-way would otherwise block the item for good; opening a bot's session takes about a minute.
 */
export const ANSWER_PENDING_MAX_MS = 10 * 60_000

function bad(message: string): { ok: false; code: 'bad_request'; message: string } {
    return { ok: false, code: 'bad_request', message }
}

function oneLine(value: string): string {
    return value.replace(/\s+/g, ' ').trim()
}

/** `ask` as a caller sent it: `{ text, replies? }`, or the question alone as a string. */
export function checkAsk(value: unknown, replies?: unknown): WorkCheck<{ ask: { text: string; replies: string[] } }> {
    const input = typeof value === 'string' ? { text: value, replies } : value && typeof value === 'object' ? (value as Record<string, unknown>) : null
    if (!input) return bad('ask must be { text, replies? } or the question as a string')
    if (typeof input.text !== 'string' || !input.text.trim()) return bad('ask.text is required')
    const text = input.text.trim()
    if (text.length > ITEM_WORK_LIMITS.askText) return bad(`ask.text is longer than ${ITEM_WORK_LIMITS.askText} characters`)
    const list = input.replies === undefined || input.replies === null ? [] : input.replies
    if (!Array.isArray(list) || list.some((r) => typeof r !== 'string')) return bad('ask.replies must be a list of strings')
    const cleaned = (list as string[]).map(oneLine)
    if (cleaned.some((r) => !r)) return bad('a quick reply is empty')
    if (cleaned.length > ITEM_WORK_LIMITS.replies) return bad(`at most ${ITEM_WORK_LIMITS.replies} quick replies`)
    if (cleaned.some((r) => r.length > ITEM_WORK_LIMITS.reply)) return bad(`a quick reply is longer than ${ITEM_WORK_LIMITS.reply} characters`)
    if (new Set(cleaned).size !== cleaned.length) return bad('each quick reply needs its own words')
    return { ok: true, ask: { text, replies: cleaned } }
}

/**
 * The work fields of an item edit. An absent field stays as it is; null (or "") clears assignee,
 * doneMeans, wait and due. `ask` implies needs_you.
 */
export function checkItemWork(input: { assignee?: unknown; status?: unknown; doneMeans?: unknown; wait?: unknown; due?: unknown; ask?: unknown }): WorkCheck<{ patch: ItemWorkPatch }> {
    const patch: ItemWorkPatch = {}
    if (input.assignee !== undefined) {
        const assignee = parseAssignee(input.assignee)
        if (assignee === undefined) {
            return bad('assignee must be "bot:<name>" (lowercase letters, digits, dashes; at most 32), "session:<id>", or null')
        }
        patch.assignee = assignee
    }
    if (input.status !== undefined) {
        const status = parseItemState(input.status)
        if (!status) return bad(`status must be one of ${ITEM_STATES.join(', ')}`)
        patch.status = status
    }
    if (input.doneMeans !== undefined) {
        if (input.doneMeans === null || input.doneMeans === '') patch.doneMeans = null
        else if (typeof input.doneMeans !== 'string') return bad('doneMeans must be a string, or null to clear it')
        else if (input.doneMeans.trim().length > ITEM_WORK_LIMITS.doneMeans) return bad(`doneMeans is longer than ${ITEM_WORK_LIMITS.doneMeans} characters`)
        else patch.doneMeans = input.doneMeans.trim() || null
    }
    if (input.wait !== undefined) {
        if (input.wait === null || input.wait === '') patch.wait = null
        else if (typeof input.wait !== 'string') return bad('wait must be a string, or null to clear it')
        else if (oneLine(input.wait).length > ITEM_WORK_LIMITS.wait) return bad(`wait is longer than ${ITEM_WORK_LIMITS.wait} characters`)
        else patch.wait = oneLine(input.wait) || null
    }
    if (input.due !== undefined) {
        const due = typeof input.due === 'string' ? input.due.trim() : input.due
        if (due === null || due === '') patch.due = null
        else if (isItemDue(due)) patch.due = due
        else return bad(ITEM_DUE_FORMAT)
    }
    if (input.ask !== undefined) {
        const ask = checkAsk(input.ask)
        if (!ask.ok) return ask
        if (patch.status !== undefined && patch.status !== 'needs_you') return bad('ask goes with status needs_you')
        patch.ask = ask.ask
        patch.status = 'needs_you'
    }
    if (patch.status === 'needs_you' && !patch.ask) {
        return { ok: false, code: 'ask_required', message: 'needs_you needs the question: send ask { text, replies? } (checklist_ask)' }
    }
    if (patch.wait && patch.status !== undefined && patch.status !== 'waiting') return bad('wait goes with status waiting')
    return { ok: true, patch }
}

/** Moves an item to `state`. Checking keeps the first doneAt: "when was it finished" should not move. */
export function setItemState(item: ChecklistItem, state: ItemState, now: number): void {
    if (state === 'done') {
        if (item.doneAt === undefined) item.doneAt = now
        delete item.status
    } else {
        delete item.doneAt
        if (state === 'planned') delete item.status
        else item.status = state
    }
    if (state !== 'waiting') delete item.wait
}

/** Applies a checked patch to an item (a copy the store saves). A wait sent alone must find the item waiting. */
export function applyItemWork(item: ChecklistItem, patch: ItemWorkPatch, now: number, by?: string): WorkCheck<object> {
    const before = JSON.stringify(item)
    const state = patch.status ?? itemState(item)
    if (patch.wait && state !== 'waiting') return bad('wait goes with status waiting')
    if (patch.assignee === null) delete item.assignee
    else if (patch.assignee) item.assignee = patch.assignee
    if (patch.doneMeans === null) delete item.doneMeans
    else if (patch.doneMeans !== undefined) item.doneMeans = patch.doneMeans
    if (patch.due === null) delete item.due
    else if (patch.due !== undefined) item.due = patch.due
    if (patch.status) setItemState(item, patch.status, now)
    if (patch.ask) {
        // A new question drops the old answer — but not one still on its way to the assignee.
        const wake = item.answer?.wake
        if (wake?.status === 'pending' && now - wake.at < ANSWER_PENDING_MAX_MS) {
            return { ok: false, code: 'answer_pending', message: 'The last answer is still being passed to the assignee — ask again once it has arrived.' }
        }
        item.ask = { id: randomUUID(), ...patch.ask, at: now, ...(by ? { by } : {}) }
        delete item.answer
    }
    if (patch.wait === null) delete item.wait
    else if (patch.wait !== undefined) item.wait = patch.wait
    if (JSON.stringify(item) !== before) item.updatedAt = now
    return { ok: true }
}

/**
 * Marks the question of a needs_you item read, or unread again. The item stays needs_you and nobody is told. Marked again,
 * it keeps its first time.
 */
export function applyAskRead(item: ChecklistItem, read: boolean, now: number, expectedAskId?: string): WorkCheck<object> {
    if (itemState(item) !== 'needs_you' || !item.ask) {
        return { ok: false, code: 'not_needs_you', message: 'This item has no question waiting (its status is not needs_you).' }
    }
    if (expectedAskId !== undefined && item.ask.id !== expectedAskId) {
        return { ok: false, code: 'ask_changed', message: 'The question changed since you read it — read the new one first.' }
    }
    const { readAt, ...ask } = item.ask
    item.ask = read ? { ...ask, readAt: readAt ?? now } : ask
    return { ok: true }
}

export function checkAnswer(value: unknown): WorkCheck<{ text: string }> {
    if (typeof value !== 'string' || !value.trim()) return bad('text is required')
    const text = value.trim()
    if (text.length > ITEM_WORK_LIMITS.answer) return bad(`text is longer than ${ITEM_WORK_LIMITS.answer} characters`)
    return { ok: true, text }
}

/** The user's answer to a needs_you item: it goes back to working, the question stays beside the answer. The same words again: one more try for an answer that did not arrive. */
export function applyAnswer(item: ChecklistItem, text: string, client: string, now: number, expectedAskId?: string, anyway = false): WorkCheck<object> {
    // `anyway` is the person's own press in the app, after a look at the session: it may go twice, and only they can tell.
    const again = item.answer?.text === text && (canSendAnswerAgain(item) || (anyway && item.answer.wake?.status === 'failed' && !isItemClosed(item)))
    if (itemState(item) !== 'needs_you' && !again) {
        return { ok: false, code: 'not_needs_you', message: 'This item is not waiting for an answer (its status is not needs_you).' }
    }
    if (expectedAskId !== undefined && item.ask?.id !== expectedAskId) {
        return { ok: false, code: 'ask_changed', message: 'The question changed since you read it — read the new one and answer again.' }
    }
    // saved with the answer: one the app quit on before it was sent must not look like one that arrived
    const wake: ChecklistAnswerWake = answerGoesTo(item)
        ? { status: 'pending', at: now }
        : { status: 'failed', note: 'Nobody to send it to: assign the item first.', resend: true, at: now }
    if (again) {
        item.answer = { ...item.answer!, wake }
        return { ok: true }
    }
    item.answer = { id: randomUUID(), text, at: now, client, wake }
    item.status = 'working'
    item.updatedAt = now
    return { ok: true }
}
