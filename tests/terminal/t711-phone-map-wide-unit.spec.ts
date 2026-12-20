import { test, expect } from '@playwright/test'
import { fitMapZoom, FOREST_LEVEL_GAP, FOREST_MARGIN, FOREST_PILL_WIDTH, forestLayout, MAP_FIT_MIN_ZOOM, MAP_ZOOM_STEPS, nextMapZoom } from '../../src/renderer/src/phone/phoneMap'

/**
 * T711 — fb-1220 4741101f, no Electron. The phone Map › All pills are wide enough to read a session's name, and the first
 * zoom fits the width only down to a floor: a deep tree opens wider than the phone and scrolls sideways instead of
 * shrinking its names to nothing (it opened at 57% with 124px pills — «OSS 드라마 …»). Fails on the code before it.
 */

const chain = (depth: number) => Array.from({ length: depth + 1 }, (_, i) => ({ id: `s${i}`, depth: i }))

test('T711 the forest pills are wide enough for a name', () => {
    expect(FOREST_PILL_WIDTH).toBeGreaterThanOrEqual(160)
    expect(FOREST_PILL_WIDTH).toBeLessThanOrEqual(180)
    const layout = forestLayout(chain(1), [], 390)
    expect(layout.pillWidth).toBe(FOREST_PILL_WIDTH)
})

test('T711 a deep tree opens at the floor and scrolls sideways; a shallow one still fits', () => {
    const deep = forestLayout(chain(3), [], 344)
    expect(deep.width).toBe(FOREST_MARGIN * 2 + 4 * FOREST_PILL_WIDTH + 3 * FOREST_LEVEL_GAP)
    const zoom = fitMapZoom(deep.width, 344)
    expect(zoom).toBe(MAP_FIT_MIN_ZOOM)
    expect(MAP_FIT_MIN_ZOOM).toBeGreaterThanOrEqual(0.8)
    expect(deep.width * zoom).toBeGreaterThan(344)
    expect(FOREST_PILL_WIDTH * zoom).toBeGreaterThanOrEqual(140)

    const shallow = forestLayout(chain(1), [], 390)
    const fit = fitMapZoom(shallow.width, 390)
    expect(fit).toBeGreaterThanOrEqual(MAP_FIT_MIN_ZOOM)
    expect(shallow.width * fit).toBeLessThanOrEqual(390)
    expect(fitMapZoom(300, 390)).toBe(1)
})

test('T711 the hand can still zoom below the first-open floor', () => {
    expect(MAP_ZOOM_STEPS[0]).toBe(0.5)
    expect(nextMapZoom(MAP_FIT_MIN_ZOOM, -1)).toBe(0.67)
    expect(nextMapZoom(0.67, -1)).toBe(0.5)
})
