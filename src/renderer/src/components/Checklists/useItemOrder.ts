import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { itemsByDue } from '../../../../shared/itemDue'
import type { ChecklistItem } from '../../../../shared/types'

const BY_DUE = 'checklists-by-due'
const LOOK_AGAIN_MS = 250
/** The keyboard is there. A box checked with the mouse keeps the focus too, and is not. */
const KEYS_IN = ':focus-visible, input:not([type="checkbox"]), textarea'

function readLists(): string[] {
    try {
        const kept: unknown = JSON.parse(localStorage.getItem(BY_DUE) ?? '[]')
        return Array.isArray(kept) ? kept.filter((key) => typeof key === 'string') : []
    } catch {
        return []
    }
}

/** The items in the order the panel shows them: as the checklist has them, or by deadline — remembered per checklist, on screen only. */
export function useItemOrder(list: string | null, items: readonly ChecklistItem[]) {
    const [lists, setLists] = useState(readLists)
    const byDue = list !== null && lists.includes(list)
    const box = useRef<HTMLUListElement>(null)
    /** The last tap was in the list. A finger that is lifted hovers over nothing. */
    const tapped = useRef(false)
    const shown = useRef<{ view: string; ids: string[] }>({ view: '', ids: [] })
    const [, lookAgain] = useState(0)

    // a row moves only once the person left the list, pointer and keyboard: never from where they are about to press
    const inUse = (): boolean => {
        const [list, focused] = [box.current, document.activeElement]
        return !!list && (list.matches(':hover') || tapped.current || (focused !== list && list.contains(focused) && focused!.matches(KEYS_IN)))
    }
    useEffect(() => {
        const down = (e: PointerEvent): void => {
            tapped.current = e.pointerType !== 'mouse' && !!box.current?.contains(e.target as Node)
        }
        document.addEventListener('pointerdown', down, true)
        return () => document.removeEventListener('pointerdown', down, true)
    }, [])
    const view = `${byDue} ${list}`
    const wanted = byDue ? itemsByDue(items) : [...items]
    let order = wanted
    if (byDue && shown.current.view === view && inUse()) {
        const places = new Map(shown.current.ids.map((id, place) => [id, place]))
        const placeOf = (item: ChecklistItem): number => places.get(item.id) ?? places.size
        order = [...wanted].sort((a, b) => placeOf(a) - placeOf(b))
    }
    const behind = order.some((item, place) => item !== wanted[place])
    useLayoutEffect(() => {
        shown.current = { view, ids: order.map((item) => item.id) }
    })
    useEffect(() => {
        if (!behind) return undefined
        const timer = setInterval(() => !inUse() && lookAgain((n) => n + 1), LOOK_AGAIN_MS)
        return () => clearInterval(timer)
    }, [behind])

    return {
        items: order,
        byDue,
        box,
        setByDue: (on: boolean): void => {
            if (list === null) return
            const next = [...readLists().filter((key) => key !== list), ...(on ? [list] : [])]
            setLists(next)
            try {
                localStorage.setItem(BY_DUE, JSON.stringify(next))
            } catch {}
        }
    }
}

export type ItemOrder = ReturnType<typeof useItemOrder>
