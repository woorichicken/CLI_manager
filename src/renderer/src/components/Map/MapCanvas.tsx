import React, { memo, useCallback, useEffect, useRef, useSyncExternalStore } from 'react'
import type { SessionScreenState } from '../../../../shared/types'
import { MAP_CLICK_DELAY_MS, MAP_PADDING, type BotGround, type MapEdge, type MapEdgeKind, type MapLayout, type MapNode } from '../../utils/sessionMap'
import { BOARD_STATE_COLOURS, BOARD_STATE_LABELS } from '../Board/BoardCard'
import { hasPrimaryModifier } from '../../utils/platform'
import { pressAction } from '../../utils/sessionPeek'
import type { BotFaceInfo } from '../../hooks/useBotFaces'
import { BotFace, botFaceTitle } from '../BotFace'
import { RemoteHostMark } from '../RemoteHostMark'
import { onRemoteHostNames, remoteHostLabel, remoteHostNamesRead, type RemoteTarget } from '../../../../shared/remoteSession'

/** Lines by kind — the legend's: opened solid · added by hand violet dashes · a sibling dotted · set aside grey dashes. */
export const EDGE_STYLE: Record<MapEdgeKind, { stroke: string; dash?: string; opacity?: number }> = {
    opened: { stroke: '#3a3a46' },
    hand: { stroke: '#a78bfa', dash: '4 4', opacity: 0.85 },
    beside: { stroke: '#34343e', dash: '3 4' },
    aside: { stroke: '#5a5a66', dash: '2 4' }
}
const HOT_EDGE = '#93c5fd'
/** The ground under a bot and what it opened: a grey, since every hue on the map already says something. */
const BOT_GROUND = 'rgba(255, 255, 255, 0.065)'
/** How far that ground reaches past the pills on both sides. */
const BOT_GROUND_REACH = 10
/** How far a curve leans out of a pill before it bends. */
const BEND = 44
/** A line drawn across the layers (a pair set aside) bulges out to the right of both pills. */
const BULGE = 110
/**
 * Room the hover card takes below its pill (the card measures 187 since #262 gave it a fourth hint row; it was 168 at 170). A card that would reach past the canvas's bottom opens upward instead:
 * spilling over it grew the scroll area, the scroll bar took width and Around laid itself out again (④).
 */
const CARD_HEIGHT = 192
/**
 * The canvas is never shorter than a card plus a little: a session alone (Around with no relations) lays out 66px
 * tall, and a card opening upward from there went past the canvas's top and was cut off (#249 review).
 */
const MIN_CANVAS_HEIGHT = CARD_HEIGHT + 8
/** The card's width (MapNodeCard `w-[264px]`): the canvas is never narrower, so a card always fits inside it. */
const CARD_WIDTH = 264
const CARD_GAP = 10

export interface MapCanvasNotes {
    /** «+N below» under a lower node (Around). */
    below?: Array<{ id: string; count: number; x: number; y: number }>
    /** «+N above» over the upper row (Around). */
    above?: { count: number; x: number; y: number } | null
    /** Top of the «Not in a tree» group (whole forest). */
    looseTop?: number | null
    /** Top of the «Bots» band (whole forest). */
    botsTop?: number | null
    /** The ground under each bot of that band. */
    botGrounds?: readonly BotGround[]
}

interface MapCanvasProps {
    /** The tab is in front. A click still waiting for its second half is dropped when the tab goes behind. */
    active: boolean
    layout: MapLayout
    nodeHeight: number
    /** The session in the middle (Around): drawn bold. */
    centerId?: string
    names: ReadonlyMap<string, string>
    /** Where a remote session runs: its pill carries the sidebar's host mark (fb-1205 2081d033). */
    remotes?: ReadonlyMap<string, Pick<RemoteTarget, 'host' | 'cwd'>>
    /** Another Mac's sessions this Mac cannot open (decision 0030), with that Mac's name: dimmed, and a press only shows the card. */
    others?: ReadonlyMap<string, string>
    /** Bots with a picture: it stands before the pill's name. */
    bots?: ReadonlyMap<string, BotFaceInfo>
    stateOf: (id: string) => SessionScreenState
    notes?: MapCanvasNotes
    hoverId: string | null
    onHover: (id: string | null) => void
    /** Enter (a keyboard press): go to the session (the tab goes to the back). */
    onGo: (id: string) => void
    /** Click: the session in a panel beside the map (fb-1203 b943c54c) — after the double-click wait, as before. */
    onPeek: (id: string) => void
    /** ⌥ Click: beside the one on screen. */
    onBeside: (id: string) => void
    /** Double-click: the map around this session. */
    onCenter: (id: string) => void
    /** The hovered node's card, placed by the canvas. */
    card?: React.ReactNode
    /**
     * Drawn this much larger or smaller (fb-1203 942dddd9). The layout stays the same — the drawing is scaled and the
     * box it takes in the scroll area grows with it, so the page scrolls over a zoomed map.
     */
    zoom?: number
    /**
     * Find in the Map (report cc5b1e47): the pills that match, outlined, and the current one, outlined more strongly.
     * While a query has matches the others are dimmed. Undefined = no query.
     */
    found?: ReadonlySet<string>
    currentFound?: string | null
}

function edgePath(a: MapNode, b: MapNode, nodeHeight: number, centerId?: string): string {
    // Around: a pill left or right of the middle is joined straight across
    if (centerId) {
        const center = a.id === centerId ? a : b.id === centerId ? b : null
        const other = center === a ? b : a
        if (center && (other.x + other.width < center.x || other.x > center.x + center.width)) {
            const fromLeft = other.x < center.x
            const ox = fromLeft ? other.x + other.width : other.x
            const cx = fromLeft ? center.x : center.x + center.width
            return `M${ox},${other.y} L${cx},${center.y}`
        }
        const [upper, lower] = a.y <= b.y ? [a, b] : [b, a]
        const ux = upper.x + upper.width / 2
        const lx = lower.x + lower.width / 2
        const uy = upper.y + nodeHeight / 2
        const ly = lower.y - nodeHeight / 2
        const mid = (uy + ly) / 2
        return `M${ux},${uy} C${ux},${mid} ${lx},${mid} ${lx},${ly}`
    }
    // Whole forest: parent's right edge to child's left edge; anything else bulges out to the right
    if (b.x > a.x + a.width) {
        return `M${a.x + a.width},${a.y} C${a.x + a.width + BEND},${a.y} ${b.x - BEND},${b.y} ${b.x},${b.y}`
    }
    if (a.x > b.x + b.width) return edgePath(b, a, nodeHeight)
    return `M${a.x + a.width},${a.y} C${a.x + a.width + BULGE},${a.y} ${b.x + b.width + BULGE},${b.y} ${b.x + b.width},${b.y}`
}

/**
 * The Map's drawing: lines in one SVG under the pills, pills as buttons (so a long name truncates in CSS and the
 * keyboard reaches them). A pill's border and dot are the session's state colour — the status poller's, never a peek.
 *
 * Click and double-click share the pill: a click waits MAP_CLICK_DELAY_MS to see whether a second press follows, so the
 * first half of a double-click does not open the session's panel. ⌥ Click and Enter act at once. A waiting click is
 * dropped when the tab goes behind (Esc right after a click) or its session leaves the map.
 */
export function MapCanvas({ active, layout, nodeHeight, centerId, names, remotes, others, bots, stateOf, notes, hoverId, onHover, onGo, onPeek, onBeside, onCenter, card, zoom = 1, found, currentFound = null }: MapCanvasProps): React.ReactElement {
    const finding = Boolean(found && found.size > 0)
    const byId = new Map(layout.nodes.map(node => [node.id, node]))
    const pendingClick = useRef<{ timer: number; id: string } | null>(null)
    const cancelPending = (): void => {
        if (pendingClick.current !== null) window.clearTimeout(pendingClick.current.timer)
        pendingClick.current = null
    }
    useEffect(() => cancelPending, [])
    useEffect(() => {
        if (!active) cancelPending()
    }, [active])
    useEffect(() => {
        if (pendingClick.current && !byId.has(pendingClick.current.id)) cancelPending()
    })

    // The pills are memoised: their handlers stay the same functions and read the latest callbacks from here.
    const latest = useRef({ onGo, onPeek, onBeside, onCenter, onHover, others })
    latest.current = { onGo, onPeek, onBeside, onCenter, onHover, others }
    const press = useCallback((event: React.MouseEvent, id: string): void => {
        if (latest.current.others?.has(id)) return latest.current.onHover(id)
        if (event.altKey) {
            cancelPending()
            // the second press of a quick ⌥ double-click: the first already opened it beside (④)
            if (event.detail < 2) latest.current.onBeside(id)
            return
        }
        // a keyboard press (detail 0) or ⌘-click (fb-1205b 6df972f9) has no second half to wait for, and goes straight to the session
        if (pressAction(event.detail, hasPrimaryModifier(event)) === 'go') {
            cancelPending()
            if (event.detail < 2) latest.current.onGo(id)
            return
        }
        cancelPending()
        if (event.detail >= 2) return
        const timer = window.setTimeout(() => {
            pendingClick.current = null
            latest.current.onPeek(id)
        }, MAP_CLICK_DELAY_MS)
        pendingClick.current = { timer, id }
    }, [])
    const doublePress = useCallback((event: React.MouseEvent, id: string): void => {
        cancelPending()
        if (latest.current.others?.has(id)) return
        // ⌥ or ⌘ held: a quick modified click twice, not a request to re-centre
        if (event.altKey || hasPrimaryModifier(event)) return
        latest.current.onCenter(id)
    }, [])
    const hover = useCallback((id: string | null): void => latest.current.onHover(id), [])

    const hovered = hoverId ? byId.get(hoverId) : undefined
    const height = Math.max(layout.height, MIN_CANVAS_HEIGHT)
    // The box the map takes on screen. A zoomed-out map is still as tall as a card, which is drawn at its own size.
    const boxWidth = Math.max(layout.width * zoom, CARD_WIDTH)
    const boxHeight = Math.max(height * zoom, MIN_CANVAS_HEIGHT)
    // The hovered pill in screen pixels (the layout is in unzoomed ones).
    const nodeLeft = hovered ? hovered.x * zoom : 0
    const nodeRight = hovered ? (hovered.x + hovered.width) * zoom : 0
    const nodeTop = hovered ? hovered.y * zoom : 0
    const drawEdge = (edge: MapEdge, index: number): React.ReactNode => {
        const a = byId.get(edge.from)
        const b = byId.get(edge.to)
        if (!a || !b) return null
        const style = EDGE_STYLE[edge.kind]
        const hot = hoverId !== null && (edge.from === hoverId || edge.to === hoverId)
        return (
            <path
                key={`${edge.from}>${edge.to}:${index}`}
                d={edgePath(a, b, nodeHeight, centerId)}
                fill="none"
                stroke={hot && edge.kind === 'opened' ? HOT_EDGE : style.stroke}
                strokeWidth={hot ? 2 : 1.2}
                strokeDasharray={style.dash}
                opacity={style.opacity}
                data-map-edge={`${edge.from}>${edge.to}`}
                data-map-edge-kind={edge.kind}
            />
        )
    }

    return (
        // a right-click drops a click still waiting for its second half: the menu would open, then the wait end and
        // leave for the session under it (#260 review 4)
        <div className="relative shrink-0" style={{ width: boxWidth, height: boxHeight }} data-map-canvas data-map-zoom={zoom} onContextMenuCapture={cancelPending}>
        <div
            className="absolute left-0 top-0"
            style={{ width: layout.width, height, transform: zoom === 1 ? undefined : `scale(${zoom})`, transformOrigin: '0 0' }}
        >
            <svg className="absolute inset-0 pointer-events-none" width={layout.width} height={height} aria-hidden>
                {notes?.botGrounds?.map(({ id, top, bottom }) => (
                    <rect
                        key={id}
                        x={MAP_PADDING - BOT_GROUND_REACH}
                        width={layout.width - (MAP_PADDING - BOT_GROUND_REACH) * 2}
                        y={top}
                        height={bottom - top}
                        rx={12}
                        fill={BOT_GROUND}
                        data-map-bot-ground={id}
                    />
                ))}
                {layout.edges.map(drawEdge)}
            </svg>
            {notes?.looseTop != null && (
                <div className="absolute text-[10px] uppercase tracking-wider text-gray-500" style={{ left: layout.nodes[0] ? 20 : 0, top: notes.looseTop - 18 }} data-map-loose-label>
                    Not in a tree
                </div>
            )}
            {notes?.botsTop != null && (
                <div className="absolute text-[10px] uppercase tracking-wider text-gray-500" style={{ left: 20, top: notes.botsTop - 18 }} data-map-bots-label>
                    Bots
                </div>
            )}
            {notes?.above && (
                <div className="absolute -translate-x-1/2 text-[11px] text-gray-500" style={{ left: notes.above.x, top: notes.above.y - 8 }} data-map-above-more>
                    +{notes.above.count} above
                </div>
            )}
            {notes?.below?.map(note => (
                <div key={note.id} className="absolute text-[11px] text-gray-500" style={{ left: note.x, top: note.y - 7 }} data-map-below-more={note.id}>
                    +{note.count} below
                </div>
            ))}
            {layout.nodes.map(node => (
                <MapPill
                    key={node.id}
                    node={node}
                    nodeHeight={nodeHeight}
                    state={stateOf(node.id)}
                    name={names.get(node.id) ?? node.id}
                    bot={bots?.get(node.id)}
                    remoteHost={remotes?.get(node.id)?.host}
                    remoteCwd={remotes?.get(node.id)?.cwd}
                    otherMac={others?.get(node.id)}
                    center={node.id === centerId}
                    hovered={node.id === hoverId}
                    match={!finding ? 'none' : node.id === currentFound ? 'current' : found!.has(node.id) ? 'match' : 'other'}
                    onPress={press}
                    onDoublePress={doublePress}
                    onHover={hover}
                />
            ))}
        </div>
        {/* The card stays outside the scaled layer: it is placed by the zoomed pill but is drawn at its own size, so a
            zoom changes where it opens, not how large its words are (QA 12-03 893820ca: 528px at 200%, cut off at 300%). */}
        {hovered && card && (
            <div
                className="absolute z-10 pointer-events-none"
                data-map-card-place={nodeTop + 4 + CARD_HEIGHT > boxHeight ? 'up' : 'down'}
                style={{
                    // to the pill's right; its left when the right is short; clamped into the canvas when neither has room
                    ...(nodeRight + CARD_GAP + CARD_WIDTH <= boxWidth
                        ? { left: nodeRight + CARD_GAP }
                        : nodeLeft - CARD_GAP - CARD_WIDTH >= 0
                            ? { left: nodeLeft - CARD_GAP - CARD_WIDTH }
                            : { left: Math.max(0, Math.min(nodeRight + CARD_GAP, boxWidth - CARD_WIDTH)) }),
                    // near the bottom it opens upward, never past the top
                    ...(nodeTop + 4 + CARD_HEIGHT > boxHeight
                        ? { bottom: Math.max(0, Math.min(boxHeight - nodeTop - 4, boxHeight - CARD_HEIGHT)) }
                        : { top: nodeTop + 4 })
                }}
            >
                {card}
            </div>
        )}
        </div>
    )
}

interface MapPillProps {
    node: MapNode
    nodeHeight: number
    state: SessionScreenState
    name: string
    bot?: BotFaceInfo
    /** a remote session's host and folder there: plain values, so the memo still holds */
    remoteHost?: string
    remoteCwd?: string
    otherMac?: string
    center: boolean
    hovered: boolean
    /** Find in the Map: no query (none), a match, the current match, or a pill the query passed over (other, dimmed) */
    match: 'none' | 'match' | 'current' | 'other'
    onPress: (event: React.MouseEvent, id: string) => void
    onDoublePress: (event: React.MouseEvent, id: string) => void
    onHover: (id: string | null) => void
}

/** Find in the Map (cc5b1e47): a match outlined, the current one more strongly. */
const FOUND_RING: Record<MapPillProps['match'], string | undefined> = {
    none: undefined,
    other: undefined,
    match: '0 0 0 2px rgba(250, 204, 21, 0.55)',
    current: '0 0 0 3px rgba(250, 204, 21, 0.95), 0 0 14px 2px rgba(250, 204, 21, 0.35)'
}

/** One session's pill. Memoised: a hover or one session's state re-renders that pill, not all eighty (④). */
const MapPill = memo(function MapPill({ node, nodeHeight, state, name, bot, remoteHost, remoteCwd, otherMac, center, hovered, match, onPress, onDoublePress, onHover }: MapPillProps): React.ReactElement {
    useSyncExternalStore(onRemoteHostNames, remoteHostNamesRead)
    const colour = BOARD_STATE_COLOURS[state]
    return (
        <button
            type="button"
            data-map-node={node.id}
            title={bot && botFaceTitle(bot)}
            data-map-state={state}
            data-map-other-mac={otherMac}
            data-map-center={center ? 'true' : undefined}
            data-map-found={match === 'none' ? undefined : match}
            aria-label={`${name}${remoteHost ? ` (on ${remoteHostLabel(remoteHost)})` : otherMac ? ` (on ${otherMac}, read only here)` : ''} — ${BOARD_STATE_LABELS[state]}`}
            onClick={event => onPress(event, node.id)}
            onDoubleClick={event => onDoublePress(event, node.id)}
            onMouseEnter={() => onHover(node.id)}
            onMouseLeave={() => onHover(null)}
            onFocus={() => onHover(node.id)}
            onBlur={() => onHover(null)}
            className={`absolute flex items-center gap-1.5 rounded-full px-2.5 text-left cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-blue-400/70 ${
                center ? 'bg-[#1d2433] font-semibold text-[12.5px]' : 'bg-[#17171d] hover:bg-[#1f1f27] text-[12px]'
            } text-gray-200`}
            style={{
                left: node.x,
                top: node.y - nodeHeight / 2,
                width: node.width,
                height: nodeHeight,
                border: `${center ? 2 : state === 'waiting' || state === 'error' || hovered ? 1.6 : 1}px ${otherMac ? 'dashed' : 'solid'} ${state === 'idle' ? (otherMac ? '#5a5a66' : '#2e2e36') : colour}`,
                boxShadow: FOUND_RING[match],
                opacity: match === 'other' ? 0.35 : otherMac ? 0.65 : undefined,
                zIndex: match === 'current' ? 1 : undefined
            }}
        >
            <span className="shrink-0 rounded-full" style={{ width: 7, height: 7, background: colour }} aria-hidden />
            {bot && <BotFace bot={bot} size={16} fallback={null} />}
            <span className="truncate min-w-0 flex-1" data-map-node-name>{name}</span>
            {/* icon-only as on session tabs (fb-1206 01accd6f): keeps the pill's width for the session name */}
            {remoteHost && <RemoteHostMark host={remoteHost} sessionId={node.id} cwd={remoteCwd} iconOnly />}
        </button>
    )
})
