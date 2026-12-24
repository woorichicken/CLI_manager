import { test, expect } from '@playwright/test'
import type { PhoneRelatedResponse } from '../../src/shared/phone'
import { AROUND_PILL_HEIGHT, aroundLayout, fitMapZoom, FOREST_LEVEL_GAP, FOREST_MARGIN, FOREST_PILL_WIDTH, forestLayout, MAP_FIT_MIN_ZOOM, nextMapZoom } from '../../src/renderer/src/phone/phoneMap'

/**
 * T499 — the phone Map's layouts (mobile-ux-1217), no Electron.
 *  Around: the openers above, the nearest one's other sessions beside, the ones this one opened below, two to a row,
 *  then what those opened (5576063a; how many before it folds is T1050). All (7bf143b5): the sidebar tree left to right — a level per column, siblings stacked, a
 *  parent level with the middle of its children, the next tree under it, loose sessions after; as wide as its levels,
 *  not its sibling count. No two pills overlap. Zoom steps, and a fit that fills the width down to a floor (fb-1220
 *  4741101f — below it the map scrolls sideways).
 */

const row = (id: string, indent = 0) => ({ id, name: id, workspaceName: 'w', kind: 'opened' as const, indent })
const pillsOverlap = (nodes: { x: number; y: number }[], width: number, height = 44): boolean =>
    nodes.some((a, i) => nodes.some((b, j) => j > i && Math.abs(a.y - b.y) < height && Math.abs(a.x - b.x) < width))

test('T499 around: openers above, siblings beside, children below, then what those opened', () => {
    const related: PhoneRelatedResponse = {
        name: 'me',
        above: [row('chief', 0), row('lead', 1)],
        beside: [row('sib1'), row('sib2'), row('sib3')],
        below: [row('k1'), row('k2'), row('k3'), row('k4'), row('k5'), row('g1', 1)],
        also: []
    }
    const layout = aroundLayout('me', related, 390)
    const at = (id: string) => layout.nodes.find((node) => node.id === id)!
    expect(at('lead').role).toBe('above')
    expect(at('chief').y).toBeLessThan(at('lead').y)
    expect(at('me').role).toBe('center')
    expect(at('me').x).toBe(195)
    expect(at('lead').y).toBeLessThan(at('me').y)
    expect(at('sib1').y).toBeLessThan(at('me').y)
    expect(['k1', 'k2', 'k3', 'k4', 'k5'].every((id) => at(id).y > at('me').y)).toBe(true)
    expect(at('g1').role).toBe('deeper')
    expect(layout.more).toEqual({ above: 0, beside: 0, below: 0 })
    expect(layout.edges).toContainEqual({ from: 'lead', to: 'me' })
    expect(layout.edges).toContainEqual({ from: 'me', to: 'k3' })
    expect(pillsOverlap(layout.nodes, layout.pillWidth, AROUND_PILL_HEIGHT)).toBe(false)
    for (const node of layout.nodes) {
        expect(node.x - (node.width ?? layout.pillWidth) / 2).toBeGreaterThanOrEqual(0)
        expect(node.x + (node.width ?? layout.pillWidth) / 2).toBeLessThanOrEqual(390)
    }
})

test('T499 around: a session alone is just the middle', () => {
    const layout = aroundLayout('solo', { name: 'solo', above: [], beside: [], below: [], also: [] }, 390)
    expect(layout.nodes).toEqual([expect.objectContaining({ id: 'solo', role: 'center' })])
    expect(layout.edges).toEqual([])
})

test('T499 all: the tree left to right, siblings stacked, parents level with their children, loose ones after', () => {
    const rows = [
        { id: 'chief', depth: 0 },
        { id: 'leadA', depth: 1 },
        { id: 'w1', depth: 2 },
        { id: 'w2', depth: 2 },
        { id: 'leadB', depth: 1 },
        { id: 'w3', depth: 2 },
        { id: 'other', depth: 0 }
    ]
    const layout = forestLayout(rows, ['loose1', 'loose2'], 390)
    const at = (id: string) => layout.nodes.find((node) => node.id === id)!
    expect(layout.flow).toBe('right')
    expect(layout.pillWidth).toBe(FOREST_PILL_WIDTH)
    expect(at('chief').x).toBeLessThan(at('leadA').x)
    expect(at('leadA').x).toBe(at('leadB').x)
    expect(at('w1').x).toBeGreaterThan(at('leadA').x)
    expect(at('w1').x).toBe(at('w3').x)
    expect(at('w2').y).toBeGreaterThan(at('w1').y)
    expect(at('leadB').y).toBeGreaterThan(at('leadA').y)
    expect(at('leadA').y).toBe((at('w1').y + at('w2').y) / 2)
    expect(at('chief').y).toBe((at('leadA').y + at('leadB').y) / 2)
    expect(at('other').x).toBe(at('chief').x)
    expect(at('other').y).toBeGreaterThan(at('w3').y)
    expect(at('loose1').y).toBeGreaterThan(at('other').y)
    expect(at('loose1').y).toBe(at('loose2').y)
    expect(layout.edges).toEqual(expect.arrayContaining([{ from: 'chief', to: 'leadA' }, { from: 'leadA', to: 'w2' }, { from: 'leadB', to: 'w3' }]))
    expect(layout.edges.find((edge) => edge.to === 'other')).toBeUndefined()
    expect(pillsOverlap(layout.nodes, FOREST_PILL_WIDTH)).toBe(false)
    expect(layout.width).toBe(FOREST_MARGIN * 2 + 3 * FOREST_PILL_WIDTH + 2 * FOREST_LEVEL_GAP)
    // fb-1220 4741101f: three columns no longer squeeze into 390 — it opens at the floor and scrolls sideways
    expect(fitMapZoom(layout.width, 390)).toBe(MAP_FIT_MIN_ZOOM)
    expect(fitMapZoom(layout.width, 390) * layout.width).toBeGreaterThan(390)
    for (const node of layout.nodes) expect(node.x + FOREST_PILL_WIDTH / 2).toBeLessThanOrEqual(layout.width)
})

test('T499 all: many siblings make it taller, not wider', () => {
    const rows = [{ id: 'lead', depth: 0 }, ...Array.from({ length: 12 }, (_, i) => ({ id: `w${i}`, depth: 1 }))]
    const layout = forestLayout(rows, [], 390)
    expect(layout.width).toBe(Math.max(390, FOREST_MARGIN * 2 + 2 * FOREST_PILL_WIDTH + FOREST_LEVEL_GAP))
    expect(new Set(layout.nodes.filter((node) => node.id !== 'lead').map((node) => node.x)).size).toBe(1)
    expect(layout.height).toBeGreaterThan(12 * 44)
    expect(pillsOverlap(layout.nodes, FOREST_PILL_WIDTH)).toBe(false)
})

test('T499 zoom: steps, ends, and the fit for a wide tree', () => {
    expect(nextMapZoom(1, 1)).toBe(1.25)
    expect(nextMapZoom(1, -1)).toBe(0.8)
    expect(nextMapZoom(0.5, -1)).toBe(0.5)
    expect(nextMapZoom(1.5, 1)).toBe(1.5)
    expect(fitMapZoom(300, 390)).toBe(1)
    expect(fitMapZoom(1000, 390)).toBe(MAP_FIT_MIN_ZOOM)
    expect(fitMapZoom(450, 390)).toBe(0.86)
    expect(fitMapZoom(450, 390) * 450).toBeLessThanOrEqual(390)
    expect(fitMapZoom(560, 390)).toBe(MAP_FIT_MIN_ZOOM)
    expect(nextMapZoom(0.69, 1)).toBe(0.8)
    expect(nextMapZoom(0.69, -1)).toBe(0.67)
})
