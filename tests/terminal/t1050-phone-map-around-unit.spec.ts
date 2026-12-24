import { test, expect } from '@playwright/test'
import type { PhoneRelatedResponse } from '../../src/shared/phone'
import { AROUND_FIRST_SHOWN, AROUND_PILL_HEIGHT, aroundLayout, edgePath, type AroundPart, type MapLayout } from '../../src/renderer/src/phone/phoneMap'

/**
 * T1050 — 5576063a («at most five or so … let it show more»), no Electron: the phone Map › Around draws twelve sessions
 * beside and twelve below before it folds anything, unfolds the rest where they are, and keeps every pill apart and
 * inside a 344 px phone. The code before drew two beside and four below.
 */

const row = (id: string, indent = 0) => ({ id, name: id, workspaceName: 'w', kind: 'opened' as const, indent })
const many = (prefix: string, count: number, indent = 0) => Array.from({ length: count }, (_, i) => row(`${prefix}${i}`, indent))
const around = (parts: Partial<PhoneRelatedResponse>): PhoneRelatedResponse => ({ name: 'me', above: [], beside: [], below: [], also: [], ...parts })
const of = (layout: MapLayout, role: string) => layout.nodes.filter((node) => node.role === role).map((node) => node.id)

function expectApartAndInside(layout: MapLayout, width: number): void {
    const boxes = layout.nodes.map((node) => ({ id: node.id, x: node.x, y: node.y, w: node.width ?? layout.pillWidth }))
    boxes.forEach((a, i) => {
        expect(a.x - a.w / 2, a.id).toBeGreaterThanOrEqual(0)
        expect(a.x + a.w / 2, a.id).toBeLessThanOrEqual(width)
        expect(a.y + AROUND_PILL_HEIGHT / 2, a.id).toBeLessThanOrEqual(layout.height)
        for (const b of boxes.slice(i + 1)) {
            expect(Math.abs(a.x - b.x) >= (a.w + b.w) / 2 || Math.abs(a.y - b.y) >= AROUND_PILL_HEIGHT, `${a.id} on ${b.id}`).toBe(true)
        }
        for (const label of layout.labels) expect(Math.abs(label.y - a.y), `${label.text} on ${a.id}`).toBeGreaterThan(AROUND_PILL_HEIGHT / 2)
        for (const toggle of layout.toggles) expect(Math.abs(toggle.y - a.y), `${toggle.part} button on ${a.id}`).toBeGreaterThanOrEqual((AROUND_PILL_HEIGHT + 44) / 2)
    })
}

for (const width of [320, 344, 390, 720]) {
    test(`T1050 at ${width}px: twelve beside, twelve below, the rest one tap away, nothing on top of anything`, () => {
        const related = around({ above: [row('lead')], beside: many('s', 30), below: many('k', 20) })
        const folded = aroundLayout('me', related, width)
        expect(AROUND_FIRST_SHOWN).toBeGreaterThanOrEqual(12)
        expect(of(folded, 'beside')).toHaveLength(AROUND_FIRST_SHOWN)
        expect(of(folded, 'below')).toHaveLength(AROUND_FIRST_SHOWN)
        expect(folded.more).toEqual({ above: 0, beside: 30 - AROUND_FIRST_SHOWN, below: 20 - AROUND_FIRST_SHOWN })
        expect(folded.toggles.map(({ part, hidden }) => [part, hidden])).toEqual([['beside', 30 - AROUND_FIRST_SHOWN], ['below', 20 - AROUND_FIRST_SHOWN]])
        expect(folded.width).toBe(width)
        expectApartAndInside(folded, width)

        const open = aroundLayout('me', related, width, new Set<AroundPart>(['beside', 'below']))
        expect(of(open, 'beside')).toHaveLength(30)
        expect(of(open, 'below')).toHaveLength(20)
        expect(open.more).toEqual({ above: 0, beside: 0, below: 0 })
        expect(open.toggles.map((toggle) => toggle.hidden)).toEqual([0, 0])
        expectApartAndInside(open, width)
        const spot = (layout: MapLayout, id: string) => layout.nodes.find((node) => node.id === id)
        expect(spot(open, 's11'), 'what was drawn stays where it was').toEqual(spot(folded, 's11'))
    })
}

test('T1050 exactly twelve needs no button', () => {
    const layout = aroundLayout('me', around({ beside: many('s', 12), below: many('k', 12) }), 344)
    expect(layout.toggles).toEqual([])
    expect(layout.nodes).toHaveLength(25)
})

test('T1050 every level above, top first; what the children opened comes after the children, named so', () => {
    const layout = aroundLayout('me', around({ above: [row('chief', 0), row('lead', 1)], below: [row('k1'), row('g1', 1), row('g2', 2), row('k2')] }), 344)
    const y = (id: string) => layout.nodes.find((node) => node.id === id)!.y
    expect(y('chief')).toBeLessThan(y('lead'))
    expect(y('lead')).toBeLessThan(y('me'))
    expect(of(layout, 'below')).toEqual(['k1', 'k2'])
    expect(of(layout, 'deeper')).toEqual(['g1', 'g2'])
    expect(y('g1')).toBeGreaterThan(y('k2'))
    expect(layout.labels.map((label) => label.text)).toEqual(['Below · 2', 'Further below · 2'])
    expect(layout.edges).toEqual([{ from: 'chief', to: 'lead' }, { from: 'lead', to: 'me' }, { from: 'me', to: 'k1' }, { from: 'me', to: 'k2' }])
    expectApartAndInside(layout, 344)
})

test('T1050 the lines are one path down the gutter, one branch for each edge', () => {
    const layout = aroundLayout('me', around({ above: [row('lead')], beside: many('s', 3), below: many('k', 2) }), 344)
    const path = edgePath(layout)
    expect(path.match(/M/g)).toHaveLength(layout.edges.length)
    expect(path).not.toContain('NaN')
    expect(edgePath({ ...layout, edges: [{ from: 'gone', to: 'me' }] })).toBe('')
})

test('T1050 a line only where the levels say who opened whom', () => {
    const lines = (parts: Partial<PhoneRelatedResponse>): string[] => aroundLayout('me', around(parts), 344).edges.map(({ from, to }) => `${from}>${to}`).sort()
    expect(lines({ above: [row('top', 0), row('lead', 1)], beside: [row('s')] })).toEqual(['lead>me', 'lead>s', 'top>lead'])
    expect(lines({ above: [row('top1', 0), row('top2', 0), row('lead', 1)] }), 'both opened the one under them').toEqual(['lead>me', 'top1>lead', 'top2>lead'])
    expect(lines({ above: [row('top1', 0), row('top2', 0), row('lead1', 1), row('lead2', 1)], beside: [row('s')] }), 'which of the two is not known').toEqual(['lead1>me', 'lead2>me'])
    expect(lines({ above: [row('top', 0), row('lead1', 1), row('lead2', 1)] }), 'one of the two at least, and not which').toEqual(['lead1>me', 'lead2>me'])
})
