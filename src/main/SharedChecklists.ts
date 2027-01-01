import type { ItemState } from '../shared/bots'
import type { OwnerAnswer } from '../shared/sharedCrons'
import { isItemDue } from '../shared/itemDue'
import { carriesItemDue, CHECKLIST_ITEM_DUE_FEATURE, CHECKLIST_ITEM_DUE_UNSUPPORTED, CHECKLIST_READ_UNSUPPORTED, CHECKLIST_STAR_UNSUPPORTED, hasFeature, isChecklistStarOnly, isOlderForRead, type ChecklistEdit, type ChecklistSaved, type WholeChecklist } from '../shared/sharedChecklists'
import type { SharedItem } from '../shared/sharedWork'
import type { Checklist, ChecklistItem } from '../shared/types'
import { checkChecklistInput, cleanText } from './ChecklistStore'
import type { OwnerCallResult, OwnerRequest } from './OwnerCalls'

export const CHECKLIST_TAGS_UNSUPPORTED = 'Update CLI Manager on the other Mac to use checklist tags. Nothing was changed.'

const ID = /^[A-Za-z0-9_-]{1,64}$/

export interface SharedChecklistsDeps {
    ask(macId: string, request: OwnerRequest): Promise<OwnerCallResult>
    read(macId: string, path: string): Promise<OwnerCallResult>
    /** The other Macs' checklists as copied here. */
    copies(): Array<{ owner: string; ownerName: string; item: Extract<SharedItem, { kind: 'checklist' }> }>
    /** The name that Mac has in Remote hosts here, which `/v1/hosts/<name>` takes; none when it is not listed. */
    hostName?(macId: string): string | undefined
}

/** `ref`: what its own Mac finds it by. `id`, `macName`: for a call that takes no title. `sameId`: not even the id tells them apart. */
export type ChecklistElsewhere = { macId: string; macName: string; id: string; ref: string } | { ambiguous: string[]; sameId?: true } | null

const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' ? (value as Record<string, unknown>) : {})
const text = (value: unknown, max = 8_000): string | undefined => (typeof value === 'string' && value ? value.slice(0, max) : undefined)
const at = (value: unknown): number | undefined => {
    const time = typeof value === 'string' ? Date.parse(value) : NaN
    return Number.isFinite(time) ? time : undefined
}

function readItem(value: unknown): ChecklistItem | null {
    const raw = record(value)
    if (typeof raw.id !== 'string' || !ID.test(raw.id) || typeof raw.text !== 'string') return null
    const who = record(raw.assignee)
    const ask = record(raw.ask)
    const answer = record(raw.answer)
    const status = raw.status as ItemState
    const askText = text(ask.text)
    const answerText = text(answer.text)
    const doneMeans = text(raw.doneMeans)
    const wait = text(raw.wait)
    return {
        id: raw.id, text: raw.text.slice(0, 1_000), createdAt: 0,
        ...(raw.done === true ? { doneAt: at(raw.doneAt) ?? 1 } : {}),
        ...(status === 'working' || status === 'waiting' || status === 'needs_you' || status === 'canceled' ? { status } : {}),
        ...(who.kind === 'bot' && typeof who.name === 'string' ? { assignee: { kind: 'bot', name: who.name.slice(0, 64) } as const } : {}),
        ...(who.kind === 'session' && typeof who.id === 'string' ? { assignee: { kind: 'session', id: who.id.slice(0, 64) } as const } : {}),
        ...(doneMeans ? { doneMeans } : {}), ...(wait ? { wait } : {}), ...(isItemDue(raw.due) ? { due: raw.due } : {}),
        ...(askText ? { ask: { ...(typeof ask.id === 'string' ? { id: ask.id.slice(0, 64) } : {}), text: askText, replies: Array.isArray(ask.replies) ? ask.replies.slice(0, 5).flatMap((reply) => text(reply, 80) ?? []) : [], at: at(ask.at) ?? 0, ...('readAt' in ask ? { readAt: at(ask.readAt) ?? null } : {}) } } : {}),
        ...(answerText ? { answer: { text: answerText, at: at(answer.at) ?? 0, client: text(answer.client, 64) ?? '',
            ...(answer.recordedInSession === true ? { recordedInSession: true as const } : {}) } } : {})
    }
}

/** A checklist as its own Mac's API gives it, in the shape the panel draws; null when it is not one. */
export function readOwnerChecklist(value: unknown): Checklist | null {
    const raw = record(value)
    if (typeof raw.id !== 'string' || !ID.test(raw.id) || typeof raw.title !== 'string' || !Array.isArray(raw.items)) return null
    const due = text(raw.due, 10)
    const checked = checkChecklistInput({ tags: raw.tags }, { requireTitle: false })
    return {
        ...(typeof raw.starred === 'boolean' ? { starred: raw.starred } : {}),
        ...(checked.ok && checked.tags ? { tags: checked.tags } : {}),
        id: raw.id, title: raw.title.slice(0, 1_000), items: raw.items.slice(0, 500).map(readItem).filter((item): item is ChecklistItem => !!item),
        createdAt: at(raw.createdAt) ?? 0, updatedAt: at(raw.updatedAt) ?? 0, client: text(raw.client, 64) ?? '', ...(due ? { due } : {})
    }
}

/**
 * Another Mac's checklists, looked at and changed from here (decision 0034 slice 4): everything is asked of the Mac that
 * owns the checklist, an item at a time, so two people checking two items never overwrite each other.
 */
export class SharedChecklists {
    constructor(private readonly deps: SharedChecklistsDeps) {}

    async whole(macId: unknown, checklistId: unknown): Promise<OwnerAnswer<WholeChecklist>> {
        if (!isId(macId) || !isId(checklistId)) return NOT_ONE
        const answer = await this.deps.read(macId, `/v1/checklists/${checklistId}`)
        if (!answer.ok) return { ok: false, message: answer.message }
        const body = record(answer.body)
        const checklist = readOwnerChecklist(body.checklist)
        // the owner looks by title too: one named like a removed one's id is not that one
        if (checklist?.id !== checklistId || !isRev(body.rev) || !isRev(body.headRev)) return NOT_ONE
        const itemRevs = Object.fromEntries(checklist.items.flatMap((item) => {
            const rev = record(body.itemRevs)[item.id]
            return isRev(rev) ? [[item.id, rev]] : []
        }))
        const duesUnknown = (record(body.checklist).items as unknown[]).some((item) => !('due' in record(item)))
        return { ok: true, value: { checklist, ...(duesUnknown && { duesUnknown }), revs: { rev: body.rev, headRev: body.headRev, itemRevs } } }
    }

    async edit(macId: unknown, checklistId: unknown, edit: unknown, rev: unknown): Promise<OwnerAnswer<ChecklistSaved | null>> {
        const request = isId(macId) && isId(checklistId) ? requestOf(checklistId, edit as ChecklistEdit) : null
        if (!request) return NOT_ONE
        const patch = record(request.body)
        const { tags, starred } = patch
        if (isChecklistStarOnly(patch)) {
            rev = undefined
            const answer = await this.deps.read(macId as string, request.path)
            if (!answer.ok) return { ok: false, message: answer.message }
            if (readOwnerChecklist(record(answer.body).checklist)?.starred === undefined) return { ok: false, message: CHECKLIST_STAR_UNSUPPORTED }
        } else if (tags !== undefined || starred !== undefined) {
            if (!isRev(rev)) return { ok: false, message: 'Read the checklist before editing it.' }
            const whole = await this.whole(macId, checklistId)
            if (!whole.ok) return whole
            if (starred !== undefined && whole.value.checklist.starred === undefined) return { ok: false, message: CHECKLIST_STAR_UNSUPPORTED }
            if (tags !== undefined && !whole.value.checklist.tags) return { ok: false, message: CHECKLIST_TAGS_UNSUPPORTED }
        } else if (carriesItemDue(request.path, patch)) {
            const health = await this.deps.read(macId as string, '/v1/health')
            if (!health.ok) return { ok: false, message: health.message }
            if (!hasFeature(health.body, CHECKLIST_ITEM_DUE_FEATURE)) return { ok: false, message: CHECKLIST_ITEM_DUE_UNSUPPORTED }
        }
        const result = await this.deps.ask(macId as string, { ...request, ...(typeof rev === 'string' && rev ? { rev } : {}) })
        if (!result.ok && isOlderForRead(request.path, result)) return { ok: false, message: CHECKLIST_READ_UNSUPPORTED }
        const body = result.ok ? record(result.body) : {}
        const { headRev, itemRev } = body
        return result.ok ? { ok: true, value: isRev(headRev) ? { headRev } : isRev(itemRev) ? { itemRev } : null } : { ok: false, message: result.message, ...(result.why === 'changed' ? { changed: true as const } : {}), ...(result.why === 'unknown' ? { unknown: true as const } : {}) }
    }

    /**
     * Where a checklist named by id or title is, when it is not on this Mac. The same title, or a copied Mac's same id, on
     * two Macs is nobody's: the caller has to say which.
     */
    find(ref: string): ChecklistElsewhere {
        const copies = this.deps.copies()
        const withId = copies.filter((copy) => copy.item.id === ref)
        if (withId.length > 1) return { ambiguous: withId.map((copy) => this.deps.hostName?.(copy.owner) ?? `${copy.ownerName} (not in Remote hosts here)`), sameId: true }
        if (withId.length) return { macId: withId[0].owner, macName: withId[0].ownerName, id: ref, ref }
        const title = cleanText(ref)
        const named = copies.filter((copy) => copy.item.title.toLowerCase() === title.toLowerCase())
        if (named.length > 1) return { ambiguous: named.map((copy) => `${copy.ownerName} (${copy.item.id})`) }
        return named.length ? { macId: named[0].owner, macName: named[0].ownerName, id: named[0].item.id, ref: title } : null
    }
}

const isRev = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{16}$/.test(value)
const isId = (value: unknown): value is string => typeof value === 'string' && ID.test(value)
const NOT_ONE: { ok: false; message: string } = { ok: false, message: 'Not a checklist.' }

function requestOf(checklistId: string, edit: ChecklistEdit): OwnerRequest | null {
    const path = `/v1/checklists/${checklistId}`
    const item = 'itemId' in edit ? edit.itemId : null
    if (item !== null && !isId(item)) return null
    switch (edit.kind) {
        case 'update': return { method: 'POST', path, body: { title: edit.title, due: edit.due, tags: edit.tags, starred: edit.starred } }
        case 'remove': return { method: 'DELETE', path }
        case 'add-item': return { method: 'POST', path: `${path}/items`, body: { text: edit.text } }
        case 'item': return { method: 'POST', path: `${path}/items/${item}`, body: { text: edit.text, done: edit.done, assignee: edit.assignee, due: edit.due } }
        case 'remove-item': return { method: 'DELETE', path: `${path}/items/${item}` }
        case 'answer': return { method: 'POST', path: `${path}/items/${item}/answer`, body: { text: edit.text, itemId: item, ...(edit.askId ? { askId: edit.askId } : {}) } }
        case 'read': return { method: 'POST', path: `${path}/items/${item}/read`, body: { read: edit.read, itemId: item, ...(edit.askId ? { askId: edit.askId } : {}) } }
        default: return null
    }
}
