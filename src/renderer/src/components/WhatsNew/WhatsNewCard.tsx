import { useEffect, useRef } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { PreviewMark } from '../PreviewMark'
import type { WhatsNewItem } from './whatsNewItems'

interface WhatsNewCardProps {
    items: readonly WhatsNewItem[]
    index: number
    onIndex: (index: number) => void
    /** opens the item's place (a tab, a Settings tab) */
    onShow: (item: WhatsNewItem) => void
    onClose: () => void
    /** the item's place is on screen already: no «Show me» */
    isShown: (item: WhatsNewItem) => boolean
    keysFor: (item: WhatsNewItem) => string | null
    /** goes up when «Show me» brought a page to front — the page takes the keyboard, the card takes it back */
    focusRequest: number
}

/** A page coming to front focuses itself in its effect; the card waits past that commit. */
const REFOCUS_DELAY_MS = 60

const NAV_BUTTON = 'rounded p-0.5 text-gray-400 hover:bg-white/10 hover:text-white disabled:opacity-30 disabled:hover:bg-transparent'

/** The What's new card: one feature per page, ‹ › and ←/→ while it has the keyboard, Esc or Got it to close. */
export function WhatsNewCard({ items, index, onIndex, onShow, onClose, isShown, keysFor, focusRequest }: WhatsNewCardProps) {
    const rootRef = useRef<HTMLDivElement>(null)
    const doneRef = useRef<HTMLButtonElement>(null)
    const latest = useRef({ index, count: items.length, onIndex, onClose })
    latest.current = { index, count: items.length, onIndex, onClose }
    const item = items[Math.min(index, items.length - 1)]

    useEffect(() => { doneRef.current?.focus() }, [])
    useEffect(() => {
        if (focusRequest === 0) return
        const timer = window.setTimeout(() => doneRef.current?.focus(), REFOCUS_DELAY_MS)
        return () => window.clearTimeout(timer)
    }, [focusRequest])

    useEffect(() => {
        const onKey = (event: KeyboardEvent): void => {
            if (!rootRef.current?.contains(document.activeElement)) return
            const { index: at, count, onIndex: go, onClose: close } = latest.current
            if (event.key === 'Escape') close()
            else if (event.key === 'ArrowLeft' && at > 0) go(at - 1)
            else if (event.key === 'ArrowRight' && at < count - 1) go(at + 1)
            else return
            event.preventDefault()
            event.stopPropagation()
        }
        window.addEventListener('keydown', onKey, true)
        return () => window.removeEventListener('keydown', onKey, true)
    }, [])

    const go = (next: number): void => {
        onIndex(next)
        requestAnimationFrame(() => {
            if (!rootRef.current?.contains(document.activeElement)) doneRef.current?.focus()
        })
    }

    if (!item) return null
    const keys = keysFor(item)
    const Sample = item.Sample
    return (
        <div
            ref={rootRef}
            className="fixed bottom-16 right-8 z-[62] w-[330px] rounded-xl border border-purple-400/50 bg-[#1a1a22] p-4 text-[13px] leading-relaxed shadow-2xl"
            role="dialog"
            aria-label={`What's new: ${item.title}`}
            data-whats-new-card={item.id}
        >
            <div className="mb-1 flex items-center gap-2">
                <h4 className="flex-1 text-[15px] font-semibold text-gray-100" data-whats-new-title>
                    {item.preview ? <PreviewMark>{item.title}</PreviewMark> : item.title}
                </h4>
                {items.length > 1 && (
                    <div className="flex items-center gap-1 text-[11px] tabular-nums text-gray-400">
                        <button type="button" className={NAV_BUTTON} onClick={() => go(index - 1)} disabled={index === 0} aria-label="Previous" title="Previous (←)" data-whats-new-prev>
                            <ChevronLeft size={15} />
                        </button>
                        <span data-whats-new-count>{index + 1} / {items.length}</span>
                        <button type="button" className={NAV_BUTTON} onClick={() => go(index + 1)} disabled={index === items.length - 1} aria-label="Next" title="Next (→)" data-whats-new-next>
                            <ChevronRight size={15} />
                        </button>
                    </div>
                )}
            </div>
            <Sample />
            <p className="mb-2.5 text-gray-300" data-whats-new-body>{item.body}</p>
            <p className="mb-3 text-gray-300" data-whats-new-path>
                Open it any time with {keys && <kbd className="rounded bg-white/10 px-1.5 font-mono text-[11px] text-gray-200">{keys}</kbd>}{keys ? ' or ' : ''}<b className="font-semibold">{item.path}</b>.
            </p>
            <div className="flex items-center justify-end gap-2">
                {!isShown(item) && (
                    <button type="button" className="rounded-md bg-blue-500/20 px-3 py-1.5 text-[12.5px] font-semibold text-blue-100 hover:bg-blue-500/30" onClick={() => onShow(item)} data-whats-new-show>
                        Show me
                    </button>
                )}
                <button ref={doneRef} type="button" className="rounded-md bg-purple-600 px-3.5 py-1.5 text-[12.5px] font-semibold text-white hover:bg-purple-500" onClick={onClose} data-whats-new-done>
                    Got it
                </button>
            </div>
        </div>
    )
}
