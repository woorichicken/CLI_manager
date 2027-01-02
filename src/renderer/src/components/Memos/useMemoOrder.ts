import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { MemoCardItem } from '../../utils/memoCards'
import { orderMemos, storedMemoOrder, storeMemoOrder, type MemoOrder } from '../../utils/memoOrder'

const LOOK_AGAIN_MS = 250
const TOUCHES = ['pointermove', 'pointerdown', 'wheel'] as const

interface Lists {
    open: MemoCardItem[]
    closed: MemoCardItem[]
}

/**
 * The cards in the order picked under Sort. What changes their places later (an edit, a write from the phone) waits
 * until the person left the list, pointer and keyboard, and no card is being edited: none moves from where they are
 * about to press. Picking an order applies at once. A pointer that has only lain there since the page was drawn, or the
 * order picked, is not in use.
 */
export function useMemoOrder(list: React.RefObject<HTMLElement | null>, { open, closed }: Lists, editing: boolean) {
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

    const picks = useRef(0)
    const touched = useRef(false)
    useEffect(() => {
        const box = list.current
        const touch = (event: Event): void => {
            const { type, movementX, movementY } = event as PointerEvent
            if (type !== 'pointermove' || movementX !== 0 || movementY !== 0) touched.current = true
        }
        for (const type of TOUCHES) box?.addEventListener(type, touch, { passive: true })
        return () => {
            for (const type of TOUCHES) box?.removeEventListener(type, touch)
        }
    }, [list])

    const shown = useRef({ pick: -1, places: new Map<string, number>() })
    const [, lookAgain] = useState(0)
    const inUse = (): boolean => {
        const [box, focused] = [list.current, document.activeElement]
        return editing || (!!box && ((touched.current && box.matches(':hover')) || (focused !== box && box.contains(focused) && focused!.matches(':focus-visible, textarea'))))
    }
    const isAwaited = order === 'viewed' && viewedIds === null
    // one draw behind: still true as the cards take the order that came
    const [wasAwaited, setWasAwaited] = useState(isAwaited)
    useEffect(() => setWasAwaited(isAwaited), [isAwaited])
    const holds = isAwaited || (order !== 'sidebar' && shown.current.pick === picks.current && inUse())
    // which closed sessions were viewed is not kept: those stay in the order of the list they are in
    const wanted: Lists = { open: orderMemos(open, order, viewedIds ?? []), closed: orderMemos(closed, order === 'viewed' ? 'sidebar' : order, []) }
    const placeOf = ({ sessionId }: MemoCardItem): number => shown.current.places.get(sessionId) ?? shown.current.places.size
    const held = (items: MemoCardItem[]): MemoCardItem[] => (holds ? [...items].sort((a, b) => placeOf(a) - placeOf(b)) : items)
    const drawn: Lists = { open: held(wanted.open), closed: held(wanted.closed) }
    const isBehind = [...drawn.open, ...drawn.closed].some((item, at) => item !== [...wanted.open, ...wanted.closed][at])
    useLayoutEffect(() => {
        shown.current = { pick: picks.current, places: new Map([...drawn.open, ...drawn.closed].map(({ sessionId }, at) => [sessionId, at])) }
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
        wasAwaited,
        pick: (next: MemoOrder): void => {
            picks.current++
            touched.current = false
            setOrder(next)
            storeMemoOrder(next)
        }
    }
}
