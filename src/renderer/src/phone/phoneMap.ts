import type { PhoneRelatedResponse } from '../../../shared/phone'

export interface MapNode {
    id: string
    x: number
    y: number
    role: 'center' | 'above' | 'beside' | 'below' | 'tree'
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
    more: { above: number; below: number; beside: number }
    pillWidth: number
    flow: 'down' | 'right'
}

export const MAP_PILL_WIDTH = 150
export const MAP_COLUMN_GAP = 12
export const MAP_ROW_GAP = 96
export const MAP_MARGIN = 24
export const AROUND_MAX_PER_ROW = 2
export const AROUND_MAX_BESIDE = 2
export const AROUND_MAX_BELOW_ROWS = 2
export const FOREST_PILL_WIDTH = 176
export const FOREST_LEVEL_GAP = 24
export const FOREST_ROW_STEP = 60
export const FOREST_TREE_GAP = 20
export const FOREST_MARGIN = 12

const columnStep = MAP_PILL_WIDTH + MAP_COLUMN_GAP

function spread(count: number, centerX: number): number[] {
    const left = centerX - ((count - 1) * columnStep) / 2
    return Array.from({ length: count }, (_, i) => left + i * columnStep)
}

export function aroundLayout(centerId: string, related: PhoneRelatedResponse, width: number): MapLayout {
    const centerX = width / 2
    const nodes: MapNode[] = []
    const edges: MapEdge[] = []
    const nearestAbove = related.above.length ? Math.max(...related.above.map((row) => row.indent)) : -1
    const parents = related.above.filter((row) => row.indent === nearestAbove).slice(0, AROUND_MAX_PER_ROW)
    const beside = related.beside.slice(0, AROUND_MAX_BESIDE)
    const children = related.below.filter((row) => row.indent === 0)
    const shownChildren = children.slice(0, AROUND_MAX_PER_ROW * AROUND_MAX_BELOW_ROWS)
    let y = MAP_MARGIN + 20
    if (parents.length) {
        spread(parents.length, centerX).forEach((x, i) => nodes.push({ id: parents[i].id, x, y, role: 'above' }))
        y += MAP_ROW_GAP
    }
    const besideY = y
    if (beside.length) {
        const sideX = [centerX - columnStep / 2 - 10, centerX + columnStep / 2 + 10]
        beside.forEach((row, i) => nodes.push({ id: row.id, x: sideX[i], y: besideY, role: 'beside' }))
        y += MAP_ROW_GAP * 0.8
    }
    nodes.push({ id: centerId, x: centerX, y, role: 'center' })
    for (const parent of parents) edges.push({ from: parent.id, to: centerId })
    for (const row of beside) for (const parent of parents) edges.push({ from: parent.id, to: row.id })
    for (let row = 0; row * AROUND_MAX_PER_ROW < shownChildren.length; row++) {
        y += MAP_ROW_GAP
        const part = shownChildren.slice(row * AROUND_MAX_PER_ROW, (row + 1) * AROUND_MAX_PER_ROW)
        spread(part.length, centerX).forEach((x, i) => {
            nodes.push({ id: part[i].id, x, y, role: 'below' })
            edges.push({ from: centerId, to: part[i].id })
        })
    }
    return {
        nodes,
        edges,
        width,
        height: y + MAP_MARGIN + 30,
        more: {
            above: related.above.length - parents.length,
            beside: related.beside.length - beside.length,
            below: related.below.length - shownChildren.length
        },
        pillWidth: MAP_PILL_WIDTH,
        flow: 'down'
    }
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
        pillWidth: FOREST_PILL_WIDTH,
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
