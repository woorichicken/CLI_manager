import { useEffect, useRef, useState, type RefObject } from 'react'
import { CornerUpLeft } from 'lucide-react'
import type { ReplyTo } from '../../../../shared/replyTo'
import { chatZoom } from './chatZoom'

/** A drag, or Android's handles, say many times where the selection is: read it once it rests. */
const REST_MS = 120
/** A tap on the button may clear the selection before it clicks. */
const LINGER_MS = 300
const GAP_PX = 8
const EDGE_PX = 8

interface Spot {
    reply: ReplyTo
    left: number
    top: number
}

/** The end of the picked words: beside it, or under its line where more words follow there. */
function besideSelection(range: Range, scroller: HTMLElement, button: { width: number; height: number }): { left: number; top: number } | null {
    const rects = range.getClientRects()
    const end = rects[rects.length - 1]
    const view = scroller.getBoundingClientRect()
    if (!end || end.bottom < view.top || end.top > view.bottom) return null
    const rest = document.createRange()
    rest.setStart(range.endContainer, range.endOffset)
    const block = (range.endContainer instanceof Element ? range.endContainer : range.endContainer.parentElement)?.closest('p, li, td, th, h1, h2, h3, h4, h5, h6, pre, blockquote')
    if (block) rest.setEnd(block, block.childNodes.length)
    const wordsFollow = Array.from(rest.getClientRects()).some((rect) => rect.width > 1 && rect.left >= end.right - 1 && rect.top < end.bottom && rect.bottom > end.top)
    const fits = end.right + GAP_PX + button.width <= view.right - EDGE_PX
    const left = !wordsFollow && fits ? end.right + GAP_PX : Math.max(view.left + EDGE_PX, Math.min(end.right - button.width / 2, view.right - EDGE_PX - button.width))
    const under = end.bottom + 4
    const top = !wordsFollow && fits ? end.top + (end.height - button.height) / 2 : under + button.height > view.bottom ? end.top - button.height - 4 : under
    return { left, top }
}

/**
 * «Reply» for the words picked in an answer. With a mouse it stands at their end; on a touch screen, where the system's
 * own menu and handles are there, over the message box.
 */
export function ReplyToSelection({ scroller, touch, hidden, read, onReply }: {
    scroller: RefObject<HTMLDivElement | null>
    touch: boolean
    hidden: boolean
    /** the pick, when both its ends are in one answer */
    read: () => { reply: ReplyTo; range: Range } | null
    onReply: (reply: ReplyTo) => void
}) {
    const [spot, setSpot] = useState<Spot | null>(null)
    const button = useRef<HTMLButtonElement>(null)
    const readRef = useRef(read)
    readRef.current = read
    useEffect(() => {
        let pressed = false
        let timer = 0
        const look = (wait: number): void => {
            window.clearTimeout(timer)
            timer = window.setTimeout(() => {
                const box = scroller.current
                if (pressed || !box) return
                const pick = readRef.current()
                if (!pick) return setSpot(null)
                if (touch) return setSpot({ reply: pick.reply, left: 0, top: 0 })
                const zoom = chatZoom()
                const size = { width: (button.current?.offsetWidth ?? 74) * zoom, height: (button.current?.offsetHeight ?? 24) * zoom }
                const at = besideSelection(pick.range, box, size)
                const origin = box.closest('.chat-main')?.getBoundingClientRect()
                setSpot(at && origin ? { reply: pick.reply, left: (at.left - origin.left) / zoom, top: (at.top - origin.top) / zoom } : null)
            }, wait)
        }
        const changed = (): void => look(window.getSelection()?.isCollapsed === false ? REST_MS : LINGER_MS)
        const down = (event: PointerEvent): void => {
            if (event.pointerType !== 'mouse' || event.button !== 0 || button.current?.contains(event.target as Node)) return
            pressed = true
            setSpot(null)
        }
        const up = (): void => {
            if (!pressed) return
            pressed = false
            look(0)
        }
        const moved = (): void => {
            if (touch) return
            setSpot(null)
            look(REST_MS)
        }
        const box = scroller.current
        document.addEventListener('selectionchange', changed)
        window.addEventListener('pointerdown', down, true)
        window.addEventListener('pointerup', up, true)
        window.addEventListener('pointercancel', up, true)
        window.addEventListener('resize', moved)
        box?.addEventListener('scroll', moved)
        return () => {
            window.clearTimeout(timer)
            document.removeEventListener('selectionchange', changed)
            window.removeEventListener('pointerdown', down, true)
            window.removeEventListener('pointerup', up, true)
            window.removeEventListener('pointercancel', up, true)
            window.removeEventListener('resize', moved)
            box?.removeEventListener('scroll', moved)
        }
    }, [scroller, touch])
    if (!spot || hidden) return null
    return (
        <button
            ref={button}
            type="button"
            className="chat-reply-selection"
            data-testid="chat-reply-selection"
            style={touch ? undefined : { left: spot.left, top: spot.top }}
            title="Reply to these words"
            // the pick must outlive the press
            onPointerDown={(event) => event.preventDefault()}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
                window.getSelection()?.removeAllRanges()
                setSpot(null)
                onReply(spot.reply)
            }}
        >
            <CornerUpLeft size={touch ? 16 : 13} aria-hidden="true" /> {touch ? 'Reply to selection' : 'Reply'}
        </button>
    )
}
