import { randomUUID } from 'crypto'
import { Checklist, ChecklistAnswerWake, ChecklistAssignee, ChecklistItem } from '../shared/types'
import { answerGoesTo, isItemClosed, itemState, OPEN_ITEM_STATES, sameAssignee, type ItemState } from '../shared/bots'
import { applySessionLabels, matchesSessionLabels, normalizeTags } from '../shared/sessionLabels'
import { cutText } from '../shared/cutText'
import { isDueDate } from '../shared/itemDue'
import type { RelationStore } from './SessionRelations'
import { applyAnswer, applyAskRead, applyItemWork, checkItemWork, setItemState, type ItemWorkPatch, type WorkCheck } from './checklistItemWork'

export const CHECKLISTS_KEY = 'checklists'
export const CHECKLISTS_CHANNEL = 'checklists'

/** One line: a checklist title or an item. Longer text is cut, not refused — the lead's list still lands. */
export const CHECKLIST_TEXT_MAX = 200
/** Items in one checklist. A list longer than this is a plan, not a checklist. */
export const CHECKLIST_ITEMS_MAX = 100
/** Checklists kept at once. Finished ones are only removed by hand, so this is the guard against a runaway caller. */
export const CHECKLISTS_MAX = 100
const BOT_TAG = 'bot'

/** "open": not every item is checked yet (an empty checklist is open). "done": every item is checked. */
export type ChecklistStatus = 'open' | 'done' | 'all'

/** A checked edit of a checklist. `null` clears due or the project; an absent field stays as it is. */
export interface ChecklistPatch {
    starred?: boolean
    tags?: string[]
    title?: string
    due?: string | null
    workspaceId?: string | null
}

export type Checked<T> = ({ ok: true } & T) | { ok: false; message: string }

/** Folds to one line and cuts at 200 characters. Empty after that means nothing was sent. */
export function cleanText(value: string): string {
    return cutText(value.replace(/\s+/g, ' ').trim(), CHECKLIST_TEXT_MAX).trim()
}

/**
 * Title and deadline of a checklist as a caller sent them. On create the title is
 * required; on edit every field is optional, but one that is sent must be valid.
 * due is YYYY-MM-DD, or null / "" to clear it.
 */
export function checkChecklistInput(
    input: { title?: unknown; due?: unknown; tags?: unknown; starred?: unknown },
    options: { requireTitle: boolean }
): Checked<ChecklistPatch> {
    const patch: ChecklistPatch = {}
    if (input.starred !== undefined) {
        if (typeof input.starred !== 'boolean') return { ok: false, message: 'starred must be a boolean.' }
        patch.starred = input.starred
    }
    if (input.tags !== undefined) {
        if (!Array.isArray(input.tags) || input.tags.some((tag) => typeof tag !== 'string')) return { ok: false, message: 'tags must be an array of strings.' }
        patch.tags = normalizeTags(input.tags)
        if (input.tags.length && !patch.tags.length) return { ok: false, message: 'Send at least one non-empty tag, or [] to clear tags.' }
    }

    if (input.title !== undefined || options.requireTitle) {
        if (typeof input.title !== 'string' || !cleanText(input.title)) return { ok: false, message: 'title is required' }
        patch.title = cleanText(input.title)
    }

    if (input.due !== undefined) {
        if (input.due === null || input.due === '') {
            patch.due = null
        } else if (typeof input.due !== 'string' || !isDueDate(input.due.trim())) {
            return { ok: false, message: 'due must be a date written YYYY-MM-DD, or null to clear it' }
        } else {
            patch.due = input.due.trim()
        }
    }

    return { ok: true, ...patch }
}

/** A new item: its text, and who does it, what done means and its deadline when the caller said so. */
export interface NewChecklistItem {
    text: string
    assignee?: ChecklistAssignee
    doneMeans?: string
    due?: string
}

/**
 * Items as a caller of the Control API sent them: one, or a list, each a string or
 * `{ text, assignee?, doneMeans?, due? }`. Blank texts are skipped.
 */
export function checkNewItems(value: unknown): Checked<{ items: NewChecklistItem[] }> {
    const list = Array.isArray(value) ? value : [value]
    const items: NewChecklistItem[] = []
    for (const entry of list) {
        if (typeof entry === 'string') {
            if (cleanText(entry)) items.push({ text: cleanText(entry) })
            continue
        }
        if (!entry || typeof entry !== 'object' || typeof (entry as { text?: unknown }).text !== 'string') {
            return { ok: false, message: 'items must be a string, { text, assignee?, doneMeans?, due? }, or a list of them' }
        }
        const input = entry as { text: string; assignee?: unknown; doneMeans?: unknown; due?: unknown }
        const work = checkItemWork({ assignee: input.assignee, doneMeans: input.doneMeans, due: input.due })
        if (!work.ok) return { ok: false, message: work.message }
        const text = cleanText(input.text)
        if (!text) continue
        items.push({
            text,
            ...(work.patch.assignee ? { assignee: work.patch.assignee } : {}),
            ...(work.patch.doneMeans ? { doneMeans: work.patch.doneMeans } : {}),
            ...(work.patch.due ? { due: work.patch.due } : {})
        })
    }
    return { ok: true, items }
}

/** Filter of the list across checklists (GET /v1/checklist-items). */
export interface ItemFilter {
    assignee?: ChecklistAssignee
    states?: ItemState[]
    /** Only planned, working, waiting and needs_you. */
    open?: boolean
}

export interface FoundItem {
    checklist: Checklist
    item: ChecklistItem
    /** Its number in the checklist, from 1. */
    n: number
}

/** Items as a caller sent them: one string or a list of strings. Blank ones are skipped. */
export function checkItemTexts(value: unknown): Checked<{ texts: string[] }> {
    const list = typeof value === 'string' ? [value] : value
    if (!Array.isArray(list) || list.some((t) => typeof t !== 'string')) {
        return { ok: false, message: 'items must be a string or a list of strings' }
    }
    return { ok: true, texts: (list as string[]).map(cleanText).filter(Boolean) }
}

/** Every item is closed: checked (done) or canceled. An empty checklist is open. */
export function isComplete(checklist: Checklist): boolean {
    return checklist.items.length > 0 && checklist.items.every(isItemClosed)
}

/** When the last item closed: its check, or — for a canceled item — its last change. */
function completedAt(checklist: Checklist): number {
    return Math.max(...checklist.items.map((i) => i.doneAt ?? (itemState(i) === 'canceled' ? i.updatedAt ?? 0 : 0)))
}

/**
 * The order the header pages through (‹ ›): open checklists first, the nearest deadline
 * on top and the ones without one after them in the order they were made; finished
 * checklists last, the most recently finished first.
 */
export function compareChecklists(a: Checklist, b: Checklist): number {
    const aDone = isComplete(a)
    const bDone = isComplete(b)
    if (aDone !== bDone) return aDone ? 1 : -1
    if (!!a.starred !== !!b.starred) return a.starred ? -1 : 1
    if (aDone && bDone) return completedAt(b) - completedAt(a)
    if (a.due !== b.due) {
        if (!a.due) return 1
        if (!b.due) return -1
        return a.due < b.due ? -1 : 1
    }
    return a.createdAt - b.createdAt
}

/**
 * Checklists — titled lists of items with a deadline, usually for one project. They
 * belong to no session: a lead makes one, hands the work to sessions directly, and
 * whoever finishes an item checks it, from the header panel or the Control API.
 * Closing a session leaves them alone. Kept in electron-store; every change is
 * announced with `onChange`, which main broadcasts to every window.
 */
/** Which answer a wake belongs to: its id, or (answers saved before ids) its time. */
export type AnswerRef = { id?: string; at: number }

export function sameAnswer(current: AnswerRef, wanted: AnswerRef): boolean {
    return wanted.id !== undefined ? current.id === wanted.id : current.id === undefined && current.at === wanted.at
}

export class ChecklistStore {
    constructor(
        private readonly store: RelationStore,
        private readonly onChange: (checklists: Checklist[]) => void = () => {}
    ) {}

    list(options: { status?: ChecklistStatus; workspaceId?: string; tag?: string } = {}): Checklist[] {
        const status = options.status ?? 'all'
        return this.all().filter(
            (c) =>
                (!options.workspaceId || c.workspaceId === options.workspaceId) &&
                matchesSessionLabels(c, options) &&
                (status === 'all' || (status === 'done') === isComplete(c))
        )
    }

    get(id: string): Checklist | null {
        return this.all().find((c) => c.id === id) ?? null
    }

    /** By id, else by title (case and spacing ignored). Two checklists with that title: "ambiguous". */
    resolve(ref: string): Checklist | 'ambiguous' | null {
        const all = this.all()
        const byId = all.find((c) => c.id === ref)
        if (byId) return byId
        const needle = cleanText(ref).toLowerCase()
        const byTitle = all.filter((c) => c.title.toLowerCase() === needle)
        if (byTitle.length > 1) return 'ambiguous'
        return byTitle[0] ?? null
    }

    /**
     * Makes a checklist. An open one with the same title is reused instead — a lead that
     * repeats its call would otherwise stack copies: the items it lacks are added, and a
     * due or project sent with the repeat replaces the old one. Null when the store is
     * full or the items do not fit.
     */
    create(
        input: { title: string; tags?: string[]; starred?: boolean; due?: string; workspaceId?: string; items?: Array<string | NewChecklistItem>; client: string; createdBy?: string; isBot?: boolean },
        now = Date.now()
    ): { checklist: Checklist; created: boolean } | null {
        const all = this.all()
        const repeat = all.find((c) => !isComplete(c) && c.title.toLowerCase() === input.title.toLowerCase())
        const getsBotTag = input.isBot && (!repeat || (input.tags?.length && matchesSessionLabels(repeat, { tag: BOT_TAG })))
        const tags = getsBotTag ? [...(input.tags ?? []), BOT_TAG] : input.tags
        if (repeat) {
            const items = appendItems(repeat.items, input.items ?? [], now)
            if (!items) return null
            const updated: Checklist = {
                ...repeat,
                items,
                ...(input.due ? { due: input.due } : {}),
                ...(input.workspaceId ? { workspaceId: input.workspaceId } : {})
            }
            if (input.starred !== undefined && input.starred !== !!repeat.starred) updated.starred = input.starred
            applySessionLabels(updated, { tags })
            if (JSON.stringify(updated) === JSON.stringify(repeat)) return { checklist: repeat, created: false }
            updated.updatedAt = now
            this.save(all.map((c) => (c.id === repeat.id ? updated : c)))
            return { checklist: updated, created: false }
        }

        if (all.length >= CHECKLISTS_MAX) return null
        const items = appendItems([], input.items ?? [], now)
        if (!items) return null
        const checklist: Checklist = {
            id: randomUUID(),
            title: input.title,
            ...(input.starred ? { starred: true } : {}),
            ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
            ...(input.due ? { due: input.due } : {}),
            items,
            createdAt: now,
            updatedAt: now,
            client: input.client,
            ...(input.createdBy ? { createdBy: input.createdBy } : {})
        }
        applySessionLabels(checklist, { tags })
        this.save([...all, checklist])
        return { checklist, created: true }
    }

    /** Null when no checklist has this id. A patch that changes nothing writes nothing. */
    update(id: string, patch: ChecklistPatch, now = Date.now()): Checklist | null {
        return this.change(id, now, (c) => {
            if (patch.starred !== undefined && patch.starred !== !!c.starred) c.starred = patch.starred
            applySessionLabels(c, { tags: patch.tags })
            if (patch.title !== undefined) c.title = patch.title
            if (patch.due === null) delete c.due
            else if (patch.due !== undefined) c.due = patch.due
            if (patch.workspaceId === null) delete c.workspaceId
            else if (patch.workspaceId !== undefined) c.workspaceId = patch.workspaceId
            return true
        })
    }

    remove(id: string): boolean {
        const all = this.all()
        const next = all.filter((c) => c.id !== id)
        if (next.length === all.length) return false
        this.save(next)
        return true
    }

    /**
     * Adds items at the end. Text the checklist already has (checked or not) is not
     * added again. `added` counts what was new; null when the checklist is missing
     * or the items would not fit.
     */
    addItems(id: string, texts: Array<string | NewChecklistItem>, now = Date.now()): { checklist: Checklist; added: number } | null {
        const target = this.get(id)
        if (!target) return null
        const items = appendItems(target.items, texts, now)
        if (!items) return null
        const added = items.length - target.items.length
        if (added === 0) return { checklist: target, added: 0 }
        const updated = this.change(id, now, (c) => {
            c.items = items
            return true
        })
        return updated ? { checklist: updated, added } : null
    }

    /** Checks, unchecks or renames one item. Null when the checklist or the item is missing. */
    updateItem(id: string, itemId: string, patch: { text?: string; done?: boolean }, now = Date.now()): Checklist | null {
        let found = false
        const updated = this.change(id, now, (c) => {
            const item = c.items.find((i) => i.id === itemId)
            if (!item) return false
            found = true
            applyTextAndCheck(item, patch, now)
            return true
        })
        return found ? updated : null
    }

    /**
     * Assignee, status, doneMeans, wait, due or a question (needs_you) of one item. `by` is the asking
     * session. "missing" when the checklist or the item is not there.
     */
    setItemWork(
        id: string,
        itemId: string,
        patch: ItemWorkPatch,
        by?: string,
        now = Date.now(),
        edit: { text?: string; done?: boolean } = {}
    ): WorkCheck<{ checklist: Checklist }> | 'missing' {
        // Text, check and work go on one copy: a refused work field leaves the text unsaved too.
        return this.editItem(id, itemId, now, (item) => {
            applyTextAndCheck(item, edit, now)
            return applyItemWork(item, patch, now, by)
        })
    }

    /** The user's answer to a needs_you item; it goes back to working. */
    answerItem(id: string, itemId: string, text: string, client: string, now = Date.now(), expectedAskId?: string, anyway = false, recordOnly = false): WorkCheck<{ checklist: Checklist }> | 'missing' {
        return this.editItem(id, itemId, now, (item) => {
            if (recordOnly && (itemState(item) !== 'needs_you' || !expectedAskId)) {
                return { ok: false, code: 'not_needs_you', message: 'This question is no longer waiting.' }
            }
            const result = applyAnswer(item, text, client, now, expectedAskId, anyway)
            if (recordOnly && result.ok && item.answer) {
                delete item.answer.wake
                item.answer.recordedInSession = true
                item.answer.text = 'Marked answered in session (no reply recorded here)'
            }
            return result
        })
    }

    /** The person has read the item's question, or wants it counted again. */
    markAskRead(id: string, itemId: string, read: boolean, expectedAskId?: string, now = Date.now()): WorkCheck<{ checklist: Checklist }> | 'missing' {
        return this.editItem(id, itemId, now, (item) => applyAskRead(item, read, now, expectedAskId))
    }

    reopenQuestion(id: string, itemId: string, answerId: string, now = Date.now()): boolean {
        let reopened = false
        this.change(id, now, (c) => {
            const item = c.items.find(i => i.id === itemId)
            if (!answerId || !item?.answer?.recordedInSession || item.answer.id !== answerId ||
                !item.ask?.id || itemState(item) !== 'working') return false
            delete item.answer
            item.status = 'needs_you'
            applyAskRead(item, false, now)
            item.updatedAt = now
            reopened = true
            return true
        })
        return reopened
    }

    /**
     * What came of telling the item's assignee about its answer (a bot woken, a line typed). Kept on the
     * answer, so a failed wake shows beside it. Null when the item or its answer is gone, or (`answer`) the
     * item was answered again since — that answer's own wake is kept instead.
     */
    noteAnswerWake(id: string, itemId: string, wake: ChecklistAnswerWake, answer?: AnswerRef): Checklist | null {
        let found = false
        const updated = this.change(id, wake.at, (c) => {
            const item = c.items.find((i) => i.id === itemId)
            if (!item?.answer) return false
            if (answer && !sameAnswer(item.answer, answer)) return false
            item.answer = { ...item.answer, wake }
            found = true
            return true
        })
        return found ? updated : null
    }

    /** At app start: whether an answer still on its way when the app quit arrived is not known, and nobody will say. */
    settleInterruptedAnswers(): void {
        for (const { checklist, item } of this.items()) {
            const wake = item.answer?.wake
            if (wake?.status !== 'pending') continue
            try {
                this.noteAnswerWake(checklist.id, item.id, { ...wake, status: 'failed', note: 'CLI Manager quit while sending it.' })
            } catch (error) {
                console.error(`[checklists] an interrupted answer of ${checklist.id} stays «on its way»:`, error)
            }
        }
    }

    /** Items across every checklist, in header order then item order. */
    items(filter: ItemFilter = {}): FoundItem[] {
        const found: FoundItem[] = []
        for (const checklist of this.all()) {
            checklist.items.forEach((item, index) => {
                if (filter.assignee && !sameAssignee(item.assignee, filter.assignee)) return
                const state = itemState(item)
                if (filter.open && !OPEN_ITEM_STATES.includes(state)) return
                if (filter.states && !filter.states.includes(state)) return
                found.push({ checklist, item, n: index + 1 })
            })
        }
        return found
    }

    private editItem(id: string, itemId: string, now: number, edit: (item: ChecklistItem) => WorkCheck<object>): WorkCheck<{ checklist: Checklist }> | 'missing' {
        let result = 'missing' as WorkCheck<object> | 'missing'
        const updated = this.change(id, now, (c) => {
            const item = c.items.find((i) => i.id === itemId)
            if (!item) return false
            result = edit(item)
            return result.ok
        })
        if (result === 'missing' || !updated) return 'missing'
        return result.ok ? { ok: true, checklist: updated } : result
    }

    removeItem(id: string, itemId: string, now = Date.now()): Checklist | null {
        let found = false
        const updated = this.change(id, now, (c) => {
            const next = c.items.filter((i) => i.id !== itemId)
            found = next.length !== c.items.length
            c.items = next
            return found
        })
        return found ? updated : null
    }

    keepBotAssignments(sessionId: string, name: string, now = Date.now()): void {
        const all = this.all()
        let changed = false
        for (const list of all) {
            for (const item of list.items) {
                if (isItemClosed(item)) continue
                const target = item.assignee ?? (itemState(item) === 'needs_you' ? answerGoesTo(item) : null)
                if (target?.kind !== 'session' || target.id !== sessionId) continue
                item.assignee = { kind: 'bot', name }
                item.updatedAt = list.updatedAt = now
                changed = true
            }
        }
        if (changed) this.save(all)
    }

    /** A workspace was removed: its checklists stay, without the project. */
    forgetWorkspace(workspaceId: string, now = Date.now()): void {
        const all = this.all()
        if (!all.some((c) => c.workspaceId === workspaceId)) return
        this.save(all.map((c) => (c.workspaceId === workspaceId ? withoutWorkspace(c, now) : c)))
    }

    /** Startup: drops project links to workspaces that no longer exist. */
    prune(existingWorkspaceIds: Set<string>, now = Date.now()): void {
        const all = this.all()
        if (!all.some((c) => c.workspaceId && !existingWorkspaceIds.has(c.workspaceId))) return
        this.save(all.map((c) => (c.workspaceId && !existingWorkspaceIds.has(c.workspaceId) ? withoutWorkspace(c, now) : c)))
    }

    /**
     * Applies `edit` to a copy of one checklist and saves it when something changed.
     * `edit` returns false when there was nothing to edit (the item is missing).
     */
    private change(id: string, now: number, edit: (copy: Checklist) => boolean): Checklist | null {
        const all = this.all()
        const target = all.find((c) => c.id === id)
        if (!target) return null
        const copy: Checklist = { ...target, items: target.items.map((i) => ({ ...i })) }
        if (!edit(copy)) return target
        if (JSON.stringify(copy) === JSON.stringify(target)) return target
        copy.updatedAt = now
        this.save(all.map((c) => (c.id === id ? copy : c)))
        return copy
    }

    private all(): Checklist[] {
        const stored = this.store.get(CHECKLISTS_KEY)
        if (!Array.isArray(stored)) return []
        return (stored as Checklist[])
            .filter((c) => c && typeof c.id === 'string' && typeof c.title === 'string' && Array.isArray(c.items))
            .sort(compareChecklists)
    }

    private save(next: Checklist[]): void {
        const sorted = [...next].sort(compareChecklists)
        this.store.set(CHECKLISTS_KEY, sorted)
        this.onChange(sorted)
    }
}

/** `items` plus the texts it does not have yet, in order. Null when the result would pass the cap. */
function appendItems(items: ChecklistItem[], texts: Array<string | NewChecklistItem>, now: number): ChecklistItem[] | null {
    const seen = new Set(items.map((i) => i.text.toLowerCase()))
    const next = [...items]
    for (const entry of texts) {
        const added = typeof entry === 'string' ? { text: entry } : entry
        const key = added.text.toLowerCase()
        if (seen.has(key)) continue
        seen.add(key)
        next.push({ id: randomUUID(), ...added, createdAt: now })
    }
    return next.length > CHECKLIST_ITEMS_MAX ? null : next
}

/** Renames, checks (done) or unchecks (planned — only a done item) one item copy. */
function applyTextAndCheck(item: ChecklistItem, patch: { text?: string; done?: boolean }, now: number): void {
    if (patch.text !== undefined) item.text = patch.text
    if (patch.done === true && itemState(item) !== 'done') {
        setItemState(item, 'done', now)
        item.updatedAt = now
    }
    if (patch.done === false && itemState(item) === 'done') {
        setItemState(item, 'planned', now)
        item.updatedAt = now
    }
}

function withoutWorkspace(checklist: Checklist, now: number): Checklist {
    const { workspaceId: _gone, ...rest } = checklist
    return { ...rest, updatedAt: now }
}
