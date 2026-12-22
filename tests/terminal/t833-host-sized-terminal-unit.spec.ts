import { test, expect } from '@playwright/test'
import { fontToFitHostSize, hostSizeDiffers } from '../../src/renderer/src/utils/hostSizedTerminal'

/** T833 — fb-1222 5653fe95: how large the text is when another Mac sizes the terminal. */
test.describe('T833 the font that shows another Mac\'s grid', () => {
    const host = { cols: 103, rows: 41 }

    test('a box with room keeps the person\'s size', () => {
        expect(fontToFitHostSize(host, { cols: 129, rows: 43 }, 14, 14)).toBe(14)
        expect(fontToFitHostSize(host, host, 14, 14)).toBe(14)
    })

    test('a narrower or a shorter box shrinks it until the grid fits', () => {
        for (const box of [{ cols: 70, rows: 41 }, { cols: 103, rows: 25 }, { cols: 90, rows: 38 }]) {
            const font = fontToFitHostSize(host, box, 14, 14)
            expect(font).toBeLessThan(14)
            expect(box.cols * 14 / font).toBeGreaterThanOrEqual(host.cols)
            expect(box.rows * 14 / font).toBeGreaterThanOrEqual(host.rows)
        }
    })

    test('it grows back with the box, never past the person\'s size, and stops at a readable floor', () => {
        const small = fontToFitHostSize(host, { cols: 70, rows: 41 }, 14, 14)
        expect(fontToFitHostSize(host, { cols: 260, rows: 90 }, small, 14)).toBe(14)
        expect(fontToFitHostSize(host, { cols: 10, rows: 5 }, 14, 14)).toBe(6)
    })

    test('the note shows only when the two differ', () => {
        expect(hostSizeDiffers(host, { ...host })).toBe(false)
        expect(hostSizeDiffers(host, { cols: 129, rows: 43 })).toBe(true)
    })
})
