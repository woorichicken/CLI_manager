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
}

export const MAP_PILL_WIDTH = 150
export const MAP_COLUMN_GAP = 12
export const MAP_ROW_GAP = 96
export const MAP_MARGIN = 24
export const AROUND_MAX_PER_ROW = 2
export const AROUND_MAX_BESIDE = 2
export const AROUND_MAX_BELOW_ROWS = 2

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
        }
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
    let slot = 0
    let deepest = 0
    const place = (id: string, depth: number): number => {
        deepest = Math.max(deepest, depth)
        const kids = children.get(id) ?? []
        const xs = kids.map((kid) => {
            edges.push({ from: id, to: kid })
            return place(kid, depth + 1)
        })
        const x = xs.length ? (xs[0] + xs[xs.length - 1]) / 2 : MAP_MARGIN + MAP_PILL_WIDTH / 2 + slot++ * columnStep
        nodes.push({ id, x, y: MAP_MARGIN + 20 + depth * MAP_ROW_GAP, role: 'tree' })
        return x
    }
    for (const root of roots) place(root, 0)
    const looseTop = MAP_MARGIN + 20 + (rows.length ? deepest + 1 : 0) * MAP_ROW_GAP
    const perRow = Math.max(1, Math.floor((Math.max(minWidth, slot * columnStep) - MAP_MARGIN * 2 + MAP_COLUMN_GAP) / columnStep))
    unlinked.forEach((id, i) => {
        nodes.push({ id, x: MAP_MARGIN + MAP_PILL_WIDTH / 2 + (i % perRow) * columnStep, y: looseTop + Math.floor(i / perRow) * (MAP_ROW_GAP * 0.6), role: 'tree' })
    })
    const rightmost = nodes.reduce((max, node) => Math.max(max, node.x), 0)
    const lowest = nodes.reduce((max, node) => Math.max(max, node.y), 0)
    return {
        nodes,
        edges,
        width: Math.max(minWidth, rightmost + MAP_PILL_WIDTH / 2 + MAP_MARGIN),
        height: lowest + MAP_MARGIN + 30,
        more: { above: 0, below: 0, beside: 0 }
    }
}

export const MAP_ZOOM_STEPS = [0.5, 0.67, 0.8, 1, 1.25, 1.5] as const

export function nextMapZoom(current: number, direction: 1 | -1): number {
    const index = MAP_ZOOM_STEPS.findIndex((step) => step >= current - 0.001)
    const at = index === -1 ? MAP_ZOOM_STEPS.length - 1 : index
    return MAP_ZOOM_STEPS[Math.min(MAP_ZOOM_STEPS.length - 1, Math.max(0, at + direction))]
}

export function fitMapZoom(layoutWidth: number, viewportWidth: number): number {
    const fit = viewportWidth / layoutWidth
    return [...MAP_ZOOM_STEPS].reverse().find((step) => step <= Math.min(1, fit)) ?? MAP_ZOOM_STEPS[0]
}
