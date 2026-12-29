import type { Checklist } from './types'

export const CHECKLIST_STAR_FEATURE = 'checklist-star'
export const CHECKLIST_STAR_UNSUPPORTED = 'Update CLI Manager on the other Mac to star checklists. Nothing was changed.'
export function isChecklistStarOnly(patch: { starred?: unknown; title?: unknown; tags?: unknown; due?: unknown; project?: unknown }): boolean {
    return patch.starred !== undefined && patch.title === undefined && patch.tags === undefined && patch.due === undefined && patch.project === undefined
}

export const CHECKLIST_TAGS_FEATURE = 'checklist-tags'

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
}

/** What its title and deadline are now, after a change of them: the next change of the same edit starts from there. */
export interface ChecklistSaved {
    headRev: string
}

/** A change of another Mac's checklist, as the panel asks for it (decision 0034 slice 4). */
export type ChecklistEdit =
    | { kind: 'update'; starred?: boolean; title?: string; due?: string | null; tags?: string[] }
    | { kind: 'remove' }
    | { kind: 'add-item'; text: string }
    | { kind: 'item'; itemId: string; text?: string; done?: boolean; assignee?: string | null }
    | { kind: 'remove-item'; itemId: string }
    | { kind: 'answer'; itemId: string; text: string; askId?: string }
