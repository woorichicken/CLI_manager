import { useEffect, useRef, type MouseEvent, type PointerEvent, type RefObject } from 'react'

const SETTLED_MS = 500
const ROW = '[data-press]'

interface Seen {
    top: number
    press: string | undefined
    changedAt: number
}

/**
 * A press on what acts (`data-acts`) is dropped when its row (`data-press`: what it stands for now) moved or became another
 * one under the finger, or did just before it, and when it is the second of a double tap. A keyboard's press is not.
 */
export function usePressGuard(list: RefObject<HTMLElement | null>): { onPointerDownCapture: (event: PointerEvent) => void; onClickCapture: (event: MouseEvent) => void } {
    const seen = useRef(new WeakMap<Element, Seen>())
    const down = useRef<{ row: Element; press: string | undefined; at: number } | null>(null)

    useEffect(() => {
        const box = list.current
        if (!box) return
        let scroller = box
        while (scroller.parentElement && !/^(auto|scroll)$/.test(getComputedStyle(scroller).overflowY)) {
            scroller = scroller.parentElement
        }
        const parts = new WeakSet<Element>()
        const look = (): void => {
            for (const part of Array.from(box.children)) {
                if (parts.has(part)) continue
                parts.add(part)
                sizes.observe(part)
            }
            for (const row of Array.from(box.querySelectorAll<HTMLElement>(ROW))) {
                // where it stands but for the person's own scrolling
                const top = row.getBoundingClientRect().top + scroller.scrollTop
                const { press } = row.dataset
                const last = seen.current.get(row)
                if (!last || Math.abs(last.top - top) > 1 || last.press !== press) seen.current.set(row, { top, press, changedAt: performance.now() })
            }
        }
        const sizes = new ResizeObserver(look)
        sizes.observe(box)
        look()
        const mutations = new MutationObserver(look)
        mutations.observe(box, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-press'] })
        return () => {
            mutations.disconnect()
            sizes.disconnect()
        }
    }, [list])

    const rowOf = (target: EventTarget): HTMLElement | null => (target as Element).closest('[data-acts]')?.closest<HTMLElement>(ROW) ?? null
    return {
        onPointerDownCapture: ({ target }) => {
            const row = rowOf(target)
            down.current = row && { row, press: row.dataset.press, at: performance.now() }
        },
        onClickCapture: (event) => {
            const row = rowOf(event.target)
            if (!row || event.detail === 0) return
            const pressed = down.current
            const changedAt = seen.current.get(row)?.changedAt ?? Infinity
            if (event.detail === 1 && pressed?.row === row && pressed.press === row.dataset.press && pressed.at - changedAt >= SETTLED_MS) return
            event.preventDefault()
            event.stopPropagation()
        }
    }
}
