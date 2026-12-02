import React, { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, X } from 'lucide-react'
import { RelationFilter, type RelationFilterKey } from '../RelatedSessions/RelationFilter'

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
}

const SEGMENT = 'flex items-center rounded-md border border-white/10 bg-white/[0.03] p-0.5 text-[12px]'
const segmentItem = (on: boolean): string =>
    `px-2.5 py-0.5 rounded transition-colors ${on ? 'bg-white/10 text-white' : 'text-gray-400 hover:text-gray-200'}`

/**
 * The Map tab's top row (mock mapBar): «Map» · All sessions | Around <session> ▾ · (Around) List | Map and the
 * relation filter the two share · the legend.
 */
export function MapToolbar(props: MapToolbarProps): React.ReactElement {
    const { aroundId, aroundName, total, view, onView, filter, counts, onFilter, onAll, onAround, fallbackAroundId, sessions, onClose } = props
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
            <span className="ml-auto hidden min-[700px]:flex items-center gap-2.5 text-[11.5px] text-gray-500" data-map-legend>
                <span>── opened</span>
                <span className="text-violet-400">┄┄ added by hand</span>
            </span>
            <button type="button" onClick={onClose} className="ml-auto min-[700px]:ml-0 p-1 rounded text-gray-500 hover:text-white hover:bg-white/10" title="Close tab" aria-label="Close the Map tab">
                <X size={13} />
            </button>
        </div>
    )
}
