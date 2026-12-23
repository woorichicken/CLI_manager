import { useEffect, useLayoutEffect, useMemo, useRef, useState, type TouchList } from 'react'
import { Minus, Plus, Share2, X } from 'lucide-react'
import type { PhoneRelatedResponse, PhoneSession, PhoneSessionsResponse } from '../../../shared/phone'
import { PHONE_API } from '../../../shared/phone'
import { getJson } from './api'
import { createLongPress } from './longPress'
import { aroundLayout, fitMapZoom, forestLayout, MAP_ZOOM_STEPS, nextMapZoom, type MapLayout, type MapNode } from './phoneMap'
import { listedSessions } from './sessionListLines'
import './phone-dock.css'
import './phone-map.css'
import { ownTree } from './sessionListLines'
import { PhoneBotFace } from './PhoneBotFace'

export type MapMode = 'around' | 'all'

const STATE_WORDS: Partial<Record<PhoneSession['state'], string>> = {
    waiting: 'Needs you',
    working: 'Working',
    done: 'Finished',
    error: 'Turn failed'
}

function Pill({ node, width, session, onOpen, onCentre }: { node: MapNode; width: number; session: PhoneSession; onOpen: () => void; onCentre: (() => void) | null }) {
    const centre = useRef(onCentre)
    centre.current = onCentre
    const eatClick = useRef(false)
    const press = useMemo(
        () =>
            createLongPress(() => {
                eatClick.current = true
                centre.current?.()
            }),
        []
    )
    useEffect(() => () => press.cancel(), [press])
    const words = STATE_WORDS[session.state]
    return (
        <button
            type="button"
            className="phone-map-pill"
            data-testid="phone-map-node"
            data-session-id={session.id}
            data-role={node.role}
            data-state={session.state}
            style={{ left: node.x, top: node.y, width }}
            title={onCentre ? `${session.name} — tap to open, hold to put it in the middle` : session.name}
            onPointerDown={(event) => press.down(event.clientX, event.clientY)}
            onPointerMove={(event) => press.move(event.clientX, event.clientY)}
            onPointerUp={() => press.up()}
            onPointerCancel={() => press.cancel()}
            onContextMenu={(event) => {
                // Android raises contextmenu for a held finger and cancels the pointer: that is the hold
                event.preventDefault()
                press.cancel()
                eatClick.current = true
                centre.current?.()
            }}
            onClick={() => {
                const eaten = eatClick.current || !press.takeClick()
                eatClick.current = false
                if (eaten) return
                onOpen()
            }}
        >
            <span className={`phone-dot phone-dot-${session.state}`} aria-hidden="true" />
            <PhoneBotFace bot={session.bot} />
            <span className="phone-map-pill-text">
                <span className="phone-map-pill-name">{session.name}</span>
                {session.state === 'waiting' && session.question ? (
                    <span className="phone-map-pill-question">{session.question}</span>
                ) : (
                    words && <span className="phone-map-pill-state">{words}</span>
                )}
            </span>
        </button>
    )
}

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
    const [failed, setFailed] = useState(false)
    const canvas = useRef<HTMLDivElement>(null)
    const [width, setWidth] = useState(390)
    const [zoom, setZoom] = useState<number | null>(null)

    useLayoutEffect(() => {
        const element = canvas.current
        if (!element) return
        const measure = (): void => setWidth(element.clientWidth)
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

    const tree = useMemo(() => (data ? ownTree(data) : null), [data])
    const layout: MapLayout | null = useMemo(() => {
        if (mode === 'around') return centreId && related?.id === centreId ? aroundLayout(centreId, related.body, width) : null
        if (!tree) return null
        return forestLayout(
            tree.rows.filter((row) => byId.has(row.id)),
            tree.unlinked.filter((id) => byId.has(id)),
            width
        )
    }, [mode, centreId, related, tree, width, byId])

    const lastLayout = useRef<MapLayout | null>(null)
    if (layout) lastLayout.current = layout
    const drawn = layout ?? (mode === 'around' && !failed ? lastLayout.current : null)
    const shownZoom = mode === 'all' && layout ? (zoom ?? fitMapZoom(layout.width, width)) : 1
    const pinch = useRef<{ distance: number; zoom: number } | null>(null)
    const eatNextClick = useRef(false)
    const spread = (touches: TouchList): number => Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY)
    const centre = centreId ? byId.get(centreId) : undefined

    return (
        <section className="phone-dock-panel phone-map-panel" data-testid="phone-map-panel" aria-label="Map">
            <header className="phone-dock-head">
                <Share2 size={16} aria-hidden="true" />
                <span className="phone-dock-title">Map</span>
                <span className="phone-dock-order">{sessions.length} sessions</span>
                <button type="button" className="phone-icon-button" aria-label="Close map" data-testid="phone-map-close" onClick={onClose}>
                    <X size={18} />
                </button>
            </header>
            <div className="phone-map-modes" role="tablist" aria-label="Map view">
                <button
                    type="button"
                    role="tab"
                    aria-selected={mode === 'around'}
                    data-testid="phone-map-mode-around"
                    disabled={!centreId}
                    onClick={() => setMode('around')}
                >
                    {centre ? `Around ${centre.name}` : 'Around a session'}
                </button>
                <button type="button" role="tab" aria-selected={mode === 'all'} data-testid="phone-map-mode-all" onClick={() => setMode('all')}>
                    All
                </button>
            </div>
            <div
                className="phone-map-canvas"
                ref={canvas}
                data-testid="phone-map-canvas"
                data-mode={mode}
                onPointerDownCapture={() => {
                    eatNextClick.current = false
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
                {mode === 'all' && !tree && <p className="phone-dock-empty">The Mac's «Show Session Tree» is off — turn it on to see every session here.</p>}
                {mode === 'around' && failed && <p className="phone-dock-empty">Could not read the sessions around this one.</p>}
                {mode === 'around' && !centreId && <p className="phone-dock-empty">Open a session, then its map shows what is around it.</p>}
                {drawn && (
                    <div className="phone-map-scale" style={{ width: drawn.width * shownZoom, height: drawn.height * shownZoom }}>
                        <div className="phone-map-world" data-flow={drawn.flow} style={{ width: drawn.width, height: drawn.height, transform: `scale(${shownZoom})` }} data-zoom={shownZoom}>
                            <svg className="phone-map-edges" width={drawn.width} height={drawn.height} aria-hidden="true">
                                {drawn.edges.map((edge) => {
                                    const from = drawn.nodes.find((node) => node.id === edge.from)
                                    const to = drawn.nodes.find((node) => node.id === edge.to)
                                    if (!from || !to) return null
                                    if (drawn.flow === 'right') {
                                        const x1 = from.x + drawn.pillWidth / 2
                                        const x2 = to.x - drawn.pillWidth / 2
                                        const midX = (x1 + x2) / 2
                                        return <path key={`${edge.from}>${edge.to}`} d={`M${x1} ${from.y} C${midX} ${from.y} ${midX} ${to.y} ${x2} ${to.y}`} />
                                    }
                                    const mid = (from.y + to.y) / 2
                                    return <path key={`${edge.from}>${edge.to}`} d={`M${from.x} ${from.y} C${from.x} ${mid} ${to.x} ${mid} ${to.x} ${to.y}`} />
                                })}
                            </svg>
                            {drawn.nodes.map((node) => {
                                const session = byId.get(node.id)
                                if (!session) return null
                                return (
                                    <Pill
                                        key={node.id}
                                        node={node}
                                        width={drawn.pillWidth}
                                        session={session}
                                        onOpen={() => onOpen(session)}
                                        onCentre={
                                            node.role === 'center'
                                                ? null
                                                : () => {
                                                      eatNextClick.current = true
                                                      setCentreId(node.id)
                                                      setMode('around')
                                                  }
                                        }
                                    />
                                )
                            })}
                        </div>
                    </div>
                )}
                {mode === 'around' && layout && (layout.more.above > 0 || layout.more.below > 0 || layout.more.beside > 0) && (
                    <p className="phone-map-more" data-testid="phone-map-more">
                        {[
                            layout.more.above > 0 ? `+${layout.more.above} above` : '',
                            layout.more.beside > 0 ? `+${layout.more.beside} beside` : '',
                            layout.more.below > 0 ? `+${layout.more.below} below` : ''
                        ]
                            .filter(Boolean)
                            .join(' · ')}{' '}
                        — All shows them.
                    </p>
                )}
            </div>
            {mode === 'around' && layout && <p className="phone-map-hint">Tap to open · hold to put it in the middle</p>}
            {mode === 'all' && layout && (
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
