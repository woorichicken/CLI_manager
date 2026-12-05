import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { LaunchResult, closeApp, launchAppWithWorkspaces, openLoopTab, resizeMainWindow, termState, writeToTerminal } from './helpers'

/**
 * T360 — fb-1205b bae0d852: narrow windows (640 & 900 with sidebar open) in the Loop tab.
 *
 *  - 640×800 + sidebar: the left list collapses so the loop terminal keeps readable width (>= 25 cols, not 4 cols)
 *    and Autocron detail action buttons stay inside the 640px window; opening/closing the narrow list drawer does
 *    not trigger a PTY resize on the loop terminal (rendering invariant 2).
 *  - 900×800 + sidebar: Autocron Runs action links ("Talk here", "Open session") stay on one line and inside the pane.
 */

const SHOTS = process.env.FB1205B_SHOTS
const LABEL = process.env.FB1205B_LABEL ?? 'after'

const PROJECT = 'lp-360'
const TERM = 'term-360-loop'

const WATCHER = `const fs = require('fs')
const file = process.argv[2]
const log = () => fs.appendFileSync(file, process.stdout.columns + 'x' + process.stdout.rows + '\\n')
log()
process.stdout.on('resize', log)
setInterval(() => {}, 1 << 30)
`

function sizes(file: string): string[] {
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean) : []
}

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.screenshot({ path: path.join(SHOTS, `${name}-${LABEL}.png`) })
}

test.describe('T360 Loop tab narrow window layout', () => {
    let ctx: LaunchResult | undefined
    let dir: string

    test.beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t360-'))
    })
    test.afterEach(async () => {
        if (ctx) await closeApp(ctx)
        ctx = undefined
        fs.rmSync(dir, { recursive: true, force: true })
    })

    test('bae0d852: 640 + sidebar keeps terminal & Autocron buttons usable (no drawer PTY resize), 900 keeps Runs links intact', async () => {
        test.setTimeout(150_000)
        const loopFolder = fs.mkdtempSync(path.join(dir, 'loop-'))
        const now = Date.now()
        ctx = await launchAppWithWorkspaces(
            [{ id: 'ws-360', name: 'T360WS', path: dir, sessions: [{ id: 's-360', name: 'T360 shell' }] }],
            {
                config: {
                    loopProjects: [{ id: PROJECT, name: 'T360LoopProject', path: loopFolder, sourceWorkspaceId: 'ws-360', createdAt: 1700000000000 }],
                    loopSessions: [{ id: 'ls-360', loopProjectId: PROJECT, terminalId: TERM, cliToolName: 'claude', status: 'ready', loopCount: 2, lastLoopAt: now, startedAt: 1700000000000 }],
                    autocrons: [{
                        id: 'cron-360',
                        name: 'Morning review job',
                        mode: 'new',
                        agent: 'claude',
                        cwd: dir,
                        prompt: 'Check PRs and summarize status',
                        schedule: '0 9 * * *',
                        missed: { policy: 'once', withinMinutes: 120 },
                        enabled: true,
                        createdBy: 'app',
                        createdAt: now - 3600_000
                    }],
                    autocronRuns: [{
                        id: 'run-360-1',
                        cronId: 'cron-360',
                        plannedAt: now - 300_000,
                        at: now - 300_000,
                        trigger: 'manual',
                        status: 'started',
                        missedCount: 0,
                        sessionId: 's-360'
                    }],
                    autocronCheckedAt: { 'cron-360': now }
                }
            }
        )
        const { page, app } = ctx

        // --- 640×800 with sidebar open ------------------------------------------------------------
        await resizeMainWindow(app, 640, 800)
        await openLoopTab(page)
        await expect.poll(() => termState(page, TERM), { timeout: 30_000 }).not.toBeNull()
        await page.waitForTimeout(400)
        await shot(page, 'bae0d852-640-loops')

        const narrowTerm = await termState(page, TERM)
        expect(narrowTerm!.cols, 'loop terminal at 640 + sidebar must have readable width (>= 25 cols, not 4 cols)').toBeGreaterThanOrEqual(25)

        // Verify toggling the collapsed list drawer does NOT resize the loop terminal PTY
        const sizeFile = path.join(dir, 'sizes.txt')
        const watcher = path.join(dir, 'watch.cjs')
        fs.writeFileSync(watcher, WATCHER)
        await writeToTerminal(page, TERM, `node ${watcher} ${sizeFile}\r`)
        await expect.poll(() => sizes(sizeFile).length, { timeout: 15_000 }).toBe(1)

        const loopsToggle = page.locator('[data-loop-list-toggle]')
        await expect(loopsToggle).toBeVisible()
        await loopsToggle.click()
        await expect(page.locator(`[data-loop-project="${PROJECT}"]`)).toBeVisible()
        await page.locator(`[data-loop-project="${PROJECT}"]`).click()
        await page.waitForTimeout(600)
        expect(sizes(sizeFile), 'opening and closing the narrow Loop projects drawer must not trigger PTY resize').toHaveLength(1)

        // Autocron tab at 640×800 + sidebar open
        await page.getByTestId('loop-tab-autocron').click()
        await expect(page.getByTestId('autocron-detail')).toBeVisible()
        await page.waitForTimeout(200)
        await shot(page, 'bae0d852-640-autocron')

        const winWidth640 = await page.evaluate(() => window.innerWidth)
        for (const testid of ['autocron-run-now', 'autocron-toggle', 'autocron-talk-here', 'autocron-open-session']) {
            const btn = page.getByTestId(testid).first()
            await expect(btn).toBeVisible()
            const box = (await btn.boundingBox())!
            expect(box.x + box.width, `${testid} must fit inside 640px window`).toBeLessThanOrEqual(winWidth640 + 1)
            expect(box.x, `${testid} x must be non-negative`).toBeGreaterThanOrEqual(0)
        }
        // Drawer toggle works in Autocron too
        const cronToggle = page.locator('[data-autocron-list-toggle]')
        await expect(cronToggle).toBeVisible()
        await cronToggle.click()
        await expect(page.getByTestId('autocron-item')).toBeVisible()
        await page.getByTestId('autocron-item').first().click()

        // --- 900×800 with sidebar open ------------------------------------------------------------
        await resizeMainWindow(app, 900, 800)
        await page.waitForTimeout(300)
        await shot(page, 'bae0d852-900-autocron')

        const winWidth900 = await page.evaluate(() => window.innerWidth)
        for (const testid of ['autocron-talk-here', 'autocron-open-session']) {
            const btn = page.getByTestId(testid).first()
            await expect(btn).toBeVisible()
            const metrics = await btn.evaluate((el) => {
                const r = el.getBoundingClientRect()
                return { right: r.right, height: r.height, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }
            })
            expect(metrics.right, `${testid} must fit inside 900px window`).toBeLessThanOrEqual(winWidth900 + 1)
            expect(metrics.height, `${testid} must stay on a single line at 900px`).toBeLessThanOrEqual(24)
            expect(metrics.scrollWidth, `${testid} must not clip horizontally at 900px`).toBeLessThanOrEqual(metrics.clientWidth + 1)
        }
    })
})
