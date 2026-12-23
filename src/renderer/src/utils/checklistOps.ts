import { useEffect, useMemo, useState } from 'react'
import type { ChecklistEdit } from '../../../shared/sharedChecklists'
import type { Checklist } from '../../../shared/types'
import { asOfWords } from '../../../shared/hostCatalog'
import type { HeaderChecklist } from '../hooks/useChecklists'

export type ChecklistOpResult = { ok: true } | { ok: false; message: string }

/** What the panel does to a checklist, wherever it is kept. */
export interface ChecklistOps {
    update(patch: { title?: string; due?: string | null; workspaceId?: string | null }): Promise<ChecklistOpResult>
    remove(): Promise<ChecklistOpResult>
    addItem(text: string): Promise<ChecklistOpResult>
    updateItem(itemId: string, patch: { text?: string; done?: boolean }): Promise<ChecklistOpResult>
    removeItem(itemId: string): Promise<ChecklistOpResult>
    assign(itemId: string, assignee: string | null): Promise<ChecklistOpResult>
    answer(itemId: string, text: string, askId?: string): Promise<ChecklistOpResult>
}

const done = (ok: boolean): ChecklistOpResult => (ok ? { ok: true } : { ok: false, message: 'That did not go through.' })

function here(id: string): ChecklistOps {
    return {
        update: async (patch) => done(await window.api.updateChecklist(id, patch)),
        remove: async () => done(await window.api.removeChecklist(id)),
        addItem: async (text) => done(await window.api.addChecklistItem(id, text)),
        updateItem: async (itemId, patch) => done(await window.api.updateChecklistItem(id, itemId, patch)),
        removeItem: async (itemId) => done(await window.api.removeChecklistItem(id, itemId)),
        assign: (itemId, assignee) => window.api.setChecklistItemWork(id, itemId, { assignee }),
        answer: (itemId, text, askId) => window.api.answerChecklistItem(id, itemId, text, askId)
    }
}

function there(list: HeaderChecklist, say: (problem: string | null) => void, wait: (key: string, on: boolean) => void): ChecklistOps {
    const { mac, rev, itemRevs } = list.other!
    const ask = async (edit: ChecklistEdit, seen?: string): Promise<ChecklistOpResult> => {
        say(null)
        const what = 'itemId' in edit ? edit.itemId : list.id
        wait(what, true)
        const answer = await window.api.editOwnerChecklist(mac.id, list.id, edit, seen).finally(() => wait(what, false))
        if (answer.ok) return { ok: true }
        say(answer.message)
        return answer
    }
    return {
        update: ({ title, due }) => ask({ kind: 'update', title, due }, rev),
        remove: () => ask({ kind: 'remove' }, rev),
        // nothing is overwritten by one more item
        addItem: (text) => ask({ kind: 'add-item', text }),
        updateItem: (itemId, patch) => ask({ kind: 'item', itemId, ...patch }, itemRevs[itemId]),
        removeItem: (itemId) => ask({ kind: 'remove-item', itemId }, itemRevs[itemId]),
        assign: (itemId, assignee) => ask({ kind: 'item', itemId, assignee }, itemRevs[itemId]),
        answer: (itemId, text, askId) => ask({ kind: 'answer', itemId, text, askId }, itemRevs[itemId])
    }
}

/**
 * The checklist in the panel and what can be done to it. Another Mac's is shown from its copy at once and whole when its
 * Mac answers; every change is asked of that Mac, and while it does not answer the checklist can only be read.
 */
export function useChecklistOps(list: HeaderChecklist | null): { shown: Checklist | null; readOnly: boolean; ops: ChecklistOps; problem: string | null; asked: ReadonlySet<string> } {
    const [said, setSaid] = useState<{ id: string; text: string } | null>(null)
    // asked of its Mac and not answered yet: pressed again now, it would be refused as changed meanwhile
    const [asked, setAsked] = useState<ReadonlySet<string>>(new Set())
    const [whole, setWhole] = useState<{ key: string; list: Checklist } | null>(null)
    const mac = list?.other?.mac
    const askable = !!mac?.direct && mac.reachable
    // the copy as it is now: the whole one is read again when any part of it changed
    const key = list?.other ? JSON.stringify([list.other.mac.id, list.id, list.other.rev, list.other.itemRevs]) : null
    useEffect(() => {
        if (!key || !mac || !list || !askable) return undefined
        let alive = true
        void window.api.getOwnerChecklist(mac.id, list.id).then((answer) => {
            if (alive && answer.ok) setWhole({ key, list: answer.value })
        })
        return () => {
            alive = false
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key, askable])

    const id = list?.id
    const ops = useMemo(
        () => (list?.other ? there(list, (text) => setSaid(text === null ? null : { id: list.id, text }), (what, on) => setAsked((kept) => new Set(on ? [...kept, what] : [...kept].filter((entry) => entry !== what)))) : here(id ?? '')),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [id, key]
    )
    const why = !mac ? null
        : !mac.reachable ? `Can't reach ${mac.name}${mac.asOf ? ` · as of ${asOfWords(mac.asOf)}` : ''}. It can be read, not changed, until it answers.`
            : !mac.direct ? `${mac.name} is known here only through another Mac. Add it in Settings › Remote hosts to change its checklists from here.` : null
    return { shown: whole && whole.key === key ? whole.list : list, readOnly: why !== null, ops, problem: why ?? (said && said.id === id ? said.text : null), asked }
}
