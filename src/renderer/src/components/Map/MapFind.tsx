import React, { forwardRef } from 'react'
import { ChevronDown, ChevronUp, Search } from 'lucide-react'

interface MapFindProps {
    query: string
    onQuery: (query: string) => void
    /** how many pills match and which one is current (0-based) */
    count: number
    index: number
    onStep: (direction: 1 | -1) => void
}

const STEP_BUTTON = 'h-5 w-5 flex items-center justify-center rounded text-gray-400 hover:text-white hover:bg-white/10 disabled:opacity-40 disabled:hover:bg-transparent'

/**
 * Find in the Map (report cc5b1e47): a name box in the toolbar. Matching pills are outlined, the rest dimmed; Enter
 * moves to the next match (⇧Enter the one before) and scrolls it to the middle. The focus stays in the box — a pill
 * with the focus would take the next Enter as a press and leave for the session. Esc empties the box first; an empty
 * box lets Esc through, back to the session tab as anywhere on the Map.
 */
export const MapFind = forwardRef<HTMLInputElement, MapFindProps>(function MapFind({ query, onQuery, count, index, onStep }, ref) {
    const has = query.trim().length > 0
    return (
        <div className="flex items-center gap-1 rounded-md border border-white/10 bg-white/[0.03] pl-2 pr-1 h-7 text-[12px]" data-map-find>
            <Search size={12} className="shrink-0 text-gray-500" aria-hidden />
            <input
                ref={ref}
                value={query}
                onChange={event => onQuery(event.target.value)}
                onKeyDown={event => {
                    if (event.key === 'Escape' && query) {
                        event.preventDefault()
                        event.stopPropagation()
                        onQuery('')
                        return
                    }
                    // Enter that ends a Hangul composition only commits the syllable
                    if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                        event.preventDefault()
                        onStep(event.shiftKey ? -1 : 1)
                    }
                }}
                placeholder="Find in map (⌘F)"
                aria-label="Find a session in the map"
                className="w-[120px] bg-transparent text-gray-200 placeholder:text-gray-500 outline-none"
                data-map-find-input
            />
            {/* the count and arrows always hold their place: the box must not grow at the first letter, or the
                toolbar could wrap and push the map down while typing */}
            <span className={`shrink-0 w-[58px] text-right tabular-nums text-[11px] ${count ? 'text-gray-400' : 'text-amber-400/80'}`} data-map-find-count={has ? '' : undefined}>
                {has ? (count ? `${index + 1} / ${count}` : 'No match') : ''}
            </span>
            <button type="button" className={STEP_BUTTON} disabled={!count} onClick={() => onStep(-1)} title="Previous match (⇧Enter)" aria-label="Previous match" data-map-find-prev>
                <ChevronUp size={12} />
            </button>
            <button type="button" className={STEP_BUTTON} disabled={!count} onClick={() => onStep(1)} title="Next match (Enter)" aria-label="Next match" data-map-find-next>
                <ChevronDown size={12} />
            </button>
        </div>
    )
})
