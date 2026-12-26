import { useEffect, useRef, useState, type RefObject } from 'react'
import { Check, Copy, CornerUpLeft } from 'lucide-react'
import { cutQuote, REPLY_PICK_MAX, SECTION_MAX, type FileComment } from '../../../shared/replyTo'

export type FilePick = Pick<FileComment, 'section' | 'quote'>

const REST_MS = 120
const COPIED_MS = 1500
const GAP_PX = 6
const EDGE_PX = 8
const FIRST_SIZE = { width: 180, height: 28 }

interface Spot {
    text: string
    section: string | null
    left: number
    top: number
}

function pickIn(box: HTMLElement): { text: string; range: Range } | null {
    const selection = window.getSelection()
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null
    const range = selection.getRangeAt(0)
    if (!range.intersectsNode(box)) return null
    if (!box.contains(range.startContainer) || !box.contains(range.endContainer)) {
        const inside = range.cloneRange()
        if (!box.contains(range.startContainer)) inside.setStart(box, 0)
        if (!box.contains(range.endContainer)) inside.setEnd(box, box.childNodes.length)
        selection.removeAllRanges()
        selection.addRange(inside)
    }
    const text = selection.toString().trim()
    return text ? { text, range: selection.getRangeAt(0) } : null
}

function endAtPointer(box: HTMLElement, pointer: { x: number; y: number }): void {
    const selection = window.getSelection()
    if (!selection?.anchorNode || !box.contains(selection.anchorNode) || box.contains(selection.focusNode)) return
    const view = box.getBoundingClientRect()
    const within = (at: number, from: number, to: number): number => Math.max(from + EDGE_PX, Math.min(at, to - EDGE_PX))
    const caret = document.caretRangeFromPoint(within(pointer.x, view.left, view.right), within(pointer.y, view.top, view.bottom))
    if (caret && box.contains(caret.startContainer)) selection.extend(caret.startContainer, caret.startOffset)
}

function sectionOf(range: Range, box: HTMLElement): string | null {
    const heading = Array.from(box.querySelectorAll('h1, h2, h3, h4, h5, h6'))
        .findLast((one) => one.contains(range.startContainer) || Boolean(one.compareDocumentPosition(range.startContainer) & Node.DOCUMENT_POSITION_FOLLOWING))
    const words = heading?.textContent?.replace(/\s+/g, ' ').trim()
    return words ? cutQuote(words, SECTION_MAX) : null
}

function placeUnder(range: Range, box: HTMLElement, size: { width: number; height: number }): { left: number; top: number } | null {
    const lines = Array.from(range.getClientRects()).filter((line) => line.width > 0)
    const last = lines.at(-1)
    const view = box.getBoundingClientRect()
    if (!last || last.bottom < view.top || lines[0].top > view.bottom) return null
    const under = last.bottom + GAP_PX
    const over = lines[0].top - GAP_PX - size.height
    const lowest = view.bottom - GAP_PX - size.height
    return {
        left: Math.max(view.left + EDGE_PX, Math.min(last.left, view.right - EDGE_PX - size.width)),
        top: under <= lowest ? under : over >= view.top ? over : lowest
    }
}

export function FilePreviewSelection({ box, frame, onComment }: {
    box: RefObject<HTMLElement | null>
    frame: RefObject<HTMLElement | null>
    onComment?: (pick: FilePick) => void
}): React.ReactElement | null {
    const [spot, setSpot] = useState<Spot | null>(null)
    const [copied, setCopied] = useState(false)
    const menu = useRef<HTMLDivElement>(null)

    useEffect(() => {
        const words = box.current
        let pressed = false
        let pointer = { x: 0, y: 0 }
        let timer = 0
        const look = (wait: number): void => {
            window.clearTimeout(timer)
            timer = window.setTimeout(() => {
                if (pressed || !words || !frame.current) return
                const pick = pickIn(words)
                const at = pick && placeUnder(pick.range, words, menu.current ? { width: menu.current.offsetWidth, height: menu.current.offsetHeight } : FIRST_SIZE)
                const origin = frame.current.getBoundingClientRect()
                setSpot(pick && at ? { text: pick.text, section: sectionOf(pick.range, words), left: at.left - origin.left - frame.current.clientLeft, top: at.top - origin.top - frame.current.clientTop } : null)
            }, wait)
        }
        const changed = (): void => {
            if (pressed && words) endAtPointer(words, pointer)
            look(REST_MS)
        }
        const move = (event: PointerEvent): void => { pointer = { x: event.clientX, y: event.clientY } }
        const moved = (): void => {
            setSpot(null)
            look(REST_MS)
        }
        const down = (event: PointerEvent): void => {
            if (event.button !== 0 || menu.current?.contains(event.target as Node)) return
            pressed = true
            move(event)
            setSpot(null)
        }
        const up = (): void => {
            if (!pressed) return
            if (words) endAtPointer(words, pointer)
            pressed = false
            look(0)
        }
        document.addEventListener('selectionchange', changed)
        window.addEventListener('pointerdown', down, true)
        window.addEventListener('pointermove', move, true)
        window.addEventListener('pointerup', up, true)
        window.addEventListener('pointercancel', up, true)
        window.addEventListener('resize', moved)
        words?.addEventListener('scroll', moved)
        return () => {
            window.clearTimeout(timer)
            document.removeEventListener('selectionchange', changed)
            window.removeEventListener('pointerdown', down, true)
            window.removeEventListener('pointermove', move, true)
            window.removeEventListener('pointerup', up, true)
            window.removeEventListener('pointercancel', up, true)
            window.removeEventListener('resize', moved)
            words?.removeEventListener('scroll', moved)
        }
    }, [box, frame])
    useEffect(() => setCopied(false), [spot?.text])
    useEffect(() => {
        if (!copied) return
        const timer = window.setTimeout(() => setCopied(false), COPIED_MS)
        return () => window.clearTimeout(timer)
    }, [copied])

    if (!spot) return null
    const button = 'inline-flex items-center gap-1.5 h-7 px-2.5 hover:bg-blue-500'
    return (
        <div
            ref={menu}
            data-testid="file-preview-selection"
            className="absolute z-10 flex rounded-md overflow-hidden bg-blue-600 text-white text-xs font-medium shadow-lg select-none divide-x divide-white/25"
            style={{ left: spot.left, top: spot.top }}
            onMouseDown={(event) => event.preventDefault()}
            onKeyDown={(event) => { if (event.key !== 'Escape') event.stopPropagation() }}
        >
            {onComment && (
                <button type="button" data-testid="file-preview-comment" className={button} title="Quote these words in the message box" onClick={() => onComment({ section: spot.section, quote: cutQuote(spot.text, REPLY_PICK_MAX) })}>
                    <CornerUpLeft size={12} aria-hidden="true" /> Comment
                </button>
            )}
            <button type="button" data-testid="file-preview-copy" className={button} title="Copy these words" onClick={() => void navigator.clipboard.writeText(spot.text).then(() => setCopied(true), () => undefined)}>
                {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />} {copied ? 'Copied' : 'Copy'}
            </button>
        </div>
    )
}
