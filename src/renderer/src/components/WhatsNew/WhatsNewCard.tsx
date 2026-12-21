import { useEffect, useRef } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { PreviewMark } from '../PreviewMark'
import type { WhatsNewItem } from './whatsNewItems'

interface WhatsNewCardProps {
    items: readonly WhatsNewItem[]
    index: number
    onIndex: (index: number) => void
    onShow: (item: WhatsNewItem) => void
    onClose: () => void
    isShown: (item: WhatsNewItem) => boolean
    keysFor: (item: WhatsNewItem) => string | null
    focusRequest: number
    hidden: boolean
}

const REFOCUS_DELAY_MS = 60

const CARD_HEIGHT = 'h-[min(480px,calc(100vh-6rem))]'

const NAV_BUTTON = 'rounded p-0.5 text-gray-400 hover:bg-white/10 hover:text-white disabled:opacity-30 disabled:hover:bg-transparent'

export function WhatsNewCard({ items, index, onIndex, onShow, onClose, isShown, keysFor, focusRequest, hidden }: WhatsNewCardProps) {
    const rootRef = useRef<HTMLDivElement>(null)
    const doneRef = useRef<HTMLButtonElement>(null)
    const latest = useRef({ index, count: items.length, onIndex, onClose })
    latest.current = { index, count: items.length, onIndex, onClose }
    const item = items[Math.min(index, items.length - 1)]

    useEffect(() => { doneRef.current?.focus() }, [])
    useEffect(() => {
        if (focusRequest === 0) return
        let frame = 0
        const timer = window.setTimeout(() => {
            frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => doneRef.current?.focus()) })
        }, REFOCUS_DELAY_MS)
        return () => {
            window.clearTimeout(timer)
            cancelAnimationFrame(frame)
        }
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
            hidden={hidden}
            className={`fixed bottom-16 right-8 z-[62] w-[330px] ${CARD_HEIGHT} rounded-xl border border-purple-400/50 bg-[#1a1a22] p-4 text-[13px] leading-relaxed shadow-2xl`}
            role="region"
            aria-label={`What's new: ${item.title}`}
            data-whats-new-card={item.id}
        >
            {/* a display utility on the root would win over its `hidden` attribute (Tailwind's preflight rule is weaker) */}
            <div className="flex h-full flex-col">
                <div className="mb-1 flex shrink-0 items-start gap-2">
                    <h4 className="flex-1 text-[15px] font-semibold text-gray-100" data-whats-new-title>
                        {item.preview ? <PreviewMark>{item.title}</PreviewMark> : item.title}
                    </h4>
                    {items.length > 1 && (
                        <div className="flex shrink-0 items-center gap-1 pt-1 text-[11px] tabular-nums text-gray-400">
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
                <div className="min-h-0 flex-1 overflow-y-auto" data-whats-new-scroll key={item.id}>
                    <Sample />
                    <p className="mb-2.5 text-gray-300" data-whats-new-body>{item.body}</p>
                    <p className="mb-1 text-gray-300" data-whats-new-path>
                        Open it any time with {keys && <kbd className="rounded bg-white/10 px-1.5 font-mono text-[11px] text-gray-200">{keys}</kbd>}{keys ? ' or ' : ''}<b className="font-semibold">{item.path}</b>.
                    </p>
                </div>
                <div className="mt-3 flex shrink-0 items-center justify-end gap-2">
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
        </div>
    )
}
