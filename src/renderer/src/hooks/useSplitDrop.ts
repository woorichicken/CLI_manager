import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react'
import { flushSync } from 'react-dom'
import { SESSION_TAB_DRAG_TYPE } from '../components/SessionTabs/SessionTabBar'
import { SESSION_DRAG_TYPE } from '../components/Sidebar/sessionDrop'
import { inSameSplitCell, splitCellAt, type SplitPoint } from '../utils/splitLayout'

/** A session dragged by its tab or its sidebar row. */
export interface SessionDrag {
    kind: 'tab' | 'row'
    id: string
}

const DRAG_TYPES = { tab: SESSION_TAB_DRAG_TYPE, row: SESSION_DRAG_TYPE } as const

/**
 * With what is dragged gone from the page no dragend comes: the drop zone goes this long after the last dragover, unless a
 * dragleave says so sooner, and comes back with the next. They come some twenty times a second, also while held still.
 */
const DRAG_SILENCE_MS = 100
/** For a row not before this long after the drag began: back from outside straight over a document or a web page, the drag is theirs and no dragover is heard. */
const ROW_SHOWN_MS = 3000
/** How soon it is seen that what is dragged has left the page. */
const DRAG_LOOK_MS = 50

const carriesSession = (data: DataTransfer | null): boolean => Object.values(DRAG_TYPES).some((type) => data?.types.includes(type))

function carriedSession(data: DataTransfer): SessionDrag | null {
    for (const kind of ['tab', 'row'] as const) {
        const id = data.getData(DRAG_TYPES[kind])
        if (id) return { kind, id }
    }
    return null
}

function pointIn(event: DragEvent<HTMLElement>): SplitPoint {
    const box = event.currentTarget.getBoundingClientRect()
    return { x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height }
}

/**
 * Dragging a tab or a sidebar row over the session area. The drop lands in the pane under the pointer of the split as it
 * will be (`paneCount` panes, the new one included), read from the drop itself, as is what was dropped; `drag` is for
 * drawing. The mark is where the last dragover pointed: only when the area has just changed its size can it be a beat
 * behind the pointer, until the next one.
 */
export function useSplitDrop({ paneCount, onDrop }: {
    paneCount: number
    /** `at`: the pane under the pointer, or undefined when the pointer was never read over the area. */
    onDrop: (dropped: SessionDrag, at: number | undefined) => void
}) {
    const [drag, setDrag] = useState<SessionDrag | null>(null)
    // Where the pointer is over the area, not which pane: panes may come and go under a drag held still.
    const [point, setPointState] = useState<SplitPoint | null>(null)
    // the drop reads the ref: dragover and drop can come before a render in between
    const pointRef = useRef<SplitPoint | null>(null)
    const setPoint = useCallback((next: SplitPoint | null): void => {
        pointRef.current = next
        // dragover comes some twenty times a second: drawn again only when it can change the mark
        setPointState((drawn) => (drawn && next && inSameSplitCell(drawn, next) ? drawn : next))
    }, [])
    /** What is dragged, also while the drop zone is away. */
    const held = useRef<SessionDrag | null>(null)
    const source = useRef<{ element: Node; began: number }>({ element: document, began: 0 })
    const silence = useRef(0)
    const hide = useCallback((): void => {
        window.clearTimeout(silence.current)
        setPoint(null)
        setDrag(null)
    }, [setPoint])
    const show = useCallback((silenceMs = DRAG_SILENCE_MS): void => {
        window.clearTimeout(silence.current)
        setDrag(held.current)
        const quietFrom = performance.now() + silenceMs
        const look = (): void => {
            const { element, began } = source.current
            const shownFor = held.current?.kind === 'row' ? ROW_SHOWN_MS : 0
            const wait = Math.max(quietFrom - performance.now(), began + shownFor - performance.now(), element.isConnected ? DRAG_LOOK_MS : 0)
            if (wait > 0) {
                silence.current = window.setTimeout(look, wait)
                return
            }
            hide()
        }
        look()
    }, [hide])
    const begin = useCallback((next: SessionDrag): void => {
        held.current = next
        show()
    }, [show])
    const end = useCallback((): void => {
        held.current = null
        hide()
    }, [hide])

    // No dragend comes once the dragged row or tab has left the page, though it can still be dropped. The mouse is silent
    // during a drag, so its first move or press says it is over. So does any other drag: a file or text from another app is
    // the terminal's or the Chat's, and the drop zone would lie over them.
    useEffect(() => {
        const onDragStart = (event: globalThis.DragEvent): void => { source.current = { element: event.target as Node, began: performance.now() } }
        const onMouseMove = (event: MouseEvent): void => { if (held.current && event.buttons === 0) end() }
        const heard = new AbortController()
        const options = { capture: true, signal: heard.signal }
        // Given up, or out of the window. The next press can come a few milliseconds later.
        const onDragLeave = (event: globalThis.DragEvent): void => {
            if (!event.relatedTarget && held.current) flushSync(() => show(0))
        }
        const onDragOver = (event: globalThis.DragEvent): void => {
            if (!held.current) return
            // what was under the drag may leave the page too, and its dragleave then never reaches the window
            ;(event.target as HTMLElement).addEventListener('dragleave', onDragLeave, options)
            flushSync(() => carriesSession(event.dataTransfer) ? show() : end())
        }
        window.addEventListener('dragstart', onDragStart, options)
        window.addEventListener('pointerdown', end, options)
        window.addEventListener('dragend', end, options)
        window.addEventListener('mousemove', onMouseMove, options)
        window.addEventListener('dragenter', onDragOver, options)
        window.addEventListener('dragover', onDragOver, options)
        window.addEventListener('dragleave', onDragLeave, options)
        return () => heard.abort()
    }, [end, show])

    return {
        drag,
        cell: point && splitCellAt(paneCount, point),
        begin,
        end,
        area: {
            onDragOver: (event: DragEvent<HTMLElement>): void => {
                if (!carriesSession(event.dataTransfer)) return
                event.preventDefault()
                setPoint(pointIn(event))
            },
            onDragLeave: (): void => setPoint(null),
            onDrop: (event: DragEvent<HTMLElement>): void => {
                const dropped = carriedSession(event.dataTransfer)
                const at = pointRef.current ? splitCellAt(paneCount, pointIn(event)) : undefined
                end()
                if (!dropped) return
                event.preventDefault()
                onDrop(dropped, at)
            }
        }
    }
}
