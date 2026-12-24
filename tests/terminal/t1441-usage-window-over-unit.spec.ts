import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { UsageTracker, type UsageThresholdAlert } from '../../src/main/UsageTracker'

/** T1441 — a usage window that is over is not shown or warned about as today's usage. */

const now = (): number => Math.floor(Date.now() / 1000)
const HOUR = 3600
const claude = (used: number, resetsAt: number) => ({ rate_limits: { five_hour: { used_percentage: used, resets_at: resetsAt } } })

let home: string
let keptHome: string | undefined
test.beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 't1441-'))
    keptHome = process.env.CODEX_HOME
    process.env.CODEX_HOME = home
})
test.afterEach(() => {
    if (keptHome === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = keptHome
    fs.rmSync(home, { recursive: true, force: true })
})

function codexRead(usedPercent: number, resetsAt: number): { used: number; alerts: UsageThresholdAlert[] } {
    const day = path.join(home, 'sessions', '2026', '01', '01')
    fs.mkdirSync(day, { recursive: true })
    const limits = { primary: { used_percent: usedPercent, window_minutes: 10080, resets_at: resetsAt }, secondary: null }
    fs.writeFileSync(path.join(day, 'rollout-t1441.jsonl'), `${JSON.stringify({ payload: { rate_limits: limits } })}\n`)
    const tracker = new UsageTracker()
    const alerts: UsageThresholdAlert[] = []
    tracker.on('threshold', (alert) => alerts.push(alert))
    tracker.start()
    tracker.stop()
    return { used: tracker.getSnapshot().codex?.weekly?.usedPercent ?? 0, alerts }
}

test('T1441 a Codex week that reset while the app was closed gives no warning', () => {
    const { used, alerts } = codexRead(92, now() - HOUR)
    expect.soft(alerts).toEqual([])
    expect(used).toBe(0)
})

test('T1441 a Codex week that still runs does', () => {
    const { used, alerts } = codexRead(92, now() + HOUR)
    expect(used).toBe(92)
    expect(alerts).toHaveLength(1)
})

test('T1441 an idle Claude session that repeats an older window does not replace the newer one', () => {
    const tracker = new UsageTracker()
    const alerts: UsageThresholdAlert[] = []
    tracker.on('threshold', (alert) => alerts.push(alert))
    const current = now() + 3 * HOUR
    tracker.ingestClaudeStatusLine(claude(12, current))
    tracker.ingestClaudeStatusLine(claude(96, now() - 2 * HOUR))
    expect.soft(alerts).toEqual([])
    expect(tracker.getSnapshot().claude?.fiveHour).toMatchObject({ usedPercent: 12, resetsAt: current })
})

test('T1441 a window that ends while the app runs goes, and the one that still runs stays', () => {
    const tracker = new UsageTracker()
    const { setInterval: keptInterval } = globalThis
    const keptNow = Date.now
    let poll = (): void => undefined
    globalThis.setInterval = ((run: () => void) => { poll = run; return 0 }) as never
    try { tracker.start() } finally { globalThis.setInterval = keptInterval }
    tracker.ingestClaudeStatusLine({ rate_limits: { five_hour: { used_percentage: 96, resets_at: now() + HOUR }, seven_day: { used_percentage: 40, resets_at: now() + 48 * HOUR } } })
    expect(tracker.getSnapshot().claude?.fiveHour?.usedPercent).toBe(96)
    let updates = 0
    tracker.on('update', () => { updates++ })
    Date.now = () => keptNow() + 2 * HOUR * 1000
    try { poll() } finally {
        Date.now = keptNow
        tracker.stop()
    }
    expect(tracker.getSnapshot().claude?.fiveHour).toBeUndefined()
    expect(tracker.getSnapshot().claude?.sevenDay?.usedPercent).toBe(40)
    expect(updates, 'the windows are told').toBe(1)
})
