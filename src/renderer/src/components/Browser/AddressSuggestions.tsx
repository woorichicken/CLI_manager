import { useEffect, useMemo, useState } from 'react'
import { Globe, Server } from 'lucide-react'
import type { PortInfo } from '../../../../shared/types'
import { BROWSER_SUGGESTIONS_MAX, portSuggestions, type BrowserVisit } from '../../../../shared/browser'

export interface AddressSuggestion {
    kind: 'visit' | 'port'
    url: string
    title: string
    detail: string
}

/** What the address box offers for the words typed: pages opened before, then this Mac's servers. Read only while the list is up. */
export function useAddressSuggestions(open: boolean, query: string): { rows: AddressSuggestion[]; hasHistory: boolean; clear: () => void } {
    const [visits, setVisits] = useState<BrowserVisit[]>([])
    const [ports, setPorts] = useState<PortInfo[]>([])
    useEffect(() => {
        if (!open) return
        return window.api.onPortUpdate((next) => setPorts(next))
    }, [open])
    useEffect(() => {
        if (!open) return
        let current = true
        void window.api.browser.suggest(query).then((result) => {
            if (current && result.ok) setVisits(result.ok)
        })
        return () => { current = false }
    }, [open, query])
    const rows = useMemo(() => [
        ...visits.slice(0, BROWSER_SUGGESTIONS_MAX).map((visit): AddressSuggestion => ({ kind: 'visit', url: visit.url, title: visit.title || visit.url, detail: visit.url })),
        ...portSuggestions(ports, query, visits).map((port): AddressSuggestion => ({ kind: 'port', url: port.url, title: port.label, detail: port.detail }))
    ], [visits, ports, query])
    const clear = (): void => {
        void window.api.browser.clearVisits().then((result) => { if (result.ok) setVisits([]) })
    }
    return { rows, hasHistory: visits.length > 0, clear }
}

export const SUGGESTION_LIST_ID = 'browser-address-suggestions'
export const suggestionId = (index: number): string => `${SUGGESTION_LIST_ID}-${index}`

export function AddressSuggestions({ rows, picked, hasHistory, onHover, onChoose, onClear }: {
    rows: AddressSuggestion[]
    picked: number | null
    hasHistory: boolean
    onHover: (index: number) => void
    onChoose: (row: AddressSuggestion) => void
    onClear: () => void
}) {
    return (
        // the press must not take the caret out of the address box: its blur closes this list before the click lands
        <div
            data-browser-suggestions
            className="absolute left-0 right-0 top-full mt-1 z-30 rounded-md border border-white/15 bg-[#1b1d24] shadow-2xl overflow-hidden"
            onMouseDown={(event) => event.preventDefault()}
        >
            <div id={SUGGESTION_LIST_ID} role="listbox" aria-label="Address suggestions" className="max-h-[min(420px,60vh)] overflow-y-auto py-1">
                {rows.map((row, index) => (
                    <div
                        key={`${row.kind}:${row.url}`}
                        id={suggestionId(index)}
                        role="option"
                        aria-selected={index === picked}
                        data-browser-suggestion={row.kind}
                        data-url={row.url}
                        onMouseMove={() => onHover(index)}
                        onClick={() => onChoose(row)}
                        className={`flex items-center gap-2 px-2.5 py-1.5 cursor-pointer text-xs ${index === picked ? 'bg-blue-500/25' : ''}`}
                        title={row.url}
                    >
                        {row.kind === 'port' ? <Server size={12} className="text-emerald-300/80 shrink-0" /> : <Globe size={12} className="text-gray-500 shrink-0" />}
                        <span className="truncate text-gray-200 max-w-[55%] shrink-0">{row.title}</span>
                        {row.detail !== row.title && <span className="truncate text-gray-500 min-w-0">{row.detail}</span>}
                    </div>
                ))}
            </div>
            {hasHistory && (
                <button
                    type="button"
                    data-browser-clear-visits
                    className="w-full text-left px-2.5 py-1.5 border-t border-white/10 text-[11px] text-gray-500 hover:text-gray-200 hover:bg-white/5"
                    title="Forgets the pages listed here. Logins and cookies stay"
                    onClick={onClear}
                >
                    Clear history
                </button>
            )}
        </div>
    )
}
