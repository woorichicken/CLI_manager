import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { ResourceLog } from '../../src/main/resources/ResourceLog'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow, type LaunchResult } from './helpers'

/**
 * T1501 in the app — the System Monitor over a history that was recorded before, with the recording off (no helper runs):
 * a stretch older than the range is told, a week in a wide window has each date once, and a picked moment that the range
 * leaves behind takes no other moment's numbers. T1501_SHOTS=<dir> + T1501_LABEL save the pages.
 */

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const GB = 1000 ** 3
let ctx: LaunchResult | null = null
let dir = ''
test.beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1501-')) })
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    fs.rmSync(dir, { recursive: true, force: true })
})

async function shot(page: Page, name: string): Promise<void> {
    const shots = process.env.T1501_SHOTS
    if (!shots) return
    fs.mkdirSync(shots, { recursive: true })
    await page.screenshot({ path: path.join(shots, `${name}-${process.env.T1501_LABEL ?? 'after'}.png`) })
}

interface Recorded { from: number; to: number; everyMs: number; cpu(at: number): number; event?: number }

/** An app whose history holds this, and which records nothing itself. */
async function openWith({ from, to, everyMs, cpu, event }: Recorded): Promise<Page> {
    ctx = await launchAppWithWorkspaces([{ id: 'w', name: 'T1501', path: dir, sessions: [{ id: 's-1', name: 'One' }] }], {
        settings: { resourceHistory: false },
        env: { CLIMANAGER_HOME: dir },
        beforeLaunch: async (userData) => {
            const log = new ResourceLog(path.join(userData, 'resource-history'))
            log.open()
            for (let at = from + everyMs; at <= to; at += everyMs) {
                const system = { at, ms: everyMs, cpu: cpu(at), cpuPeak: cpu(at), demand: 20 * 1024, compressed: 0, swap: 0, swapPeak: 0, pressure: 1, diskFree: 300 * GB, memTotal: 32 * 1024 ** 3, diskTotal: 1000 * GB }
                log.addMinute(system, [{ kind: 'session', key: 's-1', name: 'One', workspace: 'T1501', words: 'node', processes: 1, cpu: 100, cpuPeak: 100, memMB: 900, memPeakMB: 900, known: 'exact' }])
            }
            if (event) log.addEvent('JetsamEvent-test', { kind: 'report', at: event, verdict: 'own-limit', ended: ['made-up'] })
            log.addEvent(`stopped-off-${to}`, { at: to, kind: 'stopped', why: 'off' })
            log.close()
        }
    })
    await resizeMainWindow(ctx.app, 1900, 900)
    await ctx.page.locator('button[title="System Monitor"]').click()
    return ctx.page
}

test('T1501 recording switched off two days ago: the day says so and leads to the week, whose dates stand once each', async () => {
    const now = Date.now()
    const page = await openWith({ from: now - 5 * DAY, to: now - 2 * DAY, everyMs: 5 * MINUTE, cpu: () => 30 })
    const earlier = page.locator('[data-resource-earlier]')
    await expect(page.locator('[data-resource-empty]:not([data-resource-empty="reading"]), [data-resource-chart]').first()).toBeVisible({ timeout: 15_000 })
    await shot(page, 'day-of-an-old-history-1900')
    await expect(earlier).toContainText('Nothing was recorded in the last 24h')
    await expect(earlier).toContainText('Recording is off.')
    await earlier.locator('[data-resource-show-whole]').click()
    const chart = page.locator('[data-resource-chart]')
    await expect(chart).toBeVisible()
    await expect(page.locator('[data-resource-range="7d"]')).toHaveAttribute('aria-pressed', 'true')
    await shot(page, 'week-1900')
    const dates = (await chart.locator('svg > text').allTextContents()).filter((text) => /^[A-Z][a-z]{2} \d{1,2}$/.test(text))
    expect(dates.length).toBeGreaterThanOrEqual(6)
    expect(dates.filter((date, index) => dates.indexOf(date) !== index)).toEqual([])
})

test('T1501 a picked moment that the hour leaves behind: no line and no numbers of another moment', async () => {
    const now = Date.now()
    const picked = now - 59 * MINUTE
    const page = await openWith({ from: now - 2 * HOUR, to: now - MINUTE, everyMs: MINUTE, cpu: (at) => (at < picked + 2 * MINUTE ? 20 : 70), event: picked })
    await page.locator('[data-resource-range="1h"]').click()
    const chart = page.locator('[data-resource-chart]')
    await page.locator('[data-resource-event="macos-memory-report"]').click()
    await expect(chart).toHaveAttribute('aria-valuetext', /: CPU 20%/)
    await expect(page.locator('[data-resource-cursor]')).toHaveCount(1)
    // the page reads again every half a minute, and the hour begins after it
    await expect(page.locator('[data-resource-event="macos-memory-report"]')).toHaveCount(0, { timeout: 110_000 })
    await expect(chart).not.toHaveAttribute('aria-valuetext', /CPU/)
    await expect(page.locator('[data-resource-cursor]')).toHaveCount(0)
    await expect(page.locator('[data-resource-users]')).toContainText('Who was using it at')
    await shot(page, 'left-behind-1900')
})
