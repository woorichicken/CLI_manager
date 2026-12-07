import { useEffect, useRef } from 'react'
import { X } from 'lucide-react'

export function MapIntroTip({ onShow, onClose, mapKey }: { onShow: () => void; onClose: () => void; mapKey: string | null }) {
    return (
        <div className="fixed bottom-12 right-6 z-[55] w-[340px] rounded bg-[#16161c] shadow-2xl" data-map-intro-tip role="status">
            <div className="p-3 bg-blue-500/10 border border-blue-500/20 rounded">
                <div className="flex items-start gap-2">
                    <p className="flex-1 text-xs text-blue-200">
                        <strong>Tip:</strong> Your sessions can also be seen as a Map — who opened what, and who is waiting for you.
                        {mapKey ? ` Open it any time with ${mapKey}.` : ''}
                    </p>
                    <button type="button" className="text-blue-200/60 hover:text-blue-100" onClick={onClose} aria-label="Close the tip" data-map-intro-close>
                        <X size={13} />
                    </button>
                </div>
                <div className="mt-2 flex justify-end">
                    <button type="button" className="rounded bg-blue-500/25 px-2.5 py-1 text-xs font-semibold text-blue-100 hover:bg-blue-500/35" onClick={onShow} data-map-intro-show>
                        Show me
                    </button>
                </div>
            </div>
        </div>
    )
}

const PILL = 'absolute flex h-6 items-center gap-1.5 rounded-full border border-white/15 bg-[#1f1f27] px-2.5 text-[10.5px] text-gray-200'

function SampleMap() {
    return (
        <div className="relative mb-3 h-[92px] rounded-lg border border-white/10 bg-black/30" aria-hidden="true" data-map-intro-sample>
            <svg className="absolute inset-0 h-full w-full" viewBox="0 0 300 92" preserveAspectRatio="none">
                <path d="M92 46 C 120 46, 120 22, 150 22" stroke="#a78bfa" strokeWidth="1.2" fill="none" />
                <path d="M92 46 C 120 46, 120 70, 150 70" stroke="#a78bfa" strokeWidth="1.2" fill="none" />
            </svg>
            <span className={`${PILL} left-3 top-[34px]`}><i className="h-1.5 w-1.5 rounded-full bg-gray-400" />lead</span>
            <span className={`${PILL} left-[150px] top-[10px]`}><i className="h-1.5 w-1.5 rounded-full bg-blue-400" />api · working</span>
            <span className={`${PILL} left-[150px] top-[58px]`}><i className="h-1.5 w-1.5 rounded-full bg-amber-400" />web · waiting</span>
        </div>
    )
}

export function MapIntroCoach({ onClose, mapKey }: { onClose: () => void; mapKey: string | null }) {
    const buttonRef = useRef<HTMLButtonElement>(null)
    const close = useRef(onClose)
    close.current = onClose
    useEffect(() => {
        buttonRef.current?.focus()
        const onKey = (event: KeyboardEvent): void => {
            if (event.key !== 'Escape') return
            event.preventDefault()
            event.stopPropagation()
            close.current()
        }
        window.addEventListener('keydown', onKey, true)
        return () => window.removeEventListener('keydown', onKey, true)
    }, [])
    return (
        <div className="fixed bottom-16 right-8 z-[62] w-[330px] rounded-xl border border-purple-400/50 bg-[#1a1a22] p-4 text-[13px] leading-relaxed shadow-2xl" role="dialog" aria-label="This is your Map" data-map-intro-coach>
            <h4 className="mb-1.5 text-[15px] font-semibold text-gray-100">This is your Map</h4>
            <SampleMap />
            <p className="mb-2.5 text-gray-300">
                When an agent opens sessions for its work, each line here joins them — so you see who is working and who waits for you.
                Click a session to peek at it; double-click to center on it.
            </p>
            <p className="mb-3 text-gray-300">
                Open it any time with {mapKey && <kbd className="rounded bg-white/10 px-1.5 font-mono text-[11px] text-gray-200">{mapKey}</kbd>}{mapKey ? ' or ' : ''}<b className="font-semibold">View ▾ › Map</b>.
            </p>
            <div className="flex justify-end">
                <button ref={buttonRef} type="button" className="rounded-md bg-purple-600 px-3.5 py-1.5 text-[12.5px] font-semibold text-white hover:bg-purple-500" onClick={onClose} data-map-intro-done>
                    Got it
                </button>
            </div>
        </div>
    )
}
