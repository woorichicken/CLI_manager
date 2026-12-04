import { test, expect, Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, resizeMainWindow } from './helpers'
import { BOARD_STATE_COLOURS, BOARD_STATE_LABELS } from '../../src/renderer/src/components/Board/BoardCard'

/**
 * T315 — 「각 색상에 대한 색깔이 조그맣게라도 있었으면 좋겠음」 (fb-1204b ec7cf50b): the Map legend names the pills'
 * colours too, beside the line kinds.
 *
 * Five small dots in the pills' own colours (the poller's — BOARD_STATE_COLOURS), most urgent first with the sidebar
 * summary's words, the full state as the tooltip. The line kinds stay as they were (T253 counts them). The legend fits
 * the toolbar at 1280 and at 900 with the sidebar open, and hides under 700px as before.
 * Fails on the code before this change: there is no `[data-map-legend-state]`.
 * `T315_SHOTS=<dir>` leaves `<T315_LABEL>-1280.png`, `-900.png` and `-legend.png` (the toolbar alone).
 */

const SHOTS = process.env.T315_SHOTS
const LABEL = process.env.T315_LABEL ?? 'after'

let ctx: LaunchResult | null = null
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
})

const hexToRgb = (hex: string): string => {
    const n = parseInt(hex.slice(1), 16)
    return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`
}

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(300)
    await page.screenshot({ path: path.join(SHOTS, `${LABEL}-${name}.png`) })
}

async function legendFits(page: Page): Promise<void> {
    const toolbar = page.locator('[data-map-toolbar]')
    const fit = await toolbar.evaluate((el) => {
        const box = el.getBoundingClientRect()
        const parts = Array.from(el.querySelectorAll('[data-map-legend-state], [data-map-legend-item], [aria-label="Close the Map tab"]')).map(p => p.getBoundingClientRect())
        return {
            overflow: el.scrollWidth - el.clientWidth,
            inside: parts.every(p => p.left >= box.left - 0.5 && p.right <= box.right + 0.5 && p.top >= box.top - 0.5 && p.bottom <= box.bottom + 0.5)
        }
    })
    expect(fit.overflow).toBeLessThanOrEqual(0)
    expect(fit.inside).toBe(true)
    // the close button sits beside the legend, at its right — never on a row of its own (900 did that at first)
    const close = (await page.locator('[aria-label="Close the Map tab"]').boundingBox())!
    const legend = (await page.locator('[data-map-legend]').boundingBox())!
    const middle = close.y + close.height / 2
    expect(middle).toBeGreaterThanOrEqual(legend.y)
    expect(middle).toBeLessThanOrEqual(legend.y + legend.height)
    expect(close.x).toBeGreaterThanOrEqual(legend.x + legend.width)
}

test('T315 the Map legend shows the pills\' colours (fb-1204b ec7cf50b)', async () => {
    test.setTimeout(120_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t315-'))
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w-t315', name: 'T315', path: project, sessions: [
            { id: 't315-lead', name: 'T315 lead' },
            { id: 't315-kid', name: 'T315 kid' }
        ] }],
        {
            settings: { showSessionStatus: false },
            config: { sessionRelations: [{ from: 't315-lead', to: 't315-kid', kind: 'opened', at: 1 }] },
            env: { CLIMANAGER_HOME: path.join(home, 'clim') }
        }
    )
    const { app, page } = ctx
    await resizeMainWindow(app, 1280, 800)
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(1280)
    await page.locator('[data-session-item="t315-lead"]').first().click()
    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="map"]').click()
    await expect(page.locator('[data-map-page]')).toHaveAttribute('data-active', 'true')
    await expect(page.locator('[data-map-node="t315-kid"]')).toBeVisible({ timeout: 15_000 })

    if (SHOTS) {
        fs.mkdirSync(SHOTS, { recursive: true })
        await page.locator('[data-map-toolbar]').screenshot({ path: path.join(SHOTS, `${LABEL}-legend.png`) })
    }
    const states = page.locator('[data-map-legend-state]')
    await expect(states).toHaveCount(5)
    expect(await states.evaluateAll(els => els.map(el => el.getAttribute('data-map-legend-state')))).toEqual(['waiting', 'error', 'done', 'working', 'idle'])
    expect(await states.evaluateAll(els => els.map(el => el.textContent))).toEqual(['waiting', 'error', 'done', 'working', 'idle'])
    for (const state of ['waiting', 'error', 'done', 'working', 'idle'] as const) {
        const item = page.locator(`[data-map-legend-state="${state}"]`)
        await expect(item).toHaveAttribute('title', BOARD_STATE_LABELS[state])
        const dot = item.locator('span').first()
        expect(await dot.evaluate(el => getComputedStyle(el).backgroundColor)).toBe(hexToRgb(BOARD_STATE_COLOURS[state]))
        const box = (await dot.boundingBox())!
        expect(box.width).toBeLessThanOrEqual(8)
    }
    // the pill's own dot is the same colour the legend names
    const pillDot = await page.locator('[data-map-node="t315-kid"]').evaluate(el => ({
        state: el.getAttribute('data-map-state') as keyof typeof BOARD_STATE_COLOURS,
        colour: getComputedStyle(el.querySelector('span')!).backgroundColor
    }))
    expect(pillDot.colour).toBe(hexToRgb(BOARD_STATE_COLOURS[pillDot.state]))
    // the line kinds are as they were
    expect(await page.locator('[data-map-legend-item]').evaluateAll(els => els.map(el => el.getAttribute('data-map-legend-item')))).toEqual(['opened', 'hand', 'aside'])
    await legendFits(page)
    await shot(page, '1280')

    // 900 with the sidebar open: still inside the toolbar (the row wraps, the legend does not spill)
    await resizeMainWindow(app, 900, 800)
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(900)
    await expect(states.first()).toBeVisible()
    await shot(page, '900')
    await legendFits(page)

    // under 700px the legend hides, as before
    await resizeMainWindow(app, 690, 800)
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(690)
    await expect(page.locator('[data-map-legend]')).toBeHidden()
})
