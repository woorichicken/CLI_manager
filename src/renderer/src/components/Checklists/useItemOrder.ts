import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { isItemClosed } from '../../../../shared/bots'
import { itemsByDue } from '../../../../shared/itemDue'
import type { ChecklistItem } from '../../../../shared/types'

const BY_DUE = 'checklists-by-due'
const HIDE_DONE = 'checklists-hide-done'
const NOTHING = { view: '', byDue: false, drawn: 0, ids: [] as string[], out: [] as string[] }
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

/**
 * The items as the panel shows them, on screen only: in the checklist's order or by deadline — remembered per checklist — and
 * without the done and canceled ones, for every checklist. One that was drawn stays until another checklist is opened or hiding
 * is turned on. While `finding` all are shown.
 */
export function useItemOrder(list: string | null, all: readonly ChecklistItem[], finding: boolean) {
    const [lists, setLists] = useState(readLists)
    const [hideDone, setHideDone] = useState(() => {
        try { return localStorage.getItem(HIDE_DONE) === 'true' } catch { return false }
    })
    const byDue = list !== null && lists.includes(list)
    const box = useRef<HTMLUListElement>(null)
    /** The last tap was in the list. A finger that is lifted hovers over nothing. */
    const tapped = useRef(false)
    const shown = useRef(NOTHING)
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
    const view = `${hideDone} ${list}`
    const before = shown.current.view === view ? shown.current : NOTHING
    const holds = before !== NOTHING && inUse()
    const isOut = (item: ChecklistItem): boolean => hideDone && !finding &&
        ((holds && before.out.includes(item.id)) || (isItemClosed(item) && !before.ids.includes(item.id)))
    const items = all.filter((item) => !isOut(item))
    const out = all.filter(isOut)
    const wanted = byDue ? itemsByDue(items) : items
    let order = wanted
    if (byDue && before.byDue && holds) {
        const places = new Map(before.ids.slice(0, before.drawn).map((id, place) => [id, place]))
        const placeOf = (item: ChecklistItem): number => places.get(item.id) ?? places.size
        order = [...wanted].sort((a, b) => placeOf(a) - placeOf(b))
    }
    const behind = out.some((item) => !isItemClosed(item)) || order.some((item, place) => item !== wanted[place])
    // another Mac's copy can lack an item for a while: what is known of it is kept
    const and = (now: ChecklistItem[], ids: string[]): string[] => [...now.map((item) => item.id), ...ids.filter((id) => !all.some((item) => item.id === id))]
    useLayoutEffect(() => {
        shown.current = { view, byDue, drawn: order.length, ids: and(order, before.ids), out: and(out, before.out) }
    })
    useEffect(() => {
        if (!behind) return undefined
        const timer = setInterval(() => !inUse() && lookAgain((n) => n + 1), LOOK_AGAIN_MS)
        return () => clearInterval(timer)
    }, [behind])

    return {
        items: order,
        hidden: out.length,
        hideDone,
        toggleHideDone: (): void => {
            setHideDone(!hideDone)
            try { localStorage.setItem(HIDE_DONE, String(!hideDone)) } catch {}
        },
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
