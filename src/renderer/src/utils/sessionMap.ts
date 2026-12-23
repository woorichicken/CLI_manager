import type { SessionRelation, SessionRelationKind } from '../../../shared/types'
import type { SessionTree } from './relatedSessions'
import { splitTreeRelations } from './relatedSessions'

/**
 * Where the Map tab draws each session (agent visualisation ④, mock B / B'). Pure: the layout is tested without a
 * window (T233). No graph library — the trees are the sidebar's (`sessionForestFor`), so a layered layout is a walk.
 *
 * Nodes are pills of a fixed size; x is the pill's left edge and y its middle.
 */

/** A node pill of the whole forest (mock graphAll: 150 × 18, columns 235 apart). */
export const FOREST_NODE_WIDTH = 160
export const FOREST_NODE_HEIGHT = 20
/** From one column's left edge to the next: the pill and room for the curve between them. */
export const FOREST_COLUMN_STEP = 236
/** From one leaf to the next — more than the pill, so two rows never touch. */
export const FOREST_ROW_STEP = 25
/** Extra room under each family, so trees read apart. */
export const FOREST_FAMILY_GAP = 6
/** Extra room above the sessions in no tree. */
export const FOREST_LOOSE_GAP = 30
/** Room above and below the pills on a bot's ground. */
export const FOREST_BOT_PAD = 8
/** Between one bot's ground and the next. */
export const FOREST_BOT_GAP = 6
export const MAP_PADDING = 20

/** Around one session (mock graphFocus): bigger pills, the session in the middle. */
export const AROUND_NODE_WIDTH = 160
export const AROUND_CENTER_WIDTH = 190
export const AROUND_NODE_HEIGHT = 26
const AROUND_GAP_X = 14
const AROUND_ROW_STEP = 44
const AROUND_LEVEL_GAP = 110
/** Under a node of the lower row: «+N below». */
const AROUND_BELOW_NOTE = 22
/** Above the upper row: «+N above», with room so it does not sit on the pills' edge (it was 9px from them, ④). */
const AROUND_ABOVE_NOTE = 34

export interface MapNode {
    id: string
    /** Left edge of the pill. */
    x: number
    /** Middle of the pill. */
    y: number
    width: number
}

/**
 * `opened` — the tree's line (who opened whom, or worked in it first). `hand` — a pair added by hand (dragged in the
 * sidebar, Add in the list): dashed violet. `beside` — a sibling of the session in the middle (Around only), dotted.
 * A pair that lost its place in the tree to a hand-added parent is drawn across, as `hand` when it was hand-added and
 * as `aside` (dashed grey) when it was an opener.
 */
export type MapEdgeKind = 'opened' | 'hand' | 'beside' | 'aside'

export interface MapEdge {
    from: string
    to: string
    kind: MapEdgeKind
}

export interface MapLayout {
    nodes: MapNode[]
    edges: MapEdge[]
    width: number
    height: number
}

export interface ForestMapLayout extends MapLayout {
    /** Top of the sessions in no tree (for their label), or null when there are none. */
    looseTop: number | null
    /** Top of the bots' band (for its label), or null when no bot session is drawn. */
    botsTop: number | null
    /** The ground under each bot and all it opened, in the band's order. */
    botGrounds: BotGround[]
}

export interface BotGround {
    /** The bot's session. */
    id: string
    top: number
    bottom: number
}

/** The whole forest's pairs with nothing above a bot's session: it stands in the Bots band, what it opened follows it. */
export function withoutParentsOf(relations: SessionRelation[], bots: ReadonlySet<string>): SessionRelation[] {
    if (bots.size === 0) return relations
    const kept = relations.filter(relation => !bots.has(relation.to))
    return kept.length === relations.length ? relations : kept
}

function edgeKindOf(kind: SessionRelationKind | undefined): MapEdgeKind {
    return kind === 'manual' ? 'hand' : 'opened'
}

/**
 * Every session left to right in layers (lead → work → helper, mock B): a leaf takes the next row, a parent sits in the
 * middle of its children. Rows from `sessionForestFor` (root first, each session under its parent, depth 0 for a
 * root); `unlinked` go below in one column. Lines: each row to its parent, of the kind the tree's pair has; the pairs
 * the tree put aside cross the layers.
 */
export function forestMapLayout(
    rows: ReadonlyArray<{ id: string; depth: number }>,
    unlinked: readonly string[],
    relations: readonly SessionRelation[],
    /** Bot sessions in the band's order: those that are roots or in no tree go to the Bots band, after the trees. */
    bots: readonly string[] = []
): ForestMapLayout {
    const present = new Set<string>([...rows.map(row => row.id), ...unlinked])
    const split = splitTreeRelations([...relations], id => present.has(id))
    const treeKind = new Map(split.tree.map(relation => [`${relation.from}>${relation.to}`, relation.kind]))

    // parent of each row: the nearest row above at one level less
    const children = new Map<string, string[]>()
    const roots: string[] = []
    const parentOf = new Map<string, string>()
    const stack: string[] = []
    for (const row of rows) {
        stack.length = Math.min(stack.length, row.depth)
        const parent = row.depth > 0 ? stack[row.depth - 1] : undefined
        if (parent) {
            parentOf.set(row.id, parent)
            children.set(parent, [...(children.get(parent) ?? []), row.id])
        } else {
            roots.push(row.id)
        }
        stack[row.depth] = row.id
    }

    const nodes: MapNode[] = []
    const depthOf = new Map(rows.map(row => [row.id, row.depth]))
    let cursor = MAP_PADDING + FOREST_NODE_HEIGHT / 2
    const place = (id: string): number => {
        const x = MAP_PADDING + (depthOf.get(id) ?? 0) * FOREST_COLUMN_STEP
        const kids = children.get(id) ?? []
        if (kids.length === 0) {
            const y = cursor
            cursor += FOREST_ROW_STEP
            nodes.push({ id, x, y, width: FOREST_NODE_WIDTH })
            return y
        }
        const ys = kids.map(place)
        const y = (Math.min(...ys) + Math.max(...ys)) / 2
        cursor += FOREST_FAMILY_GAP
        nodes.push({ id, x, y, width: FOREST_NODE_WIDTH })
        return y
    }
    const rootSet = new Set(roots)
    const unlinkedSet = new Set(unlinked)
    const banded = new Set(bots.filter(id => rootSet.has(id) || unlinkedSet.has(id)))
    for (const root of roots) if (!banded.has(root)) place(root)

    let botsTop: number | null = null
    const botGrounds: BotGround[] = []
    if (banded.size > 0) {
        if (nodes.length > 0) cursor += FOREST_LOOSE_GAP
        botsTop = cursor - FOREST_NODE_HEIGHT / 2
        for (const id of banded) {
            const first = nodes.length
            const top = cursor - FOREST_NODE_HEIGHT / 2
            cursor += FOREST_BOT_PAD
            place(id)
            const lowest = Math.max(...nodes.slice(first).map(node => node.y))
            const bottom = lowest + FOREST_NODE_HEIGHT / 2 + FOREST_BOT_PAD
            botGrounds.push({ id, top, bottom })
            cursor = bottom + FOREST_BOT_GAP + FOREST_NODE_HEIGHT / 2
        }
        cursor = botGrounds[botGrounds.length - 1].bottom + FOREST_ROW_STEP - FOREST_NODE_HEIGHT / 2
    }

    const loose = unlinked.filter(id => !banded.has(id))
    let looseTop: number | null = null
    if (loose.length > 0) {
        if (nodes.length > 0) cursor += FOREST_LOOSE_GAP
        looseTop = cursor - FOREST_NODE_HEIGHT / 2
        for (const id of loose) {
            nodes.push({ id, x: MAP_PADDING, y: cursor, width: FOREST_NODE_WIDTH })
            cursor += FOREST_ROW_STEP
        }
    }

    const edges: MapEdge[] = []
    for (const [child, parent] of parentOf) edges.push({ from: parent, to: child, kind: edgeKindOf(treeKind.get(`${parent}>${child}`)) })
    // A session with two openers sits under one of them; the other pair is still a line of the tree, drawn across
    // (Around shows both parents, the whole map showed one — ④).
    const drawn = new Set(edges.map(edge => `${edge.from}>${edge.to}`))
    for (const relation of split.tree) {
        const key = `${relation.from}>${relation.to}`
        if (drawn.has(key) || drawn.has(`${relation.to}>${relation.from}`) || !depthOf.has(relation.from) || !depthOf.has(relation.to)) continue
        drawn.add(key)
        edges.push({ from: relation.from, to: relation.to, kind: edgeKindOf(relation.kind) })
    }
    for (const relation of split.aside) {
        edges.push({ from: relation.from, to: relation.to, kind: relation.kind === 'manual' ? 'hand' : 'aside' })
    }

    const maxDepth = rows.reduce((max, row) => Math.max(max, row.depth), 0)
    return {
        nodes,
        edges,
        width: MAP_PADDING * 2 + maxDepth * FOREST_COLUMN_STEP + FOREST_NODE_WIDTH,
        height: nodes.length === 0 ? 0 : cursor - FOREST_ROW_STEP + FOREST_NODE_HEIGHT / 2 + MAP_PADDING,
        looseTop,
        botsTop,
        botGrounds
    }
}

/** Which part of the tree around a session to show — the Related list's filter, shared by List and Map. */
export type AroundPart = 'all' | 'above' | 'beside' | 'below' | 'also'

export interface AroundMapLayout extends MapLayout {
    centerId: string
    /** «+N below» under a lower node: what hangs under it, not drawn. */
    belowNotes: Array<{ id: string; count: number; x: number; y: number }>
    /** «+N above» over the upper row: farther ancestors, not drawn. */
    aboveNote: { count: number; x: number; y: number } | null
}

/** Lay `count` pills of `width` side by side, centred on `centerX`, wrapping to fit `width`; returns their left edges and rows. */
function spread(count: number, width: number, centerX: number, available: number): Array<{ x: number; row: number }> {
    const perRow = Math.max(1, Math.floor((available + AROUND_GAP_X) / (width + AROUND_GAP_X)))
    const places: Array<{ x: number; row: number }> = []
    for (let i = 0; i < count; i++) {
        const row = Math.floor(i / perRow)
        const inRow = Math.min(perRow, count - row * perRow)
        const rowWidth = inRow * width + (inRow - 1) * AROUND_GAP_X
        const left = centerX - rowWidth / 2
        places.push({ x: left + (i % perRow) * (width + AROUND_GAP_X), row })
    }
    return places
}

/**
 * One session in the middle (mock graphFocus): who opened it above, its siblings left and right on dotted lines, what
 * it opened below. Only one level each way is drawn; deeper ones are counted («+N above», «+N below»). Sessions related
 * by hand but placed elsewhere in the tree ("Also related") stand beside it, on violet dashes. `part` hides the others,
 * as the list's filter does.
 */
export function aroundMapLayout(tree: SessionTree, centerId: string, part: AroundPart, viewWidth: number): AroundMapLayout {
    const width = Math.max(viewWidth, AROUND_CENTER_WIDTH + 2 * (AROUND_NODE_WIDTH + MAP_PADDING + AROUND_GAP_X))
    const centerX = width / 2
    const available = width - 2 * MAP_PADDING
    const show = (wanted: AroundPart): boolean => part === 'all' || part === wanted

    const parents = show('above') ? tree.ancestors.filter(entry => entry.depth === 1) : []
    const farther = show('above') ? tree.ancestors.filter(entry => entry.depth > 1).length : 0
    const children = show('below') ? tree.descendants.filter(entry => entry.depth === 1) : []
    const beside = show('beside') ? tree.siblings : []
    const others = show('also') ? tree.other : []

    const nodes: MapNode[] = []
    const edges: MapEdge[] = []
    let top = MAP_PADDING + AROUND_NODE_HEIGHT / 2

    let aboveNote: AroundMapLayout['aboveNote'] = null
    if (farther > 0) {
        aboveNote = { count: farther, x: centerX, y: top }
        top += AROUND_ABOVE_NOTE
    }
    const upper = spread(parents.length, AROUND_NODE_WIDTH, centerX, available)
    const upperRows = parents.length === 0 ? 0 : upper[upper.length - 1].row + 1
    parents.forEach((entry, i) => {
        nodes.push({ id: entry.session.id, x: upper[i].x, y: top + upper[i].row * AROUND_ROW_STEP, width: AROUND_NODE_WIDTH })
        edges.push({ from: entry.session.id, to: centerId, kind: edgeKindOf(entry.kind) })
    })

    // the session's own row: siblings (and Also related) in columns left and right of it
    const sideItems = [
        ...beside.map(entry => ({ id: entry.session.id, kind: 'beside' as MapEdgeKind })),
        ...others.map(entry => ({ id: entry.session.id, kind: 'hand' as MapEdgeKind }))
    ]
    const left = sideItems.filter((_, i) => i % 2 === 0)
    const right = sideItems.filter((_, i) => i % 2 === 1)
    const sideRows = Math.max(left.length, right.length, 1)
    const centerY = (upperRows > 0 ? top + (upperRows - 1) * AROUND_ROW_STEP + AROUND_LEVEL_GAP : top) + ((sideRows - 1) * AROUND_ROW_STEP) / 2
    nodes.push({ id: centerId, x: centerX - AROUND_CENTER_WIDTH / 2, y: centerY, width: AROUND_CENTER_WIDTH })
    const sideTop = centerY - ((sideRows - 1) * AROUND_ROW_STEP) / 2
    const leftX = MAP_PADDING
    const rightX = width - MAP_PADDING - AROUND_NODE_WIDTH
    left.forEach((item, i) => {
        nodes.push({ id: item.id, x: leftX, y: sideTop + i * AROUND_ROW_STEP, width: AROUND_NODE_WIDTH })
        edges.push({ from: centerId, to: item.id, kind: item.kind })
    })
    right.forEach((item, i) => {
        nodes.push({ id: item.id, x: rightX, y: sideTop + i * AROUND_ROW_STEP, width: AROUND_NODE_WIDTH })
        edges.push({ from: centerId, to: item.id, kind: item.kind })
    })

    // below: the children in rows, each with what hangs under it counted
    const lowerTop = sideTop + (sideRows - 1) * AROUND_ROW_STEP + AROUND_LEVEL_GAP
    const lower = spread(children.length, AROUND_NODE_WIDTH, centerX, available)
    const rowStep = AROUND_ROW_STEP + AROUND_BELOW_NOTE
    const belowNotes: AroundMapLayout['belowNotes'] = []
    const descendants = tree.descendants
    children.forEach((entry, i) => {
        const x = lower[i].x
        const y = lowerTop + lower[i].row * rowStep
        nodes.push({ id: entry.session.id, x, y, width: AROUND_NODE_WIDTH })
        edges.push({ from: centerId, to: entry.session.id, kind: edgeKindOf(entry.kind) })
        // descendants come child first, then its own until the next child: count those
        const start = descendants.indexOf(entry)
        let count = 0
        for (let j = start + 1; j < descendants.length && descendants[j].depth > 1; j++) count++
        if (count > 0) belowNotes.push({ id: entry.session.id, count, x: x + 6, y: y + AROUND_NODE_HEIGHT / 2 + 14 })
    })
    const lowerRows = children.length === 0 ? 0 : lower[lower.length - 1].row + 1
    const bottom = lowerRows > 0
        ? lowerTop + (lowerRows - 1) * rowStep + AROUND_NODE_HEIGHT / 2 + AROUND_BELOW_NOTE
        : sideTop + (sideRows - 1) * AROUND_ROW_STEP + AROUND_NODE_HEIGHT / 2
    return { nodes, edges, width, height: bottom + MAP_PADDING, centerId, belowNotes, aboveNote }
}

/** Two pills overlap — what T233 checks every layout for. */
export function pillsOverlap(a: MapNode, b: MapNode, height: number): boolean {
    return a.x < b.x + b.width && b.x < a.x + a.width && Math.abs(a.y - b.y) < height
}

/**
 * How long a press waits to see whether it is the first half of a double-click: a click goes to the session, a
 * double-click centres the map on it instead, and the first click must not have left already. The macOS default
 * double-click interval is about 500 ms; most people's second press comes well within 300.
 */
export const MAP_CLICK_DELAY_MS = 260
