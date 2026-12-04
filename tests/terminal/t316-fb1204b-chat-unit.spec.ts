import { test, expect } from '@playwright/test'
import { placeOverChip } from '../../src/renderer/src/components/ChatView/ComposerChips'
import {
    hidesAgents,
    pruneHiddenAgents,
    reloadHiddenAgentsForTest,
    setHidesAgents
} from '../../src/renderer/src/components/ChatView/hideAgentsStore'
import {
    pullSpeed,
    sheetPullCloses,
    SHEET_CLOSE_DISTANCE_PX,
    SHEET_CLOSE_SHARE,
    SHEET_FLICK_MIN_PX,
    SHEET_FLICK_SPEED
} from '../../src/renderer/src/phone/useSheetDrag'

/**
 * T316 — fb-1204b chat · phone, the pure parts (no Electron).
 *
 *  - f5f1634e: a chip's panel, placed in the composer's coordinates (the status row scrolls and is no longer the
 *    panel's containing block) — the CSS's old spot (6px over the chip, its start or end at the chip's), kept inside.
 *  - a2ac84b9: the «Agents» choice per session, kept in localStorage; a prune drops only the sessions that are gone.
 *  - c6d99ee3: when a pull down closes a sheet (far enough, or a flick), and the finger's speed.
 * Expected values come from the same constants and arithmetic written out here, not from typed numbers.
 */

test.describe('T316 f5f1634e: placeOverChip', () => {
    const block = { left: 100, right: 700, bottom: 900 }
    test('start: the chip\'s left, 6px over its top, as the CSS put it', () => {
        const chip = { left: 160, right: 220, top: 860 }
        expect(placeOverChip('start', chip, block, 240)).toEqual({ left: chip.left - block.left, bottom: block.bottom - chip.top + 6 })
    })
    test('end: the chip\'s right edge', () => {
        const chip = { left: 560, right: 640, top: 860 }
        expect(placeOverChip('end', chip, block, 240)).toEqual({ right: block.right - chip.right, bottom: block.bottom - chip.top + 6 })
    })
    test('a chip scrolled past an edge: the panel stays inside the block', () => {
        const width = block.right - block.left
        const panel = 240
        expect(placeOverChip('start', { left: 650, right: 720, top: 860 }, block, panel).left).toBe(width - panel)
        expect(placeOverChip('start', { left: 40, right: 90, top: 860 }, block, panel).left).toBe(0)
        expect(placeOverChip('end', { left: 20, right: 80, top: 860 }, block, panel).right).toBe(width - panel)
        expect(placeOverChip('end', { left: 700, right: 760, top: 860 }, block, panel).right).toBe(0)
    })
    test('a panel wider than the block starts at its left edge', () => {
        expect(placeOverChip('start', { left: 300, right: 340, top: 860 }, { left: 0, right: 200, bottom: 900 }, 340).left).toBe(0)
        expect(placeOverChip('end', { left: 100, right: 140, top: 860 }, { left: 0, right: 200, bottom: 900 }, 340).right).toBe(0)
    })
})

test.describe('T316 a2ac84b9: the «Agents» choice per session', () => {
    const store = new Map<string, string>()
    test.beforeAll(() => {
        ;(globalThis as unknown as { localStorage: Storage }).localStorage = {
            getItem: (key: string) => store.get(key) ?? null,
            setItem: (key: string, value: string) => void store.set(key, value),
            removeItem: (key: string) => void store.delete(key),
            clear: () => store.clear(),
            key: () => null,
            get length() { return store.size }
        }
    })
    test.beforeEach(() => {
        store.clear()
        reloadHiddenAgentsForTest()
    })

    test('on for one session only, kept across a reload, off removes it', () => {
        expect(hidesAgents('a')).toBe(false)
        setHidesAgents('a', true)
        expect(hidesAgents('a')).toBe(true)
        expect(hidesAgents('b')).toBe(false)
        expect(JSON.parse(store.get('chat-hide-agents')!)).toEqual(['a'])
        reloadHiddenAgentsForTest()
        expect(hidesAgents('a')).toBe(true)
        setHidesAgents('a', false)
        expect(JSON.parse(store.get('chat-hide-agents')!)).toEqual([])
        reloadHiddenAgentsForTest()
        expect(hidesAgents('a')).toBe(false)
    })
    test('a prune drops the closed sessions only; nothing gone, nothing written', () => {
        setHidesAgents('a', true)
        setHidesAgents('b', true)
        setHidesAgents('c', true)
        const live = new Set(['a', 'c', 'z'])
        pruneHiddenAgents((id) => live.has(id))
        expect(JSON.parse(store.get('chat-hide-agents')!)).toEqual(['a', 'c'])
        store.set('chat-hide-agents', 'untouched')
        pruneHiddenAgents((id) => live.has(id))
        expect(store.get('chat-hide-agents')).toBe('untouched')
    })
    test('what was stored by hand: only session ids are read', () => {
        store.set('chat-hide-agents', JSON.stringify(['a', 3, '', null, 'b']))
        reloadHiddenAgentsForTest()
        expect(hidesAgents('a')).toBe(true)
        expect(hidesAgents('b')).toBe(true)
        store.set('chat-hide-agents', '{not json')
        reloadHiddenAgentsForTest()
        expect(hidesAgents('a')).toBe(false)
    })
})

test.describe('T316 c6d99ee3: a pull down closes a sheet', () => {
    test('far enough: the distance, or the share of a short sheet', () => {
        const tall = 700
        expect(sheetPullCloses(SHEET_CLOSE_DISTANCE_PX, 0, tall)).toBe(true)
        expect(sheetPullCloses(SHEET_CLOSE_DISTANCE_PX - 1, 0, tall)).toBe(false)
        const short = 200
        const far = short * SHEET_CLOSE_SHARE
        expect(far).toBeLessThan(SHEET_CLOSE_DISTANCE_PX)
        expect(sheetPullCloses(far, 0, short)).toBe(true)
        expect(sheetPullCloses(far - 1, 0, short)).toBe(false)
    })
    test('a flick: fast and past its slop', () => {
        expect(sheetPullCloses(SHEET_FLICK_MIN_PX, SHEET_FLICK_SPEED, 700)).toBe(true)
        expect(sheetPullCloses(SHEET_FLICK_MIN_PX - 1, SHEET_FLICK_SPEED * 4, 700)).toBe(false)
        expect(sheetPullCloses(60, SHEET_FLICK_SPEED - 0.01, 700)).toBe(false)
    })
    test('nothing pulled, or pulled up: stays', () => {
        expect(sheetPullCloses(0, 5, 700)).toBe(false)
        expect(sheetPullCloses(-200, 5, 700)).toBe(false)
    })
    test('the speed is the last 100ms of the pull', () => {
        // slow for 400ms, then 60px in the last 100ms
        const samples = [{ y: 0, t: 0 }, { y: 10, t: 200 }, { y: 20, t: 400 }, { y: 50, t: 450 }, { y: 80, t: 500 }]
        const recent = samples.filter((s) => samples[samples.length - 1].t - s.t <= 100)
        const expected = (recent[recent.length - 1].y - recent[0].y) / (recent[recent.length - 1].t - recent[0].t)
        expect(pullSpeed(samples)).toBeCloseTo(expected, 6)
        expect(pullSpeed([{ y: 3, t: 10 }])).toBe(0)
        expect(pullSpeed([{ y: 3, t: 10 }, { y: 9, t: 10 }])).toBe(0)
    })
})
