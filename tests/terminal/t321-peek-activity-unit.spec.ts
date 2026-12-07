import { test, expect } from '@playwright/test'
import { lastActivityWords } from '../../src/renderer/src/utils/sessionPeek'

/**
 * T321 — the session panel's last activity (fb-1205 ddb24d92 「언제 마지막 활동?」): after the status words, when
 * the session last printed — the Board card's time, written for a sentence («Idle · 12m ago»). Expected values come
 * from the same clock arithmetic, not typed by hand.
 */

const NOW = Date.UTC(2026, 11, 5, 3, 0, 0)
const ago = (ms: number): number => NOW - ms

test.describe('T321 last activity words', () => {
    test('just now under a minute, then minutes, hours and days ago', () => {
        expect(lastActivityWords(ago(0), NOW)).toBe('just now')
        expect(lastActivityWords(ago(59_999), NOW)).toBe('just now')
        expect(lastActivityWords(ago(60_000), NOW)).toBe('1m ago')
        expect(lastActivityWords(ago(12 * 60_000 + 30_000), NOW)).toBe('12m ago')
        expect(lastActivityWords(ago(60 * 60_000), NOW)).toBe('1h ago')
        expect(lastActivityWords(ago(23 * 3_600_000 + 59 * 60_000), NOW)).toBe('23h ago')
        expect(lastActivityWords(ago(3 * 86_400_000), NOW)).toBe('3d ago')
    })

    test('nothing printed since the app started: no words, never «now ago»', () => {
        expect(lastActivityWords(undefined, NOW)).toBe('')
        expect(lastActivityWords(0, NOW)).toBe('')
        // a clock a little behind the output time still reads as just now
        expect(lastActivityWords(NOW + 2_000, NOW)).toBe('just now')
    })
})
