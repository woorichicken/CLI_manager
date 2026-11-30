import { useCallback, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'

/** The size the person dragged the preview to (fb-1129 5c8154fd); absent: the preview's own default size. */
export const FILE_PREVIEW_SIZE_KEY = 'file-preview-size'
export const FILE_PREVIEW_MIN_WIDTH = 420
export const FILE_PREVIEW_MIN_HEIGHT = 240
/** The backdrop's padding (p-8 = 32px each side): the window never grows past the screen minus this. */
const WINDOW_MARGIN_PX = 64

export interface PreviewSize { width: number; height: number }

function savedSize(): PreviewSize | null {
    try {
        const value = JSON.parse(window.localStorage.getItem(FILE_PREVIEW_SIZE_KEY) ?? 'null') as Partial<PreviewSize> | null
        if (value && Number.isFinite(value.width) && Number.isFinite(value.height)) {
            return { width: Math.max(FILE_PREVIEW_MIN_WIDTH, value.width as number), height: Math.max(FILE_PREVIEW_MIN_HEIGHT, value.height as number) }
        }
    } catch {
        // blocked or broken storage: the default size
    }
    return null
}

function saveSize(size: PreviewSize | null): void {
    try {
        if (size === null) window.localStorage.removeItem(FILE_PREVIEW_SIZE_KEY)
        else window.localStorage.setItem(FILE_PREVIEW_SIZE_KEY, JSON.stringify(size))
    } catch {
        // a blocked storage only loses the size for the next preview
    }
}

/** Handles: the four edges and four corners. The window is centred, so a drag moves both sides — the grabbed edge follows the pointer. */
export const RESIZE_HANDLES = [
    { id: 'n', x: 0, y: -1 }, { id: 's', x: 0, y: 1 }, { id: 'e', x: 1, y: 0 }, { id: 'w', x: -1, y: 0 },
    { id: 'ne', x: 1, y: -1 }, { id: 'nw', x: -1, y: -1 }, { id: 'se', x: 1, y: 1 }, { id: 'sw', x: -1, y: 1 }
] as const

/**
 * Makes the preview window resizable. `windowRef` is the window element; its current box seeds the first drag.
 * `justResized` is true for the tick after a drag ends — a drag that lets go over the backdrop ends in a click on it,
 * which would close the preview.
 */
export function useResizablePreview(windowRef: RefObject<HTMLElement | null>) {
    const [size, setSize] = useState<PreviewSize | null>(savedSize)
    const [dragging, setDragging] = useState(false)
    const justResized = useRef(false)

    const clamp = (width: number, height: number): PreviewSize => ({
        width: Math.round(Math.max(FILE_PREVIEW_MIN_WIDTH, Math.min(window.innerWidth - WINDOW_MARGIN_PX, width))),
        height: Math.round(Math.max(FILE_PREVIEW_MIN_HEIGHT, Math.min(window.innerHeight - WINDOW_MARGIN_PX, height)))
    })

    const startDrag = useCallback((event: ReactPointerEvent<HTMLElement>, x: number, y: number) => {
        const box = windowRef.current?.getBoundingClientRect()
        if (event.button !== 0 || !box) return
        event.preventDefault()
        event.stopPropagation()
        const handle = event.currentTarget
        handle.setPointerCapture(event.pointerId)
        const startX = event.clientX
        const startY = event.clientY
        let last = clamp(box.width, box.height)
        setDragging(true)
        const move = (moved: PointerEvent): void => {
            last = clamp(box.width + 2 * x * (moved.clientX - startX), box.height + 2 * y * (moved.clientY - startY))
            setSize(last)
        }
        const end = (): void => {
            handle.removeEventListener('pointermove', move)
            handle.removeEventListener('pointerup', end)
            handle.removeEventListener('pointercancel', end)
            setDragging(false)
            saveSize(last)
            justResized.current = true
            window.setTimeout(() => { justResized.current = false }, 0)
        }
        handle.addEventListener('pointermove', move)
        handle.addEventListener('pointerup', end)
        handle.addEventListener('pointercancel', end)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [windowRef])

    const reset = useCallback(() => {
        setSize(null)
        saveSize(null)
    }, [])

    const style: CSSProperties | undefined = size
        ? { width: size.width, height: size.height, maxWidth: `calc(100vw - ${WINDOW_MARGIN_PX}px)`, maxHeight: `calc(100vh - ${WINDOW_MARGIN_PX}px)` }
        : undefined
    return { size, style, dragging, justResized, startDrag, reset }
}

const HANDLE_CLASS: Record<string, string> = {
    n: 'top-0 left-3 right-3 h-1.5 cursor-ns-resize',
    s: 'bottom-0 left-3 right-3 h-1.5 cursor-ns-resize',
    e: 'right-0 top-3 bottom-3 w-1.5 cursor-ew-resize',
    w: 'left-0 top-3 bottom-3 w-1.5 cursor-ew-resize',
    ne: 'top-0 right-0 w-3 h-3 cursor-nesw-resize',
    sw: 'bottom-0 left-0 w-3 h-3 cursor-nesw-resize',
    nw: 'top-0 left-0 w-3 h-3 cursor-nwse-resize',
    se: 'bottom-0 right-0 w-3 h-3 cursor-nwse-resize'
}

/** The eight grab areas, laid over the window's edge (the window is `relative`). */
export function PreviewResizeHandles({ onStart, onReset }: { onStart: (event: ReactPointerEvent<HTMLElement>, x: number, y: number) => void; onReset: () => void }) {
    return (
        <>
            {RESIZE_HANDLES.map((handle) => (
                <div
                    key={handle.id}
                    className={`absolute z-10 touch-none ${HANDLE_CLASS[handle.id]}`}
                    data-testid={`file-preview-resize-${handle.id}`}
                    role="separator"
                    aria-label="Resize preview"
                    title="Drag to resize · double-click to reset"
                    onPointerDown={(event) => onStart(event, handle.x, handle.y)}
                    onDoubleClick={onReset}
                />
            ))}
        </>
    )
}
