import { useState } from 'react'
import type { ChecklistItem } from '../../../../shared/types'
import { checklistKey, type CurrentChecklist } from '../../hooks/useChecklists'

interface Picks {
    owner: string | null
    ids: string[]
}

const empty: Picks = { owner: null, ids: [] }

/** `items`: the picked checklist's, in the order they are on screen. */
export function useChecklistSelection(nav: CurrentChecklist, items: readonly ChecklistItem[]) {
    const [picked, setPicked] = useState(empty)
    const key = nav.current && checklistKey(nav.current)
    const itemOrder = items.map(item => item.id)
    const existing = new Set(picked.owner === null ? nav.all.map(checklistKey) : picked.owner === key ? itemOrder : [])
    const ids = picked.ids.filter(id => existing.has(id))
    if (ids.length !== picked.ids.length) setPicked(ids.length ? { ...picked, ids } : empty)

    const toggle = (owner: string | null, id: string, range = false): void => {
        const previous = owner === picked.owner ? ids : []
        const anchor = itemOrder.indexOf(previous[previous.length - 1])
        const end = itemOrder.indexOf(id)
        if (range && anchor >= 0 && end >= 0) {
            const span = itemOrder.slice(Math.min(anchor, end), Math.max(anchor, end) + 1)
            const next = new Set([...previous, ...span])
            next.delete(id)
            setPicked({ owner, ids: [...next, id] })
        } else {
            const next = previous.includes(id) ? previous.filter(value => value !== id) : [...previous, id]
            setPicked(next.length ? { owner, ids: next } : empty)
        }
    }

    const lists = picked.owner === null ? ids : []
    const byKey = new Map(nav.checklists.map(list => [checklistKey(list), list]))
    return {
        active: ids.length > 0,
        clear: () => setPicked(empty),
        lists: new Set(lists),
        visible: lists.flatMap(id => byKey.get(id) ?? []),
        items: new Set(picked.owner === key && key !== null ? ids : []),
        toggleList: (id: string) => toggle(null, id),
        toggleItem: (id: string, range: boolean) => toggle(key, id, range)
    }
}

export type ChecklistSelection = ReturnType<typeof useChecklistSelection>
