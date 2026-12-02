import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { activateSession, closeApp, launchAppWithWorkspaces, openMapAround, resizeMainWindow, type LaunchResult } from './helpers'
import type { SessionRelation } from '../../src/shared/types'

/**
 * T235 — the session header has no Related button (decision 0017, the person on 2026-12-02: «헤더에 related 가
 * 없어지는거 아니야? 옆에, view 에 tab으로 남고»). The way in is ⌘⇧L and the sidebar's View ▾ › Map → with Around ▾.
 *
 * - No Related button in the main header, in a split pane header (wide and compact) or in the grid window.
 * - Settings › Sidebar › Header buttons has no Related switch.
 * - A store saved before, with `hiddenHeaderButtons: ['related']`, starts; the other buttons are there and ⌘⇧L opens
 *   Map › Around this session › List; pressed again, back to the session.
 * - View ▾ › Map → and Around ▾ reach the same list with no keyboard.
 *
 * Judged in the DOM. T235_SHOTS=<dir> + T235_LABEL save the header at 1280 and 900, the list ⌘⇧L opens, and a split.
 */

const LEAD = 't235-lead-4000-8000-000000000001'
const WORKER = 't235-work-4000-8000-000000000002'
const OTHER = 't235-othr-4000-8000-000000000003'
const LEAD_NAME = 'T235 lead'
const WORKER_NAME = 'T235 worker'
const OTHER_NAME = 'T235 other'
const RELATIONS: SessionRelation[] = [{ from: LEAD, to: WORKER, kind: 'opened', at: 1 }]
const LABEL = process.env.T235_LABEL ?? 'after'
const HEADER = 'div.flex-1.glass-panel > div.draggable:not([data-testid="session-tab-bar"])'

let ctx: LaunchResult | undefined
const temps: string[] = []

test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = undefined
    for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

async function launch(settings: Record<string, unknown> = {}): Promise<LaunchResult> {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t235-ws-'))
    temps.push(folder)
    return launchAppWithWorkspaces(
        [{
            id: 'ws-t235', name: 'T235 project', path: folder, sessions: [
                { id: LEAD, name: LEAD_NAME },
                { id: WORKER, name: WORKER_NAME },
                { id: OTHER, name: OTHER_NAME }
            ]
        }],
        { settings: { showHomeWorkspace: false, ...settings }, config: { sessionRelations: RELATIONS } }
    )
}

async function shot(page: Page, name: string, clip?: { x: number; y: number; width: number; height: number }): Promise<void> {
    const dir = process.env.T235_SHOTS
    if (!dir) return
    fs.mkdirSync(dir, { recursive: true })
    await page.waitForTimeout(500)
    await page.screenshot({ path: path.join(dir, `${name}-${LABEL}.png`), ...(clip ? { clip } : {}) })
}

test('T235 no Related button in the main header, a split pane header or the grid window', async () => {
    test.setTimeout(150_000)
    ctx = await launch()
    const { app, page } = ctx
    await resizeMainWindow(app, 1280, 800)
    await activateSession(page, LEAD_NAME)
    // the header is drawn (its other buttons are there), so «no Related» is not an empty header
    await expect(page.locator(`${HEADER} button[title^="Search Files"]`)).toBeVisible({ timeout: 15_000 })
    await shot(page, 'header-1280', { x: 0, y: 0, width: 1280, height: 120 })
    await expect(page.locator('[data-related-button]'), 'main header (1280)').toHaveCount(0)
    await resizeMainWindow(app, 900, 800)
    await expect(page.locator(`${HEADER} button[title^="Search Files"]`)).toBeVisible()
    await shot(page, 'header-900', { x: 0, y: 0, width: 900, height: 120 })
    await expect(page.locator('[data-related-button]'), 'main header (900)').toHaveCount(0)
    // nothing on the right is pushed out of the row
    const row = await page.locator(HEADER).evaluate(el => ({ client: el.clientWidth, scroll: el.scrollWidth }))
    expect(row.scroll, 'header row overflows at 900').toBeLessThanOrEqual(row.client)
    // 390: the row is tight there anyway (found-defects 「390 헤더」) — only that no Related comes back
    await resizeMainWindow(app, 390, 800)
    await page.locator('button[title^="Close Sidebar"]').first().click()
    await shot(page, 'header-390', { x: 0, y: 0, width: 390, height: 120 })
    await expect(page.locator('[data-related-button]'), 'main header (390)').toHaveCount(0)
    await page.locator('button[title^="Open Sidebar"]').first().click()
    await resizeMainWindow(app, 1280, 800)

    // Split view, opened from the Map's list (Around lead · List · Open side by side)
    await openMapAround(page, LEAD)
    const list = page.locator('[data-map-page] [data-related-list]')
    await list.locator(`[data-related-select="${WORKER}"]`).check()
    await list.locator('[data-related-open-split]').click()
    await expect.poll(() => page.locator('[data-terminal-slot]').evaluateAll(els => els.map(el => el.getAttribute('data-terminal-slot'))))
        .toEqual([LEAD, WORKER])
    for (const id of [LEAD, WORKER]) {
        await expect(page.locator(`[data-pane-header="${id}"] button[title="Search Files"]`)).toBeVisible()
    }
    await expect(page.locator('[data-pane-header="' + LEAD + '"]')).toHaveAttribute('data-pane-wide', 'false')
    await shot(page, 'split-compact-1280', { x: 0, y: 0, width: 1280, height: 140 })
    await expect(page.locator('[data-pane-header] [data-related-button]'), 'compact pane headers').toHaveCount(0)
    await page.setViewportSize({ width: 1800, height: 900 })
    await expect(page.locator(`[data-pane-header="${LEAD}"]`)).toHaveAttribute('data-pane-wide', 'true')
    await expect(page.locator('[data-pane-header] [data-related-button]'), 'wide pane headers').toHaveCount(0)
    await page.setViewportSize({ width: 1280, height: 800 })

    // The grid window (it never had one — this keeps it so)
    const gridOpened = app.waitForEvent('window', { timeout: 30_000 })
    await page.evaluate((ids) => (window as unknown as { api: { openFullscreenTerminal: (ids: string[]) => Promise<boolean> } })
        .api.openFullscreenTerminal(ids), [LEAD, WORKER])
    const grid = await gridOpened
    await expect(grid.locator('[data-pane-header]')).toHaveCount(2, { timeout: 30_000 })
    await shot(grid, 'grid-window')
    await expect(grid.locator('[data-related-button]'), 'grid window').toHaveCount(0)
    await grid.close()
    expect(ctx.pageErrors).toEqual([])
})

test('T235 a store with hiddenHeaderButtons ["related"] starts; no Related switch; ⌘⇧L and View ▾ › Map reach the list', async () => {
    test.setTimeout(120_000)
    ctx = await launch({ hiddenHeaderButtons: ['related', 'loop'] })
    const { app, page } = ctx
    await resizeMainWindow(app, 1280, 800)
    await activateSession(page, LEAD_NAME)
    await expect(page.locator(`${HEADER} button[title^="Search Files"]`)).toBeVisible({ timeout: 15_000 })
    // the other value in the same list still applies
    await expect(page.locator(`${HEADER} button[title="Open Loop Dashboard"]`)).toHaveCount(0)

    // ⌘⇧L: Map › Around the session on screen › List; again → back to the session
    const map = page.locator('[data-map-page][data-active="true"]')
    await page.keyboard.press('Meta+Shift+L')
    await expect(map).toHaveAttribute('data-map-around', LEAD, { timeout: 10_000 })
    await expect(map.locator('[data-map-view-option="list"]')).toHaveAttribute('aria-pressed', 'true')
    await expect(map.locator(`[data-related-list] [data-related-row="${WORKER}"]`)).toBeVisible()
    await shot(page, 'around-list-1280')
    await page.keyboard.press('Meta+Shift+L')
    await expect(map).toHaveCount(0)
    await expect(page.locator(`[data-session-id="${LEAD}"]:has(.xterm)`)).toBeVisible()

    // Settings › Sidebar › Header buttons: no Related switch; saving keeps the app up
    await page.locator('button[title^="Settings"]').first().click()
    await page.getByTestId('settings-category-sidebar').click()
    const card = page.getByTestId('settings-header-buttons')
    await card.scrollIntoViewIfNeeded()
    await expect(card.locator('[data-header-button="searchFiles"]')).toBeVisible()
    if (process.env.T235_SHOTS) await card.screenshot({ path: path.join(process.env.T235_SHOTS, `settings-header-buttons-${LABEL}.png`) })
    await expect(card.locator('[data-header-button="related"]')).toHaveCount(0)
    await expect(card.getByText('Related', { exact: true })).toHaveCount(0)
    // the card's own words no longer offer «Related ⌘⇧L» as a hidden button's shortcut
    expect(await card.innerText()).not.toContain('(Related')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(card).toBeHidden()

    // No keyboard: View ▾ › Map → then Around ▾ › the worker
    await openMapAround(page, WORKER, 'menu')
    await expect(map).toHaveAttribute('data-map-around', WORKER)
    await shot(page, 'menu-around-worker-1280')
    await expect(map.locator(`[data-related-list] [data-related-row="${LEAD}"]`)).toBeVisible()
    expect(ctx.pageErrors).toEqual([])
})
