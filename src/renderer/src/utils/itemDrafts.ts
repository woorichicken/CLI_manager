import { useEffect } from 'react'
import type { ChecklistItem } from '../../../shared/types'
import type { ChecklistOpResult } from './checklistOps'
import { keptDrafts } from './keptDrafts'

interface AddStatus {
    adding: boolean
    /** Sent, and nobody knows whether it was added: the words, and how many items said the same before. */
    lost: { text: string; same: number } | null
}
const IDLE: AddStatus = { adding: false, lost: null }

/** The next item being written, by the checklist it is for (its Mac's id too): it outlives the panel. */
const itemDrafts = keptDrafts<AddStatus>(IDLE)

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()
const saying = (items: readonly ChecklistItem[], text: string): number => items.filter((item) => oneLine(item.text) === oneLine(text)).length

export function useItemDraft(list: string, items: readonly ChecklistItem[]): { text: string; write: (text: string) => void; add: (send: (text: string) => Promise<ChecklistOpResult>) => Promise<void> } {
    const { text, status: { lost } } = itemDrafts.use(list)
    const added = lost !== null && saying(items, lost.text) > lost.same
    useEffect(() => {
        if (added) itemDrafts.set(list, { status: IDLE, ...(itemDrafts.get(list).text === lost!.text ? { text: '' } : {}) })
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [added, list])
    return {
        text,
        write: (next) => itemDrafts.set(list, { text: next }),
        add: async (send) => {
            const { text: sent, status } = itemDrafts.get(list)
            if (status.adding || !sent.trim()) return
            const same = saying(items, sent)
            itemDrafts.set(list, { status: { adding: true, lost: null } })
            const result = await send(sent).catch((): ChecklistOpResult => ({ ok: false, message: '', unknown: true }))
            const taken = result.ok && itemDrafts.get(list).text === sent
            itemDrafts.set(list, { status: !result.ok && result.unknown ? { adding: false, lost: { text: sent, same } } : IDLE, ...(taken ? { text: '' } : {}) })
        }
    }
}
