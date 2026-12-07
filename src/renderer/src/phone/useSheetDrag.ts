import { useCallback, useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react'

/**
 * A phone sheet pulled down to close (c6d99ee3 «드래그&내릴수도 있었으면»): the Related sheet and End session (where
 * closing is Cancel — nothing ends). The grab area is the handle and the sheet's head, not its rows: a list that
 * scrolls would fight a pull. Far enough or fast enough and the sheet slides away and `onClose` runs once; otherwise
 * it goes back. Board, Dock and Usage are whole-page panels, not sheets, and do not take this.
 *
 * The sheet follows the finger through its style (no render per move). The grab area has `touch-action: none`
 * (phone.css `.phone-sheet-grab`): without it the browser takes the pan and sends `pointercancel` mid-pull.
 */

/** a pull this far closes, or this share of the sheet's height when the sheet is short */
export const SHEET_CLOSE_DISTANCE_PX = 120
export const SHEET_CLOSE_SHARE = 0.35
/** a flick: this fast (px per ms) and past the slop below closes too */
export const SHEET_FLICK_SPEED = 0.5
export const SHEET_FLICK_MIN_PX = 24
/** less than this is a tap on whatever is under the finger (the ✕, a title) */
export const SHEET_DRAG_SLOP_PX = 6
/** how long the slide away / back takes */
export const SHEET_SETTLE_MS = 180
/** the finger's speed is read over this last stretch of the pull */
const SPEED_WINDOW_MS = 100

/** Whether a pull of `distance` px down, ending at `speed` px/ms, on a sheet `height` px tall, closes it. */
export function sheetPullCloses(distance: number, speed: number, height: number): boolean {
    if (distance <= 0) return false
    const far = Math.min(SHEET_CLOSE_DISTANCE_PX, Math.max(0, height) * SHEET_CLOSE_SHARE)
    if (distance >= far) return true
    return speed >= SHEET_FLICK_SPEED && distance >= SHEET_FLICK_MIN_PX
}

/** px/ms over the samples of the last SPEED_WINDOW_MS (downward positive) */
export function pullSpeed(samples: ReadonlyArray<{ y: number; t: number }>): number {
    if (samples.length < 2) return 0
    const last = samples[samples.length - 1]
    let first = samples[0]
    for (const sample of samples) {
        if (last.t - sample.t <= SPEED_WINDOW_MS) {
            first = sample
            break
        }
    }
    const span = last.t - first.t
    return span > 0 ? (last.y - first.y) / span : 0
}

interface Pull {
    pointerId: number
    startY: number
    pulling: boolean
    samples: Array<{ y: number; t: number }>
}

/**
 * `enabled` false: the sheet does not move under a finger (End session while its request is on the way — closing
 * then would look like a cancel while the session still ends).
 */
export function useSheetDrag(onClose: () => void, enabled = true): {
    sheet: React.RefObject<HTMLElement | null>
    scrim: React.RefObject<HTMLDivElement | null>
    grab: {
        onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void
        onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void
        onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void
        onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void
    }
} {
    const sheet = useRef<HTMLElement | null>(null)
    const scrim = useRef<HTMLDivElement | null>(null)
    const pull = useRef<Pull | null>(null)
    const closing = useRef(false)
    const timer = useRef<number | null>(null)
    const close = useRef(onClose)
    close.current = onClose
    const allowed = useRef(enabled)
    allowed.current = enabled

    // gone before the slide ended (Back, a row): no late onClose — it would close what is under the sheet
    useEffect(() => () => {
        if (timer.current !== null) window.clearTimeout(timer.current)
    }, [])

    const show = useCallback((offset: number, animate: boolean): void => {
        const box = sheet.current
        if (!box) return
        box.style.transition = animate ? `transform ${SHEET_SETTLE_MS}ms ease-out` : 'none'
        box.style.transform = offset > 0 ? `translateY(${offset}px)` : ''
        if (scrim.current) {
            const height = box.offsetHeight || 1
            scrim.current.style.transition = animate ? `opacity ${SHEET_SETTLE_MS}ms ease-out` : 'none'
            scrim.current.style.opacity = offset > 0 ? String(Math.max(0, 1 - offset / height)) : ''
        }
    }, [])

    const onPointerDown = useCallback((event: ReactPointerEvent<HTMLElement>): void => {
        if (!allowed.current || closing.current || pull.current || !event.isPrimary || event.button > 0) return
        pull.current = { pointerId: event.pointerId, startY: event.clientY, pulling: false, samples: [{ y: event.clientY, t: event.timeStamp }] }
    }, [])

    const onPointerMove = useCallback((event: ReactPointerEvent<HTMLElement>): void => {
        const now = pull.current
        if (!now || now.pointerId !== event.pointerId) return
        const distance = event.clientY - now.startY
        if (!now.pulling) {
            if (Math.abs(distance) < SHEET_DRAG_SLOP_PX) return
            // up first: not a pull to close — leave the finger to the page
            if (distance < 0) {
                pull.current = null
                return
            }
            now.pulling = true
            // held from here: a pull ends here even if the finger leaves the head; the tap under it is not clicked
            event.currentTarget.setPointerCapture?.(event.pointerId)
        }
        now.samples.push({ y: event.clientY, t: event.timeStamp })
        if (now.samples.length > 12) now.samples.shift()
        show(Math.max(0, distance), false)
    }, [show])

    const end = useCallback((event: ReactPointerEvent<HTMLElement>, cancelled: boolean): void => {
        const now = pull.current
        if (!now || now.pointerId !== event.pointerId) return
        pull.current = null
        if (!now.pulling) return
        const distance = Math.max(0, event.clientY - now.startY)
        // the speed of the moves, not of the lift: a finger that rested before lifting was not flicking
        const last = now.samples[now.samples.length - 1]
        const speed = event.timeStamp - last.t > SPEED_WINDOW_MS ? 0 : pullSpeed(now.samples)
        const height = sheet.current?.offsetHeight ?? 0
        if (!cancelled && sheetPullCloses(distance, speed, height)) {
            closing.current = true
            show(height || distance, true)
            timer.current = window.setTimeout(() => {
                timer.current = null
                close.current()
            }, SHEET_SETTLE_MS)
            return
        }
        show(0, true)
    }, [show])

    const onPointerUp = useCallback((event: ReactPointerEvent<HTMLElement>) => end(event, false), [end])
    const onPointerCancel = useCallback((event: ReactPointerEvent<HTMLElement>) => end(event, true), [end])

    return { sheet, scrim, grab: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel } }
}
