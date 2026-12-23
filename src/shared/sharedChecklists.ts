/** A change of another Mac's checklist, as the panel asks for it (decision 0034 slice 4). */
export type ChecklistEdit =
    | { kind: 'update'; title?: string; due?: string | null }
    | { kind: 'remove' }
    | { kind: 'add-item'; text: string }
    | { kind: 'item'; itemId: string; text?: string; done?: boolean; assignee?: string | null }
    | { kind: 'remove-item'; itemId: string }
    | { kind: 'answer'; itemId: string; text: string; askId?: string }
