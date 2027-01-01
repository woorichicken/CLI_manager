import type { Checklist } from './types'

export const CHECKLIST_STAR_FEATURE = 'checklist-star'
export const CHECKLIST_STAR_UNSUPPORTED = 'Update CLI Manager on the other Mac to star checklists. Nothing was changed.'
export function isChecklistStarOnly(patch: { starred?: unknown; title?: unknown; tags?: unknown; due?: unknown; project?: unknown }): boolean {
    return patch.starred !== undefined && patch.title === undefined && patch.tags === undefined && patch.due === undefined && patch.project === undefined
}

export const CHECKLIST_TAGS_FEATURE = 'checklist-tags'

export const CHECKLIST_ITEM_DUE_FEATURE = 'checklist-item-due'
export const CHECKLIST_ITEM_DUE_UNSUPPORTED = 'Update CLI Manager on the other Mac to give checklist items a deadline. Nothing was changed.'

export const CHECKLIST_READ_UNSUPPORTED = 'Update CLI Manager on the other Mac to mark its questions as read. Nothing was changed.'
/** That Mac's app has no such route: it is from before questions could be marked read. */
export function isOlderForRead(path: string, answer: { code?: string }): boolean {
    return answer.code === 'no_route' && /\/items\/[^/]+\/read$/.test(path.split('?')[0])
}

/** A POST that gives an item a deadline, or takes it off: an app that does not know the field drops it and answers OK. */
export function carriesItemDue(path: string, body: unknown): boolean {
    const [, route, list, items, item, more] = path.split('?')[0].split('/').filter(Boolean)
    if (route !== 'checklists' || more || (list && items !== 'items')) return false
    const sent = (body && typeof body === 'object' ? body : {}) as { due?: unknown; items?: unknown; text?: unknown }
    if (item) return sent.due !== undefined
    // as the routes read them: a new checklist's own `due` is not an item's, and `items` goes before a single `text`
    const added = list ? sent.items ?? (typeof sent.text === 'string' ? sent : sent.text) : sent.items
    return [added].flat().some((entry) => {
        const due = (entry as { due?: unknown } | null | undefined)?.due
        // what the route takes for «no deadline»; anything else it keeps or refuses
        return due !== undefined && due !== null && !(typeof due === 'string' && !due.trim())
    })
}

/** Whether the app that gave this `/v1/health` answer knows a feature. */
export function hasFeature(health: unknown, feature: string): boolean {
    const features = (health as { features?: unknown } | null | undefined)?.features
    return Array.isArray(features) && features.includes(feature)
}

/** The digests an edit goes back with (`?rev=`), as the owner made them with what it answered. */
export interface ChecklistRevs {
    /** For removing it: which items it has counts. */
    rev: string
    /** For its title, deadline and project. */
    headRev: string
    itemRevs: Record<string, string>
}

/** Another Mac's checklist read whole from it. */
export interface WholeChecklist {
    checklist: Checklist
    revs: ChecklistRevs
    /** Its app says nothing of its items' deadlines, not even that they have none. */
    duesUnknown?: true
}

/** What was changed as it is now — the title and deadline, or the item: the next change of the same edit starts from there. */
export interface ChecklistSaved {
    headRev?: string
    itemRev?: string
}

/** A change of another Mac's checklist, as the panel asks for it (decision 0034 slice 4). */
export type ChecklistEdit =
    | { kind: 'update'; starred?: boolean; title?: string; due?: string | null; tags?: string[] }
    | { kind: 'remove' }
    | { kind: 'add-item'; text: string }
    | { kind: 'item'; itemId: string; text?: string; done?: boolean; assignee?: string | null; due?: string | null }
    | { kind: 'remove-item'; itemId: string }
    | { kind: 'answer'; itemId: string; text: string; askId?: string }
    | { kind: 'read'; itemId: string; read: boolean; askId?: string }
