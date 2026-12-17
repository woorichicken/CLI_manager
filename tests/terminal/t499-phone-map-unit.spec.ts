import { test, expect } from '@playwright/test'
import type { PhoneRelatedResponse } from '../../src/shared/phone'
import { aroundLayout, fitMapZoom, forestLayout, MAP_PILL_WIDTH, nextMapZoom } from '../../src/renderer/src/phone/phoneMap'

/**
 * T499 — the phone Map's layouts (mobile-ux-1217), no Electron.
 *  Around: the nearest opener above, its other sessions beside, the ones this one opened below, two to a row,
 *  what does not fit counted. All: the sidebar tree top to bottom, a parent centred over its children, a tree
 *  beside the next, loose sessions after. No two pills overlap. Zoom steps.
 */

const row = (id: string, indent = 0) => ({ id, name: id, workspaceName: 'w', kind: 'opened' as const, indent })
const pillsOverlap = (nodes: { x: number; y: number }[]): boolean =>
    nodes.some((a, i) => nodes.some((b, j) => j > i && Math.abs(a.y - b.y) < 44 && Math.abs(a.x - b.x) < MAP_PILL_WIDTH))

test('T499 around: opener above, siblings beside, children below, the rest counted', () => {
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
    expect(layout.nodes.find((node) => node.id === 'chief')).toBeUndefined()
    expect(at('me').role).toBe('center')
    expect(at('me').x).toBe(195)
    expect(at('lead').y).toBeLessThan(at('me').y)
    expect(at('sib1').y).toBeLessThan(at('me').y)
    expect(['k1', 'k2', 'k3', 'k4'].every((id) => at(id).y > at('me').y)).toBe(true)
    expect(layout.nodes.find((node) => node.id === 'k5')).toBeUndefined()
    expect(layout.more).toEqual({ above: 1, beside: 1, below: 2 })
    expect(layout.edges).toContainEqual({ from: 'lead', to: 'me' })
    expect(layout.edges).toContainEqual({ from: 'me', to: 'k3' })
    expect(pillsOverlap(layout.nodes)).toBe(false)
    for (const node of layout.nodes) {
        expect(node.x - MAP_PILL_WIDTH / 2).toBeGreaterThanOrEqual(0)
        expect(node.x + MAP_PILL_WIDTH / 2).toBeLessThanOrEqual(390)
    }
})

test('T499 around: a session alone is just the middle', () => {
    const layout = aroundLayout('solo', { name: 'solo', above: [], beside: [], below: [], also: [] }, 390)
    expect(layout.nodes).toEqual([expect.objectContaining({ id: 'solo', role: 'center' })])
    expect(layout.edges).toEqual([])
})

test('T499 all: the tree top to bottom, parents over their children, loose ones after', () => {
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
    expect(at('chief').y).toBeLessThan(at('leadA').y)
    expect(at('leadA').y).toBe(at('leadB').y)
    expect(at('w1').y).toBeGreaterThan(at('leadA').y)
    expect(at('leadA').x).toBe((at('w1').x + at('w2').x) / 2)
    expect(at('chief').x).toBe((at('leadA').x + at('leadB').x) / 2)
    expect(at('other').y).toBe(at('chief').y)
    expect(at('other').x).toBeGreaterThan(at('w3').x)
    expect(at('loose1').y).toBeGreaterThan(at('w1').y)
    expect(layout.edges).toEqual(expect.arrayContaining([{ from: 'chief', to: 'leadA' }, { from: 'leadA', to: 'w2' }, { from: 'leadB', to: 'w3' }]))
    expect(layout.edges.find((edge) => edge.to === 'other')).toBeUndefined()
    expect(pillsOverlap(layout.nodes)).toBe(false)
    expect(layout.width).toBeGreaterThan(390)
})

test('T499 zoom: steps, ends, and the fit for a wide tree', () => {
    expect(nextMapZoom(1, 1)).toBe(1.25)
    expect(nextMapZoom(1, -1)).toBe(0.8)
    expect(nextMapZoom(0.5, -1)).toBe(0.5)
    expect(nextMapZoom(1.5, 1)).toBe(1.5)
    expect(fitMapZoom(300, 390)).toBe(1)
    expect(fitMapZoom(700, 390)).toBe(0.5)
    expect(fitMapZoom(560, 390)).toBe(0.67)
})
