import type { PhoneRelatedResponse } from '../../../shared/phone'

export type AroundPart = 'above' | 'beside' | 'below'

export interface MapNode {
    id: string
    x: number
    y: number
    role: 'center' | 'above' | 'beside' | 'below' | 'deeper' | 'tree'
    width?: number
}
export interface MapEdge {
    from: string
    to: string
}
export interface MapLayout {
    nodes: MapNode[]
    edges: MapEdge[]
    width: number
    height: number
    /** sessions around the middle one that are not drawn until their part is unfolded */
    more: Record<AroundPart, number>
    labels: Array<{ key: string; text: string; y: number }>
    toggles: Array<{ part: AroundPart; hidden: number; y: number }>
    pillWidth: number
    pillHeight: number
    flow: 'down' | 'right'
}

export const MAP_COLUMN_GAP = 12
export const AROUND_FIRST_SHOWN = 12
export const AROUND_MARGIN = 8
export const AROUND_GUTTER = 16
export const AROUND_PILL_MAX_WIDTH = 240
export const AROUND_CENTRE_MAX_WIDTH = 300
export const AROUND_PILL_HEIGHT = 58
export const AROUND_ROW_GAP = 8
export const AROUND_PART_GAP = 16
export const AROUND_LABEL_HEIGHT = 22
export const AROUND_TOGGLE_HEIGHT = 44
export const FOREST_PILL_WIDTH = 176
export const FOREST_PILL_HEIGHT = 44
export const FOREST_LEVEL_GAP = 24
export const FOREST_ROW_STEP = 60
export const FOREST_TREE_GAP = 20
export const FOREST_MARGIN = 12

export function aroundPillWidth(width: number): number {
    return Math.min(AROUND_PILL_MAX_WIDTH, Math.floor((width - AROUND_MARGIN * 2 - AROUND_GUTTER) / 2))
}

/**
 * One session and what is around it, top to bottom, two pills to a row with the lines in the gutter between them:
 * the sessions above it level by level, the ones beside it, itself, the ones it opened, then the ones those opened.
 * `related` has levels, not who opened whom in them: a line is drawn only where the levels leave no doubt.
 */
export function aroundLayout(centerId: string, related: PhoneRelatedResponse, width: number, unfolded: ReadonlySet<AroundPart> = new Set()): MapLayout {
    const middle = width / 2
    const pillWidth = aroundPillWidth(width)
    const column = (pillWidth + AROUND_GUTTER) / 2
    const nodes: MapNode[] = []
    const edges: MapEdge[] = []
    const labels: MapLayout['labels'] = []
    const toggles: MapLayout['toggles'] = []
    let top = AROUND_MARGIN

    const shown = <T>(part: AroundPart, rows: T[]): T[] => (unfolded.has(part) ? rows : rows.slice(0, AROUND_FIRST_SHOWN))
    const label = (key: string, text: string): void => {
        labels.push({ key, text, y: top + AROUND_LABEL_HEIGHT / 2 })
        top += AROUND_LABEL_HEIGHT
    }
    const rows = (ids: string[], role: MapNode['role'], loneInMiddle: boolean): void => {
        ids.forEach((id, i) => {
            const x = ids.length === 1 && loneInMiddle ? middle : i % 2 === 0 ? middle - column : middle + column
            nodes.push({ id, x, y: top + Math.floor(i / 2) * (AROUND_PILL_HEIGHT + AROUND_ROW_GAP) + AROUND_PILL_HEIGHT / 2, role })
        })
        top += Math.ceil(ids.length / 2) * (AROUND_PILL_HEIGHT + AROUND_ROW_GAP)
    }
    const toggle = (part: AroundPart, total: number, drawn: number): void => {
        if (total <= AROUND_FIRST_SHOWN) return
        toggles.push({ part, hidden: total - drawn, y: top + AROUND_TOGGLE_HEIGHT / 2 })
        top += AROUND_TOGGLE_HEIGHT + AROUND_ROW_GAP
    }

    const nearestFirst = [...related.above].sort((a, b) => b.indent - a.indent)
    const above = shown('above', nearestFirst)
    toggle('above', related.above.length, above.length)
    let parents: string[] = []
    for (const indent of [...new Set(above.map((row) => row.indent))].sort((a, b) => a - b)) {
        const level = above.filter((row) => row.indent === indent).map((row) => row.id)
        if (level.length === 1) for (const from of parents) edges.push({ from, to: level[0] })
        rows(level, 'above', true)
        top += AROUND_PART_GAP - AROUND_ROW_GAP
        parents = level
    }

    const beside = shown('beside', related.beside).map((row) => row.id)
    if (beside.length) {
        label('beside', `Beside · ${related.beside.length}`)
        rows(beside, 'beside', false)
        toggle('beside', related.beside.length, beside.length)
        top += AROUND_PART_GAP - AROUND_ROW_GAP
    }
    for (const from of parents) edges.push({ from, to: centerId })
    if (parents.length === 1) for (const to of beside) edges.push({ from: parents[0], to })

    nodes.push({ id: centerId, x: middle, y: top + AROUND_PILL_HEIGHT / 2, role: 'center', width: Math.min(AROUND_CENTRE_MAX_WIDTH, width - AROUND_MARGIN * 4) })
    top += AROUND_PILL_HEIGHT + AROUND_PART_GAP

    const direct = related.below.filter((row) => row.indent === 0)
    const deeper = related.below.filter((row) => row.indent > 0)
    const below = shown('below', [...direct, ...deeper])
    const children = below.filter((row) => row.indent === 0).map((row) => row.id)
    const further = below.filter((row) => row.indent > 0).map((row) => row.id)
    if (children.length) {
        label('below', `Below · ${direct.length}`)
        rows(children, 'below', true)
        for (const to of children) edges.push({ from: centerId, to })
    }
    if (further.length) {
        top += AROUND_PART_GAP - AROUND_ROW_GAP
        label('deeper', `Further below · ${deeper.length}`)
        rows(further, 'deeper', false)
    }
    toggle('below', related.below.length, below.length)

    return {
        nodes,
        edges,
        width,
        height: top + AROUND_MARGIN,
        more: {
            above: related.above.length - above.length,
            beside: related.beside.length - beside.length,
            below: related.below.length - below.length
        },
        labels,
        toggles,
        pillWidth,
        pillHeight: AROUND_PILL_HEIGHT,
        flow: 'down'
    }
}

const EDGE_CORNER = 8

/** Every line as one path: drawn apart, the see-through strokes would darken where they share the gutter. */
export function edgePath(layout: MapLayout): string {
    const byId = new Map(layout.nodes.map((node) => [node.id, node]))
    return layout.edges
        .map((edge) => {
            const from = byId.get(edge.from)
            const to = byId.get(edge.to)
            if (!from || !to) return ''
            if (layout.flow === 'right') {
                const x1 = from.x + layout.pillWidth / 2
                const x2 = to.x - layout.pillWidth / 2
                const midX = (x1 + x2) / 2
                return `M${x1} ${from.y}C${midX} ${from.y} ${midX} ${to.y} ${x2} ${to.y}`
            }
            const trunk = layout.width / 2
            const start = from.x === trunk ? `M${trunk} ${from.y}` : `M${from.x} ${from.y}H${trunk}`
            if (to.x === trunk) return `${start}V${to.y}`
            return `${start}V${to.y - EDGE_CORNER}Q${trunk} ${to.y} ${trunk + Math.sign(to.x - trunk) * EDGE_CORNER} ${to.y}H${to.x}`
        })
        .join('')
}

export function forestLayout(rows: ReadonlyArray<{ id: string; depth: number }>, unlinked: ReadonlyArray<string>, minWidth: number): MapLayout {
    const children = new Map<string, string[]>()
    const roots: string[] = []
    const stack: string[] = []
    for (const row of rows) {
        stack.length = Math.min(stack.length, row.depth)
        const parent = stack[stack.length - 1]
        if (parent) children.set(parent, [...(children.get(parent) ?? []), row.id])
        else roots.push(row.id)
        stack.push(row.id)
    }
    const nodes: MapNode[] = []
    const edges: MapEdge[] = []
    const levelStep = FOREST_PILL_WIDTH + FOREST_LEVEL_GAP
    const top = FOREST_MARGIN + 22
    let nextY = top
    let deepest = 0
    const place = (id: string, depth: number): number => {
        deepest = Math.max(deepest, depth)
        const kids = children.get(id) ?? []
        const ys = kids.map((kid) => {
            edges.push({ from: id, to: kid })
            return place(kid, depth + 1)
        })
        let y: number
        if (ys.length) y = (ys[0] + ys[ys.length - 1]) / 2
        else {
            y = nextY
            nextY += FOREST_ROW_STEP
        }
        nodes.push({ id, x: FOREST_MARGIN + FOREST_PILL_WIDTH / 2 + depth * levelStep, y, role: 'tree' })
        return y
    }
    roots.forEach((root, i) => {
        if (i > 0) nextY += FOREST_TREE_GAP
        place(root, 0)
    })
    const treeWidth = rows.length ? FOREST_MARGIN * 2 + FOREST_PILL_WIDTH + deepest * levelStep : 0
    const width = Math.max(minWidth, treeWidth)
    const looseStep = FOREST_PILL_WIDTH + MAP_COLUMN_GAP
    const perRow = Math.max(1, Math.floor((width - FOREST_MARGIN * 2 + MAP_COLUMN_GAP) / looseStep))
    const looseTop = rows.length ? nextY + FOREST_TREE_GAP : top
    unlinked.forEach((id, i) => {
        nodes.push({ id, x: FOREST_MARGIN + FOREST_PILL_WIDTH / 2 + (i % perRow) * looseStep, y: looseTop + Math.floor(i / perRow) * FOREST_ROW_STEP, role: 'tree' })
    })
    const lowest = nodes.reduce((max, node) => Math.max(max, node.y), 0)
    return {
        nodes,
        edges,
        width,
        height: lowest + FOREST_MARGIN + 30,
        more: { above: 0, below: 0, beside: 0 },
        labels: [],
        toggles: [],
        pillWidth: FOREST_PILL_WIDTH,
        pillHeight: FOREST_PILL_HEIGHT,
        flow: 'right'
    }
}

export const MAP_ZOOM_STEPS = [0.5, 0.67, 0.8, 1, 1.25, 1.5] as const
export const MAP_FIT_MIN_ZOOM = 0.8

export function nextMapZoom(current: number, direction: 1 | -1): number {
    const next = direction === 1 ? MAP_ZOOM_STEPS.find((step) => step > current + 0.001) : [...MAP_ZOOM_STEPS].reverse().find((step) => step < current - 0.001)
    return next ?? (direction === 1 ? MAP_ZOOM_STEPS[MAP_ZOOM_STEPS.length - 1] : MAP_ZOOM_STEPS[0])
}

export function fitMapZoom(layoutWidth: number, viewportWidth: number): number {
    const fit = Math.floor((viewportWidth / layoutWidth) * 100) / 100
    return Math.min(1, Math.max(MAP_FIT_MIN_ZOOM, fit))
}
