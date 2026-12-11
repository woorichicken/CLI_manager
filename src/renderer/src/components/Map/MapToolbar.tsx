import React, { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronLeft, X } from 'lucide-react'
import { RelationFilter, type RelationFilterKey } from '../RelatedSessions/RelationFilter'
import type { MapEdgeKind } from '../../utils/sessionMap'
import { EDGE_STYLE } from './MapCanvas'
import { BOARD_STATE_COLOURS, BOARD_STATE_LABELS } from '../Board/BoardCard'
import type { SessionScreenState } from '../../../../shared/types'

export type MapView = 'list' | 'map'

interface MapToolbarProps {
    /** null = All sessions; else the session in the middle */
    aroundId: string | null
    aroundName: string
    total: number
    view: MapView
    onView: (view: MapView) => void
    filter: RelationFilterKey
    counts: Record<RelationFilterKey, number>
    onFilter: (filter: RelationFilterKey) => void
    onAll: () => void
    /** «Around» picked from the segment (no session yet) or a session picked from ▾ */
    onAround: (id: string) => void
    /** The session «Around» starts with when picked from All sessions: the one on screen. */
    fallbackAroundId: string | null
    /** Every session the picker offers, in the sidebar's order. */
    sessions: ReadonlyArray<{ id: string; name: string; workspaceName: string }>
    onClose: () => void
    /** The centre Back returns to (report 71fef679): a session's name, «All sessions», or null when there is none. */
    backLabel: string | null
    onBack: () => void
    /** Find in the Map, while the map is drawn (not Around › List, which has its own name filter). */
    find?: React.ReactNode
    focus?: React.ReactNode
}

/**
 * The legend's lines: the canvas's dash patterns, a shade lighter — the map's own greys are drawn for the dark canvas
 * and would hardly show at 18px in the toolbar.
 */
const LEGEND: Record<MapEdgeKind, { kind: MapEdgeKind; label: string; hint: string; stroke: string }> = {
    opened: { kind: 'opened', label: 'opened', hint: 'Its agent opened that session, or started working in it', stroke: '#8a8a96' },
    hand: { kind: 'hand', label: 'added by hand', hint: 'Dragged onto a session in the sidebar, or added in the list', stroke: EDGE_STYLE.hand.stroke },
    beside: { kind: 'beside', label: 'beside', hint: 'Under the same session as the one in the middle', stroke: '#8a8a96' },
    aside: { kind: 'aside', label: 'set aside', hint: 'Opened it, but a session added by hand took the place above it', stroke: '#8a8a96' }
}
const LEGEND_ALL = [LEGEND.opened, LEGEND.hand, LEGEND.aside]
const LEGEND_AROUND = [LEGEND.opened, LEGEND.hand, LEGEND.beside]

/**
 * The pills' colours (fb-1204b ec7cf50b): the dot each pill carries, in the poller's colours, with the sidebar summary's
 * words — most urgent first, as the summary orders them. The full state is the tooltip.
 */
const LEGEND_STATES: ReadonlyArray<{ state: SessionScreenState; label: string }> = [
    { state: 'waiting', label: 'waiting' },
    { state: 'error', label: 'error' },
    { state: 'done', label: 'done' },
    { state: 'working', label: 'working' },
    { state: 'idle', label: 'idle' }
]

const SEGMENT = 'flex items-center h-7 rounded-md border border-white/10 bg-white/[0.03] p-0.5 text-[12px]'
const segmentItem = (on: boolean): string =>
    `h-full flex items-center px-2.5 rounded transition-colors ${on ? 'bg-white/10 text-white' : 'text-gray-400 hover:text-gray-200'}`

/**
 * The Map tab's top row (mock mapBar): «Map» · All sessions | Around <session> ▾ · (Around) List | Map and the
 * relation filter the two share · the legend.
 */
export function MapToolbar(props: MapToolbarProps): React.ReactElement {
    const { aroundId, aroundName, total, view, onView, filter, counts, onFilter, onAll, onAround, fallbackAroundId, sessions, onClose, backLabel, onBack, find, focus } = props
    const [picking, setPicking] = useState(false)
    const [query, setQuery] = useState('')
    const pickerRef = useRef<HTMLDivElement>(null)
    const inputRef = useRef<HTMLInputElement>(null)

    useEffect(() => {
        if (!picking) return
        setQuery('')
        requestAnimationFrame(() => inputRef.current?.focus())
        const onDown = (event: MouseEvent): void => {
            if (!pickerRef.current?.contains(event.target as Node)) setPicking(false)
        }
        window.addEventListener('mousedown', onDown, true)
        return () => window.removeEventListener('mousedown', onDown, true)
    }, [picking])

    const matches = useMemo(() => {
        const words = query.toLowerCase().split(/\s+/).filter(Boolean)
        return sessions.filter(s => words.every(word => `${s.name} ${s.workspaceName}`.toLowerCase().includes(word))).slice(0, 50)
    }, [sessions, query])

    const pick = (id: string): void => {
        setPicking(false)
        onAround(id)
    }

    return (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2 border-b border-white/10" data-map-toolbar>
            <button
                type="button"
                onClick={onBack}
                disabled={backLabel === null}
                className="-ml-1.5 -mr-2 h-6 w-6 flex items-center justify-center rounded text-gray-400 hover:text-white hover:bg-white/10 disabled:opacity-30 disabled:hover:bg-transparent"
                title={backLabel === null ? 'Back (⌫) — no earlier center yet' : `Back to ${backLabel} (⌫)`}
                aria-label={backLabel === null ? 'Back' : `Back to ${backLabel}`}
                data-map-back
            >
                <ChevronLeft size={15} />
            </button>
            <b className="text-[14px] text-white">Map</b>
            <div className={SEGMENT} role="group" aria-label="Which sessions" data-map-scope={aroundId ? 'around' : 'all'}>
                <button type="button" className={segmentItem(!aroundId)} onClick={onAll} aria-pressed={!aroundId} data-map-scope-all>
                    All sessions
                </button>
                <div className="relative" ref={pickerRef}>
                    <button
                        type="button"
                        className={`${segmentItem(Boolean(aroundId))} flex items-center gap-1 max-w-[260px]`}
                        aria-pressed={Boolean(aroundId)}
                        aria-expanded={picking}
                        title={aroundId ? 'Pick another session for the middle' : 'One session in the middle'}
                        onClick={() => {
                            if (aroundId) setPicking(open => !open)
                            else if (fallbackAroundId) onAround(fallbackAroundId)
                            else setPicking(open => !open)
                        }}
                        data-map-scope-around
                    >
                        <span className="truncate">Around {aroundId ? <b className="font-medium" data-map-around-name>{aroundName}</b> : 'this session'}</span>
                        {aroundId && <ChevronDown size={12} className="shrink-0" />}
                    </button>
                    {picking && (
                        <div
                            className="absolute left-0 top-full mt-1 z-30 w-[280px] rounded-lg border border-white/10 bg-gray-900/95 backdrop-blur shadow-xl p-1.5"
                            data-map-around-picker
                            onKeyDown={event => {
                                if (event.key === 'Escape') {
                                    event.preventDefault()
                                    event.stopPropagation()
                                    setPicking(false)
                                }
                                // Enter that ends a Hangul composition only commits the syllable
                                if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.keyCode !== 229 && matches[0]) {
                                    event.preventDefault()
                                    pick(matches[0].id)
                                }
                            }}
                        >
                            <input
                                ref={inputRef}
                                value={query}
                                onChange={event => setQuery(event.target.value)}
                                placeholder="Session or workspace name"
                                aria-label="Find a session to put in the middle"
                                className="w-full mb-1 bg-white/5 border border-white/10 rounded px-2 py-1 text-[12px] text-gray-200 outline-none focus:border-blue-500/50"
                            />
                            <div className="max-h-[300px] overflow-y-auto">
                                {matches.map(s => (
                                    <button
                                        key={s.id}
                                        type="button"
                                        onClick={() => pick(s.id)}
                                        className={`w-full flex items-baseline gap-2 px-2 py-1 rounded text-left text-[12px] hover:bg-white/10 ${s.id === aroundId ? 'text-white' : 'text-gray-300'}`}
                                        data-map-around-option={s.id}
                                    >
                                        <span className="truncate">{s.name}</span>
                                        <span className="ml-auto shrink-0 text-[10.5px] text-gray-500 truncate max-w-[90px]">{s.workspaceName}</span>
                                    </button>
                                ))}
                                {matches.length === 0 && <div className="px-2 py-2 text-[11px] text-gray-500">No session matches.</div>}
                            </div>
                        </div>
                    )}
                </div>
            </div>
            {aroundId ? (
                <>
                    <div className={SEGMENT} role="group" aria-label="List or map" data-map-view={view}>
                        <button type="button" className={segmentItem(view === 'list')} aria-pressed={view === 'list'} onClick={() => onView('list')} data-map-view-option="list">List</button>
                        <button type="button" className={segmentItem(view === 'map')} aria-pressed={view === 'map'} onClick={() => onView('map')} data-map-view-option="map">Map</button>
                    </div>
                    <RelationFilter value={filter} counts={counts} onChange={onFilter} />
                </>
            ) : (
                <span className="text-[12px] text-gray-500" data-map-total>{total} sessions · who opened whom</span>
            )}
            {focus}
            {find}
            {/* the legend and the close button wrap together: a narrow row moves both down and breaks the legend between
                its two groups, rather than leaving the close button alone on a row of its own (fb-1204b) */}
            <div className="ml-auto flex items-center gap-x-2.5 min-w-0 max-w-full" data-map-toolbar-end>
            <span className="hidden min-[700px]:flex flex-wrap items-center justify-end gap-x-5 gap-y-1 min-w-0 text-[11.5px] text-gray-500" data-map-legend>
                {/* the pills' colours, then every line this view can draw (④): «beside» only around one session, «set aside»
                    only on the whole map. Two groups a wider gap apart (no divider: a row broken there would end on it), so a narrow
                    row breaks between them rather than inside one. */}
                <span className="flex items-center gap-2.5" data-map-legend-states>
                    {LEGEND_STATES.map(item => (
                        <span key={item.state} className="flex items-center gap-1" data-map-legend-state={item.state} title={BOARD_STATE_LABELS[item.state]}>
                            <span className="shrink-0 rounded-full" style={{ width: 7, height: 7, background: BOARD_STATE_COLOURS[item.state] }} aria-hidden />
                            <span>{item.label}</span>
                        </span>
                    ))}
                </span>
                <span className="flex items-center gap-2.5" data-map-legend-lines>
                    {(aroundId ? LEGEND_AROUND : LEGEND_ALL).map(item => (
                        <span key={item.kind} className="flex items-center gap-1" data-map-legend-item={item.kind} title={item.hint}>
                            <svg width="18" height="6" aria-hidden>
                                <line x1="0" y1="3" x2="18" y2="3" stroke={item.stroke} strokeWidth="1.5" strokeDasharray={EDGE_STYLE[item.kind].dash} />
                            </svg>
                            <span className={item.kind === 'hand' ? 'text-violet-400' : undefined}>{item.label}</span>
                        </span>
                    ))}
                </span>
            </span>
            <button type="button" onClick={onClose} className="shrink-0 p-1 rounded text-gray-500 hover:text-white hover:bg-white/10" title="Close tab" aria-label="Close the Map tab">
                <X size={13} />
            </button>
            </div>
        </div>
    )
}
