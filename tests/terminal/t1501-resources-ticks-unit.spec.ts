import { test, expect } from '@playwright/test'
import { tickWords, timeTicks } from '../../src/renderer/src/components/SystemMonitor/chartMath'

/** T1501 — the words under the System Monitor's chart name one moment each, however wide the window is. */

const HOUR_MS = 3_600_000
const WIDE_PX = 1_400
const to = new Date(2026, 11, 24, 6, 18).getTime()

const wordsUnder = (hours: number, width: number): string[] => {
    const from = to - hours * HOUR_MS
    return timeTicks(from, to, width).map((tick) => tickWords(tick, from, to))
}

test('T1501 a week in a wide window: no date stands under two places', () => {
    const words = wordsUnder(7 * 24, WIDE_PX)
    expect(words.length).toBeGreaterThan(1)
    expect(words.filter((word, index) => words.indexOf(word) !== index)).toEqual([])
})

test('T1501 a week in a narrower window has each date at its midnight, a day has its hours', () => {
    expect(wordsUnder(7 * 24, 700)).toEqual(['Dec 18', 'Dec 19', 'Dec 20', 'Dec 21', 'Dec 22', 'Dec 23', 'Dec 24'])
    for (const tick of timeTicks(to - 7 * 24 * HOUR_MS, to, 700)) expect(new Date(tick).getHours()).toBe(0)
    expect(wordsUnder(24, WIDE_PX)).toEqual(['08:00', '10:00', '12:00', '14:00', '16:00', '18:00', '20:00', '22:00', '00:00', '02:00', '04:00', '06:00'])
})
