import { useEffect, useLayoutEffect, useMemo, useRef, useState, type TouchList } from 'react'
import { Minus, Plus, Search, Share2, X } from 'lucide-react'
import type { PhoneRelatedResponse, PhoneSession, PhoneSessionsResponse } from '../../../shared/phone'
import { PHONE_API } from '../../../shared/phone'
import { getJson } from './api'
import { aroundLayout, edgePath, fitMapZoom, FOREST_MARGIN, forestLayout, MAP_ZOOM_STEPS, nextMapZoom, type AroundPart, type MapLayout } from './phoneMap'
import { leadAt, leadGroups, viewLine } from './mapLeads'
import { searchMapSessions } from './mapSearch'
import { PhoneMapOutline } from './PhoneMapOutline'
import { PhoneMapPill } from './PhoneMapPill'
import { PhoneMapSearchBox, PhoneMapSearchResults } from './PhoneMapSearch'
import { listedSessions, ownTree } from './sessionListLines'
import './phone-dock.css'
import './phone-map.css'

export type MapMode = 'around' | 'all'

/** room the leads' rail keeps free at the map's right edge */
const RAIL_SPACE_PX = 20
const MIN_OUTLINE_LEADS = 2
const NOTHING_UNFOLDED: ReadonlySet<AroundPart> = new Set()

export function PhoneMapPanel({
    data,
    startId,
    onClose,
    onOpen
}: {
    data: PhoneSessionsResponse | null
    startId: string | null
    onClose: () => void
    onOpen: (session: PhoneSession) => void
}) {
    const sessions = useMemo(() => (data ? listedSessions(data) : []), [data])
    const byId = useMemo(() => new Map(sessions.map((session) => [session.id, session])), [sessions])
    const startable = startId && byId.has(startId) ? startId : null
    const [mode, setMode] = useState<MapMode>(startable ? 'around' : 'all')
    const [centreId, setCentreId] = useState<string | null>(startable)
    const [related, setRelated] = useState<{ id: string; body: PhoneRelatedResponse } | null>(null)
    const [unfolded, setUnfolded] = useState<{ id: string; parts: ReadonlySet<AroundPart> } | null>(null)
    const [failed, setFailed] = useState(false)
    const [searching, setSearching] = useState(false)
    const [query, setQuery] = useState('')
    const [foundId, setFoundId] = useState<string | null>(null)
    const [outlineOpen, setOutlineOpen] = useState(false)
    const [seenLead, setSeenLead] = useState<string | null>(null)
    const [pickedLead, setPickedLead] = useState<string | null>(null)
    const canvas = useRef<HTMLDivElement>(null)
    const [{ width, height }, setSize] = useState({ width: 390, height: 0 })
    const [zoom, setZoom] = useState<number | null>(null)

    useLayoutEffect(() => {
        const element = canvas.current
        if (!element) return
        const measure = (): void => setSize({ width: element.clientWidth, height: element.clientHeight })
        measure()
        const observer = new ResizeObserver(measure)
        observer.observe(element)
        return () => observer.disconnect()
    }, [])

    useEffect(() => {
        if (mode !== 'around' || !centreId) return
        let stopped = false
        setFailed(false)
        getJson<PhoneRelatedResponse>(`${PHONE_API.related}/${encodeURIComponent(centreId)}`)
            .then((body) => {
                if (!stopped) setRelated({ id: centreId, body })
            })
            .catch(() => {
                if (!stopped) setFailed(true)
            })
        return () => {
            stopped = true
        }
    }, [mode, centreId])

    const forest = useMemo(() => {
        const tree = data ? ownTree(data) : null
        return tree && { rows: tree.rows.filter((row) => byId.has(row.id)), unlinked: tree.unlinked.filter((id) => byId.has(id)) }
    }, [data, byId])
    const layout: MapLayout | null = useMemo(() => {
        if (mode === 'all') return forest && forestLayout(forest.rows, forest.unlinked, width)
        if (!centreId || related?.id !== centreId) return null
        const { body } = related
        const known = { ...body, above: body.above.filter((row) => byId.has(row.id)), beside: body.beside.filter((row) => byId.has(row.id)), below: body.below.filter((row) => byId.has(row.id)) }
        return aroundLayout(centreId, known, width, unfolded?.id === centreId ? unfolded.parts : NOTHING_UNFOLDED)
    }, [mode, centreId, related, unfolded, forest, width, byId])

    const lastLayout = useRef<MapLayout | null>(null)
    if (layout) lastLayout.current = layout
    const drawn = layout ?? (mode === 'around' && !failed ? lastLayout.current : null)
    const leads = useMemo(() => {
        const groups = mode === 'all' && forest && layout ? leadGroups(forest.rows, forest.unlinked, layout, byId) : []
        return groups.length >= MIN_OUTLINE_LEADS ? groups : []
    }, [mode, forest, layout, byId])
    const railSpace = leads.length > 0 ? RAIL_SPACE_PX : 0
    const shownZoom = mode === 'all' && layout ? (zoom ?? fitMapZoom(layout.width, width - railSpace)) : 1
    const found = useMemo(() => (searching && data ? searchMapSessions(data, query) : null), [searching, data, query])

    const follow = useRef<{ id: string; align: 'middle' | 'start' } | null>(null)
    const placed = useRef<string | null>(null)
    const allScroll = useRef({ left: 0, top: 0 })
    const [, setJump] = useState(0)
    const jumpTo = (id: string, align: 'middle' | 'start'): void => {
        follow.current = { id, align }
        setJump((n) => n + 1)
    }
    /** where the last jump left the map, and how big it was then */
    const jumpedTo = useRef<number[]>([])
    const placeOf = (element: HTMLElement): number[] => [element.scrollLeft, element.scrollTop, element.clientWidth, element.clientHeight, element.scrollHeight]
    /** where on the screen the picked lead stood after its jump: anywhere else, what the person sees is what counts */
    const pickedSpot = useRef<{ y: number; height: number } | null>(null)
    const noteLead = (): void => {
        const element = canvas.current
        if (!element) return
        setSeenLead(leadAt(leads, viewLine(element.scrollTop, element.clientHeight, element.scrollHeight) / shownZoom))
        const node = pickedLead === null ? undefined : layout?.nodes.find(({ id }) => id === pickedLead)
        const spot = node ? { y: node.y * shownZoom - element.scrollTop, height: element.clientHeight } : null
        const last = pickedSpot.current
        if (!spot || !last || follow.current) pickedSpot.current = spot
        else if (Math.abs(spot.y - last.y) > 1 || spot.height !== last.height) setPickedLead(null)
    }

    // a jump stays on its pill while the keyboard goes away or the list refreshes, until a finger takes the map over
    useLayoutEffect(() => {
        const element = canvas.current
        if (!element || !layout) return
        const place = mode === 'all' ? 'all' : `around ${centreId}`
        if (placed.current !== place) {
            placed.current = place
            if (mode === 'around' && centreId) follow.current = { id: centreId, align: 'middle' }
            else if (!follow.current) element.scrollTo(allScroll.current)
        }
        const target = follow.current && layout.nodes.find((node) => node.id === follow.current?.id)
        if (target) {
            const left = follow.current?.align === 'start' ? (target.x - layout.pillWidth / 2 - FOREST_MARGIN) * shownZoom : target.x * shownZoom - element.clientWidth / 2
            element.scrollTo({ left, top: target.y * shownZoom - element.clientHeight / 2 })
            jumpedTo.current = placeOf(element)
        }
        noteLead()
    })

    const pinch = useRef<{ distance: number; zoom: number } | null>(null)
    const eatNextClick = useRef(false)
    const spread = (touches: TouchList): number => Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY)
    const centre = centreId ? byId.get(centreId) : undefined

    const show = (next: MapMode): void => {
        if (next !== mode) follow.current = null
        setMode(next)
        setOutlineOpen(false)
        setFoundId(null)
        setPickedLead(null)
    }
    const putInMiddle = (id: string): void => {
        setCentreId(id)
        show('around')
    }
    const closeSearch = (): void => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
        setSearching(false)
        setQuery('')
    }
    const pickFound = (session: PhoneSession): void => {
        closeSearch()
        if (mode === 'all' && layout?.nodes.some((node) => node.id === session.id)) {
            setPickedLead(null)
            setFoundId(session.id)
            jumpTo(session.id, 'middle')
            return
        }
        putInMiddle(session.id)
        jumpTo(session.id, 'middle')
    }
    const togglePart = (part: AroundPart): void => {
        if (!centreId) return
        const parts = new Set(unfolded?.id === centreId ? unfolded.parts : [])
        if (!parts.delete(part)) parts.add(part)
        setUnfolded({ id: centreId, parts })
    }

    return (
        <section className="phone-dock-panel phone-map-panel" data-testid="phone-map-panel" aria-label="Map">
            {searching ? (
                <PhoneMapSearchBox query={query} onQuery={setQuery} onEnter={() => found?.[0] && pickFound(found[0])} onCancel={closeSearch} />
            ) : (
                <header className="phone-dock-head phone-map-head">
                    <Share2 size={16} aria-hidden="true" />
                    <span className="phone-dock-title">Map</span>
                    <span className="phone-dock-order">{sessions.length} sessions</span>
                    <button
                        type="button"
                        className="phone-icon-button"
                        aria-label="Find a session on the map"
                        data-testid="phone-map-search-open"
                        onClick={() => {
                            setOutlineOpen(false)
                            setSearching(true)
                        }}
                    >
                        <Search size={18} />
                    </button>
                    <button type="button" className="phone-icon-button" aria-label="Close map" data-testid="phone-map-close" onClick={onClose}>
                        <X size={18} />
                    </button>
                </header>
            )}
            <div className="phone-map-modes" role="tablist" aria-label="Map view">
                <button type="button" role="tab" aria-selected={mode === 'around'} data-testid="phone-map-mode-around" disabled={!centreId} onClick={() => show('around')}>
                    {centre ? `Around ${centre.name}` : 'Around a session'}
                </button>
                <button type="button" role="tab" aria-selected={mode === 'all'} data-testid="phone-map-mode-all" onClick={() => show('all')}>
                    All
                </button>
            </div>
            <div className="phone-map-body">
                <div
                    className="phone-map-canvas"
                    ref={canvas}
                    data-testid="phone-map-canvas"
                    data-mode={mode}
                    onScroll={(event) => {
                        // scrolled with no finger or wheel (a keyboard, VoiceOver); one that came with a new size is the browser's own
                        const [left, top, ...size] = placeOf(event.currentTarget)
                        const [wasLeft, wasTop, ...wasSize] = jumpedTo.current
                        if (size.every((side, i) => side === wasSize[i]) && Math.abs(left - wasLeft) + Math.abs(top - wasTop) > 1) follow.current = null
                        if (placed.current === 'all') allScroll.current = { left: event.currentTarget.scrollLeft, top: event.currentTarget.scrollTop }
                        noteLead()
                    }}
                    onWheel={() => {
                        follow.current = null
                    }}
                    onPointerDownCapture={(event) => {
                        follow.current = null
                        eatNextClick.current = false
                        if ((event.target as Element).closest('.phone-map-float')) return
                        setPickedLead(null)
                        if (outlineOpen) {
                            setOutlineOpen(false)
                            eatNextClick.current = true
                        }
                    }}
                    onClickCapture={(event) => {
                        if (!eatNextClick.current) return
                        eatNextClick.current = false
                        event.preventDefault()
                        event.stopPropagation()
                    }}
                    onTouchStart={(event) => {
                        if (mode === 'all' && event.touches.length === 2) pinch.current = { distance: spread(event.touches), zoom: shownZoom }
                    }}
                    onTouchMove={(event) => {
                        if (!pinch.current || event.touches.length !== 2) return
                        const next = pinch.current.zoom * (spread(event.touches) / pinch.current.distance)
                        setZoom(Math.min(MAP_ZOOM_STEPS[MAP_ZOOM_STEPS.length - 1], Math.max(MAP_ZOOM_STEPS[0], Math.round(next * 100) / 100)))
                    }}
                    onTouchEnd={(event) => {
                        if (event.touches.length < 2) pinch.current = null
                    }}
                >
                    {mode === 'all' && data && !forest && <p className="phone-empty">The Mac's «Show Session Tree» is off — turn it on to see every session here.</p>}
                    {mode === 'around' && failed && <p className="phone-empty">Could not read the sessions around this one.</p>}
                    {mode === 'around' && !centreId && <p className="phone-empty">Open a session, then its map shows what is around it.</p>}
                    {drawn && (
                        <div className="phone-map-content" style={{ width: Math.max(width, drawn.width * shownZoom + railSpace), minHeight: '100%' }}>
                            {leads.length > 0 && (
                                <PhoneMapOutline
                                    groups={leads}
                                    sessions={byId}
                                    current={leads.some(({ id }) => id === pickedLead) ? pickedLead : seenLead}
                                    open={outlineOpen}
                                    width={width}
                                    height={height}
                                    onOpen={() => setOutlineOpen(true)}
                                    onClose={() => setOutlineOpen(false)}
                                    onPick={(id) => {
                                        setOutlineOpen(false)
                                        setFoundId(null)
                                        setPickedLead(id)
                                        jumpTo(id, 'start')
                                    }}
                                />
                            )}
                            <div
                                className="phone-map-scale"
                                style={{ width: drawn.width * shownZoom, height: drawn.height * shownZoom, marginLeft: Math.max(0, (width - railSpace - drawn.width * shownZoom) / 2) }}
                            >
                                <div className="phone-map-world" data-flow={drawn.flow} style={{ width: drawn.width, height: drawn.height, transform: `scale(${shownZoom})` }} data-zoom={shownZoom}>
                                    <svg className="phone-map-edges" width={drawn.width} height={drawn.height} aria-hidden="true">
                                        <path d={edgePath(drawn)} />
                                    </svg>
                                    {drawn.labels.map((label) => (
                                        <span key={label.key} className="phone-map-label" data-testid="phone-map-label" style={{ top: label.y }}>
                                            {label.text}
                                        </span>
                                    ))}
                                    {drawn.nodes.map((node) => {
                                        const session = byId.get(node.id)
                                        if (!session) return null
                                        return (
                                            <PhoneMapPill
                                                key={node.id}
                                                node={node}
                                                width={node.width ?? drawn.pillWidth}
                                                height={drawn.pillHeight}
                                                session={session}
                                                found={node.id === foundId}
                                                onOpen={() => onOpen(session)}
                                                onCentre={
                                                    node.role === 'center'
                                                        ? null
                                                        : () => {
                                                              eatNextClick.current = true
                                                              putInMiddle(node.id)
                                                          }
                                                }
                                            />
                                        )
                                    })}
                                    {drawn.toggles.map(({ part, hidden, y }) => (
                                        <button key={part} type="button" className="phone-map-more" data-testid="phone-map-more" data-part={part} style={{ top: y }} onClick={() => togglePart(part)}>
                                            {hidden > 0 ? `Show ${hidden} more ${part}` : `Show fewer ${part}`}
                                        </button>
                                    ))}
                                </div>
                            </div>
                        </div>
                    )}
                </div>
                {found && <PhoneMapSearchResults query={query} found={found} onPick={pickFound} />}
            </div>
            {mode === 'around' && layout && !searching && <p className="phone-map-hint">Tap to open · hold to put it in the middle</p>}
            {mode === 'all' && layout && !searching && (
                <div className="phone-map-zoom" role="group" aria-label="Zoom">
                    <button type="button" className="phone-map-zoom-button" aria-label="Zoom out" data-testid="phone-map-zoom-out" onClick={() => setZoom(nextMapZoom(shownZoom, -1))}>
                        <Minus size={18} />
                    </button>
                    <span className="phone-map-zoom-level" data-testid="phone-map-zoom-level">
                        {Math.round(shownZoom * 100)}%
                    </span>
                    <button type="button" className="phone-map-zoom-button" aria-label="Zoom in" data-testid="phone-map-zoom-in" onClick={() => setZoom(nextMapZoom(shownZoom, 1))}>
                        <Plus size={18} />
                    </button>
                </div>
            )}
        </section>
    )
}
