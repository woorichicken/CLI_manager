import { test, expect } from '@playwright/test'
import { describeSchedule, nextRun, parseCron } from '../../src/shared/cron'

/**
 * T1135 — the bot screen said «Every 90 minutes» for a job that runs every 60: cron counts a step again from 0 each hour
 * (each day for hours), so runs are N apart only when N divides 60 (24). Words that name a pace must match what the same
 * file's `nextRun` does; the steps that do divide keep their words.
 *
 * Fails on the code before this change: every uneven step (`*\/90`, `*\/45`, `0 *\/5` …) named a pace it does not have.
 */
const MIN = 60_000
const upTo = (n: number): number[] => Array.from({ length: n }, (_, i) => i + 1)

/** Minutes between runs over one local day, as the scheduler would start them. */
function gaps(expression: string): number[] {
    const parsed = parseCron(expression)
    if (!parsed.ok) throw new Error(parsed.message)
    const start = new Date(2026, 11, 24, 0, 0).getTime() - 1
    const end = new Date(2026, 11, 25, 0, 0).getTime()
    const times: number[] = []
    for (let t = nextRun(parsed.schedule, start); t !== null && t <= end; t = nextRun(parsed.schedule, t)) times.push(t)
    return [...new Set(times.slice(1).map((t, i) => (t - times[i]) / MIN))].sort((a, b) => a - b)
}

/** The pace the words promise, in minutes; null when they promise none. */
function promised(words: string): number | null {
    if (words === 'Every minute') return 1
    const match = /^Every (\d+) (minutes|hours)/.exec(words)
    return match ? Number(match[1]) * (match[2] === 'hours' ? 60 : 1) : null
}

test.describe('T1135 a schedule in words says how often the job runs (unit)', () => {
    test('a pace in words is the pace the job runs at, for every step', () => {
        for (const expression of [...upTo(100).map((n) => `*/${n} * * * *`), ...upTo(40).map((n) => `0 */${n} * * *`)]) {
            const words = describeSchedule(expression)
            const pace = promised(words)
            if (pace !== null) expect(gaps(expression), `${expression} «${words}» — minutes between runs`).toEqual([pace])
        }
    })

    test('a step the hour or the day does not divide into reads «Cron <expression>»', () => {
        for (const expression of ['*/90 * * * *', '*/45 * * * *', '*/7 * * * *', '*/61 * * * *', '0 */5 * * *', '30 */7 * * *', '0 */25 * * *', '0 */48 * * *']) {
            expect(describeSchedule(expression)).toBe(`Cron ${expression}`)
        }
    })

    test('a step that divides evenly keeps its words', () => {
        expect(describeSchedule('*/1 * * * *')).toBe('Every minute')
        for (const n of [2, 3, 4, 5, 6, 10, 12, 15, 20, 30, 60]) expect(describeSchedule(`*/${n} * * * *`)).toBe(`Every ${n} minutes`)
        for (const n of [2, 3, 4, 6, 8, 12, 24]) {
            expect(describeSchedule(`0 */${n} * * *`)).toBe(`Every ${n} hours at :00`)
            expect(describeSchedule(`5 */${n} * * *`)).toBe(`Every ${n} hours at :05`)
        }
    })

    test('an uneven step is still taken, and runs as cron counts it', () => {
        expect(gaps('*/90 * * * *')).toEqual([60])
        expect(gaps('*/45 * * * *')).toEqual([15, 45])
        expect(gaps('0 */5 * * *')).toEqual([240, 300])
    })
})
