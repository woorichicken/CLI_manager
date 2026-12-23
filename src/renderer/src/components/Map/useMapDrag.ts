import { useEffect, type RefObject } from 'react'

/** Less than this is a press with an unsteady hand, not a drag. */
export const MAP_DRAG_START_PX = 4

/** The press starts on the map itself: the left button, not on a pill, and not on a scroll bar (outside the client box). */
export function startsMapDrag(event: Pick<PointerEvent, 'button' | 'ctrlKey' | 'pointerType' | 'clientX' | 'clientY' | 'target'>, body: HTMLElement): boolean {
    if (event.button !== 0 || event.ctrlKey || event.pointerType === 'touch') return false
    if ((event.target as Element | null)?.closest?.('button, a, input, [data-map-node]')) return false
    const box = body.getBoundingClientRect()
    return event.clientX - box.left < body.clientWidth && event.clientY - box.top < body.clientHeight
}

const canMove = (body: HTMLElement): boolean => body.scrollWidth > body.clientWidth || body.scrollHeight > body.clientHeight

/**
 * Dragging an empty spot moves the map (f08ae18b): it scrolls the box, so a map that fits its box stays where it is.
 * Pills keep every press of theirs — a drag never starts on one, and never moves one: the layout is the app's.
 */
export function useMapDrag(bodyRef: RefObject<HTMLElement | null>, enabled: boolean, onStart: () => void, box: unknown): void {
    useEffect(() => {
        const body = bodyRef.current
        if (!enabled || !body) return
        let drag: { id: number; x: number; y: number; left: number; top: number; moving: boolean } | null = null
        const cursor = (value: string): void => { body.style.cursor = value }
        const end = (): void => {
            if (!drag) return
            if (body.hasPointerCapture(drag.id)) body.releasePointerCapture(drag.id)
            drag = null
            delete body.dataset.mapDragging
            cursor(canMove(body) ? 'grab' : '')
        }
        const down = (event: PointerEvent): void => {
            if (!startsMapDrag(event, body) || !canMove(body)) return
            drag = { id: event.pointerId, x: event.clientX, y: event.clientY, left: body.scrollLeft, top: body.scrollTop, moving: false }
        }
        const move = (event: PointerEvent): void => {
            if (!drag || event.pointerId !== drag.id) {
                cursor(canMove(body) ? 'grab' : '')
                return
            }
            // the button was let go outside the window
            if ((event.buttons & 1) === 0) return end()
            const dx = event.clientX - drag.x
            const dy = event.clientY - drag.y
            if (!drag.moving) {
                if (Math.hypot(dx, dy) < MAP_DRAG_START_PX) return
                drag.moving = true
                body.setPointerCapture(drag.id)
                body.dataset.mapDragging = 'true'
                cursor('grabbing')
                onStart()
            }
            body.scrollLeft = drag.left - dx
            body.scrollTop = drag.top - dy
        }
        body.addEventListener('pointerdown', down)
        body.addEventListener('pointermove', move)
        body.addEventListener('pointerup', end)
        body.addEventListener('pointercancel', end)
        return () => {
            end()
            cursor('')
            body.removeEventListener('pointerdown', down)
            body.removeEventListener('pointermove', move)
            body.removeEventListener('pointerup', end)
            body.removeEventListener('pointercancel', end)
        }
    }, [bodyRef, enabled, onStart, box])
}
