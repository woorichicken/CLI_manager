import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { MemoCardItem } from '../../utils/memoCards'
import { orderMemos, storedMemoOrder, storeMemoOrder, type MemoOrder } from '../../utils/memoOrder'

const LOOK_AGAIN_MS = 250

interface Lists {
    open: MemoCardItem[]
    closed: MemoCardItem[]
}

/**
 * The cards in the order picked under Sort. What changes their places later (an edit, a write from the phone) waits
 * until the person left the list, pointer and keyboard, and no card is being edited: none moves from where they are
 * about to press. Picking an order applies at once.
 */
export function useMemoOrder(list: React.RefObject<HTMLElement | null>, { open, closed }: Lists, editing: boolean, storedRead: boolean) {
    const [order, setOrder] = useState(storedMemoOrder)
    const [viewedIds, setViewedIds] = useState<string[] | null>(null)
    useEffect(() => {
        if (order !== 'viewed') return undefined
        let live = true
        window.api.getRecentSessions().catch(() => []).then((ids) => live && setViewedIds(ids))
        return () => {
            live = false
        }
    }, [order])
    const read = storedRead && (order !== 'viewed' || viewedIds !== null)

    const shown = useRef({ view: '', places: new Map<string, number>() })
    const [, lookAgain] = useState(0)
    const inUse = (): boolean => {
        const [box, focused] = [list.current, document.activeElement]
        return editing || (!!box && (box.matches(':hover') || (focused !== box && box.contains(focused) && focused!.matches(':focus-visible, textarea'))))
    }
    const view = `${order} ${read}`
    const holds = order !== 'sidebar' && shown.current.view === view && inUse()
    const wanted: Lists = { open: orderMemos(open, order, viewedIds ?? []), closed: orderMemos(closed, order, viewedIds ?? []) }
    const placeOf = ({ sessionId }: MemoCardItem): number => shown.current.places.get(sessionId) ?? shown.current.places.size
    const held = (items: MemoCardItem[]): MemoCardItem[] => (holds ? [...items].sort((a, b) => placeOf(a) - placeOf(b)) : items)
    const drawn: Lists = { open: held(wanted.open), closed: held(wanted.closed) }
    const isBehind = [...drawn.open, ...drawn.closed].some((item, at) => item !== [...wanted.open, ...wanted.closed][at])
    useLayoutEffect(() => {
        shown.current = { view, places: new Map([...drawn.open, ...drawn.closed].map(({ sessionId }, at) => [sessionId, at])) }
    })
    useEffect(() => {
        if (!isBehind) return undefined
        const timer = setInterval(() => !inUse() && lookAgain((n) => n + 1), LOOK_AGAIN_MS)
        return () => clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isBehind, editing])

    return {
        ...drawn,
        order,
        read,
        pick: (next: MemoOrder): void => {
            setOrder(next)
            storeMemoOrder(next)
        }
    }
}
