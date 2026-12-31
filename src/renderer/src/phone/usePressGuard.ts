import { useEffect, useRef, type MouseEvent, type PointerEvent, type RefObject } from 'react'

const SETTLED_MS = 500
/** nobody aims at a new place faster than this */
const AIMED_MS = 150
const ROW = '[data-press]'

interface Seen {
    top: number
    press: string | undefined
    changedAt: number
    /** drawn with the list, and in its place since */
    isFirst: boolean
}

/**
 * A press on what acts (`data-acts`) is dropped when its row (`data-press`: what it stands for now) moved or became another
 * one under the finger, or did just before it, and when it is the second of a double tap. A keyboard's press is not.
 * What only opens (`data-acts="open"`), and all of a list with `onlyAimed`, is dropped when it moved, after the list came up, too late to be aimed at; a second tap counts.
 */
export function usePressGuard(list: RefObject<HTMLElement | null>, { onlyAimed = false } = {}): { onPointerDownCapture: (event: PointerEvent) => void; onClickCapture: (event: MouseEvent) => void } {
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
        let isFirst = true
        let scrolledTo = scroller.scrollTop
        const onScroll = (): void => { scrolledTo = scroller.scrollTop }
        scroller.addEventListener('scroll', onScroll)
        const look = (): void => {
            for (const part of Array.from(box.children)) {
                if (parts.has(part)) continue
                parts.add(part)
                sizes.observe(part)
            }
            const rows = Array.from(box.querySelectorAll<HTMLElement>(ROW))
            // Chrome's scroll anchoring: what changes above the screen scrolls the list along, and the rows stay where they are
            const along = scroller.scrollTop - scrolledTo
            // and what ends the list sooner, at its end, brings them down
            const isPulledBack = along < 0 && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1
            for (const row of rows) {
                // where it stands but for the person's own scrolling
                const top = row.getBoundingClientRect().top + scroller.scrollTop
                const { press } = row.dataset
                const last = seen.current.get(row)
                const by = last && last.press === press ? top - last.top : Infinity
                if (Math.abs(by) <= 1 && !isPulledBack) continue
                if (Math.abs(by - along) <= 1) last!.top = top
                else seen.current.set(row, { top, press, changedAt: performance.now(), isFirst })
            }
            isFirst &&= rows.length === 0
            onScroll()
        }
        const sizes = new ResizeObserver(look)
        sizes.observe(box)
        look()
        const mutations = new MutationObserver(look)
        mutations.observe(box, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-press'] })
        return () => {
            scroller.removeEventListener('scroll', onScroll)
            mutations.disconnect()
            sizes.disconnect()
        }
    }, [list])

    const actOf = (target: EventTarget): HTMLElement | null => (target as Element).closest<HTMLElement>('[data-acts]')
    const rowOf = (target: EventTarget): HTMLElement | null => actOf(target)?.closest<HTMLElement>(ROW) ?? null
    return {
        onPointerDownCapture: ({ target }) => {
            const row = rowOf(target)
            down.current = row && { row, press: row.dataset.press, at: performance.now() }
        },
        onClickCapture: (event) => {
            const row = rowOf(event.target)
            if (!row || event.detail === 0) return
            const isAimed = onlyAimed || actOf(event.target)!.dataset.acts === 'open'
            const pressed = down.current
            const { changedAt = Infinity, isFirst = false } = seen.current.get(row) ?? {}
            const isInPlace = pressed !== null && ((isAimed && isFirst) || pressed.at - changedAt >= (isAimed ? AIMED_MS : SETTLED_MS))
            if ((isAimed || event.detail === 1) && pressed?.row === row && pressed.press === row.dataset.press && isInPlace) return
            event.preventDefault()
            event.stopPropagation()
        }
    }
}
