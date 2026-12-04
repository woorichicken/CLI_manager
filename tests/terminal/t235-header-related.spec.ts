import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { activateSession, closeApp, launchAppWithWorkspaces, openMapAround, resizeMainWindow, type LaunchResult } from './helpers'
import type { SessionRelation } from '../../src/shared/types'

/**
 * T235 — the main header's Related button, one icon (decision 0017, back on 2026-12-04 — the person: «related 다시
 * 추가하고 + 설정에서 끄고 킬수 있게끔 + 아이콘 하나였으면 좋겠음»; from 2026-12-02 to 12-04 the header had none).
 *
 * - The main header has one `[data-related-button]`: no words, 28px, tooltip «Related (⌘⇧L)» and a second line.
 *   Pressed → Map › Around this session › List (the button shows pressed); pressed again → back to the session.
 * - Split view: no Related button in a pane header (wide or compact); the main header keeps one, for the active
 *   pane — moving to the other pane moves it. The grid window has none.
 * - Settings › Sidebar › Header buttons has a Related switch, on. Off + Save → gone from the header, config.json
 *   `hiddenHeaderButtons` has 'related', ⌘⇧L still opens the Map around the session.
 * - A store saved with `hiddenHeaderButtons: ['related', 'loop']` (turned off before 2026-12-02) starts with both off.
 * - View ▾ › Map → and Around ▾ reach the same list with no keyboard.
 *
 * Judged in the DOM. T235_SHOTS=<dir> + T235_LABEL save the header at 1280 and 390, the list it opens, a split and
 * the settings card.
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
const TOOLTIP = /^Related \((⌘⇧L|Ctrl\+Shift\+L)\)\n\S/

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

const readSettings = (dir: string): { hiddenHeaderButtons?: string[] } =>
    (JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')) as { settings: { hiddenHeaderButtons?: string[] } }).settings

test('T235 one Related icon in the main header opens Map › Around › List and goes back; none in pane headers or the grid', async () => {
    test.setTimeout(150_000)
    ctx = await launch()
    const { app, page } = ctx
    await resizeMainWindow(app, 1280, 800)
    await activateSession(page, LEAD_NAME)
    await expect(page.locator(`${HEADER} button[title^="Search Files"]`)).toBeVisible({ timeout: 15_000 })
    await shot(page, 'header-1280', { x: 0, y: 0, width: 1280, height: 120 })

    // one icon: no words, the header's 28px, its name and ⌘⇧L in the tooltip
    const button = page.locator(`${HEADER} [data-related-button]`)
    await expect(button, 'main header (1280)').toHaveCount(1)
    await expect(button).toHaveAttribute('data-related-button', LEAD)
    expect((await button.innerText()).trim(), 'no words').toBe('')
    await expect(button.locator('svg')).toHaveCount(1)
    expect(await button.getAttribute('title')).toMatch(TOOLTIP)
    await expect(button).toHaveAttribute('aria-label', 'Related')
    expect((await button.boundingBox())!.height).toBe(28)
    await expect(button).toHaveAttribute('aria-pressed', 'false')

    // pressed → the Map around this session, as a list; pressed again → back to the session
    const map = page.locator('[data-map-page][data-active="true"]')
    await button.click()
    await expect(map).toHaveAttribute('data-map-around', LEAD, { timeout: 10_000 })
    await expect(map.locator('[data-map-view-option="list"]')).toHaveAttribute('aria-pressed', 'true')
    await expect(map.locator(`[data-related-list] [data-related-row="${WORKER}"]`)).toBeVisible()
    await expect(button).toHaveAttribute('aria-pressed', 'true')
    await shot(page, 'around-list-1280')
    await button.click()
    await expect(map).toHaveCount(0)
    await expect(page.locator(`[data-session-id="${LEAD}"]:has(.xterm)`)).toBeVisible()
    await expect(button).toHaveAttribute('aria-pressed', 'false')

    // 900: the row still fits
    await resizeMainWindow(app, 900, 800)
    await expect(button).toBeVisible()
    const row = await page.locator(HEADER).evaluate(el => ({ client: el.clientWidth, scroll: el.scrollWidth }))
    expect(row.scroll, 'header row overflows at 900').toBeLessThanOrEqual(row.client)
    // 390, sidebar closed: the row is full there — the icon steps aside so Settings stays in the window
    await resizeMainWindow(app, 390, 800)
    await page.locator('button[title^="Close Sidebar"]').first().click()
    await shot(page, 'header-390', { x: 0, y: 0, width: 390, height: 120 })
    await expect(button, 'main header (390)').toBeHidden()
    const gear = (await page.locator(`${HEADER} button[title^="Settings"]`).boundingBox())!
    expect(gear.x + gear.width, 'Settings inside the window at 390').toBeLessThanOrEqual(390)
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
    await expect(page.locator('[data-pane-header] [data-related-button]'), 'compact pane headers').toHaveCount(0)
    // the main header keeps one, for the active pane
    await expect(button, 'main header in split view').toHaveCount(1)
    const active = await button.getAttribute('data-related-button')
    expect([LEAD, WORKER]).toContain(active)
    await shot(page, 'split-compact-1280', { x: 0, y: 0, width: 1280, height: 140 })
    await button.click()
    await expect(map).toHaveAttribute('data-map-around', active!, { timeout: 10_000 })
    await button.click()
    await expect(map).toHaveCount(0)
    // the other pane: the button follows it
    const other = active === LEAD ? WORKER : LEAD
    await page.keyboard.press('Meta+Backquote')
    await expect(button).toHaveAttribute('data-related-button', other)
    await button.click()
    await expect(map).toHaveAttribute('data-map-around', other, { timeout: 10_000 })
    await button.click()
    await expect(map).toHaveCount(0)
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
    await expect(grid.locator('[data-related-button]'), 'grid window').toHaveCount(0)
    await grid.close()
    expect(ctx.pageErrors).toEqual([])
})

test('T235 Settings › Header buttons › Related off hides the icon, ⌘⇧L still works; View ▾ › Map reaches the list', async () => {
    test.setTimeout(120_000)
    ctx = await launch()
    const { app, page, userDataDir } = ctx
    await resizeMainWindow(app, 1280, 800)
    await activateSession(page, LEAD_NAME)
    const button = page.locator(`${HEADER} [data-related-button]`)
    await expect(button).toHaveCount(1, { timeout: 15_000 })

    await page.locator('button[title^="Settings"]').first().click()
    await page.getByTestId('settings-category-sidebar').click()
    const card = page.getByTestId('settings-header-buttons')
    await card.scrollIntoViewIfNeeded()
    const related = card.locator('[data-header-button="related"]')
    await expect(related).toHaveAttribute('aria-checked', 'true')
    expect(await card.innerText()).toContain('Related ⌘⇧L')
    if (process.env.T235_SHOTS) {
        fs.mkdirSync(process.env.T235_SHOTS, { recursive: true })
        await card.screenshot({ path: path.join(process.env.T235_SHOTS, `settings-header-buttons-${LABEL}.png`) })
    }
    await related.click()
    await expect(related).toHaveAttribute('aria-checked', 'false')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(card).toBeHidden()
    await expect(button, 'off → gone').toHaveCount(0, { timeout: 15_000 })
    await expect(page.locator(`${HEADER} button[title^="Search Files"]`)).toBeVisible()
    await expect.poll(() => readSettings(userDataDir).hiddenHeaderButtons).toEqual(['related'])

    // ⌘⇧L still opens Map › Around the session on screen › List; again → back
    const map = page.locator('[data-map-page][data-active="true"]')
    await page.keyboard.press('Meta+Shift+L')
    await expect(map).toHaveAttribute('data-map-around', LEAD, { timeout: 10_000 })
    await expect(map.locator('[data-map-view-option="list"]')).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.press('Meta+Shift+L')
    await expect(map).toHaveCount(0)

    // No keyboard: View ▾ › Map → then Around ▾ › the worker
    await openMapAround(page, WORKER, 'menu')
    await expect(map).toHaveAttribute('data-map-around', WORKER)
    await expect(map.locator(`[data-related-list] [data-related-row="${LEAD}"]`)).toBeVisible()
    expect(ctx.pageErrors).toEqual([])
})

test('T235 a store with hiddenHeaderButtons ["related", "loop"] (turned off before 2026-12-02) starts with both off', async () => {
    test.setTimeout(90_000)
    ctx = await launch({ hiddenHeaderButtons: ['related', 'loop'] })
    const { app, page } = ctx
    await resizeMainWindow(app, 1280, 800)
    await activateSession(page, LEAD_NAME)
    await expect(page.locator(`${HEADER} button[title^="Search Files"]`)).toBeVisible({ timeout: 15_000 })
    await expect(page.locator(`${HEADER} [data-related-button]`)).toHaveCount(0)
    await expect(page.locator(`${HEADER} button[title="Open Loop Dashboard"]`)).toHaveCount(0)
    await page.locator('button[title^="Settings"]').first().click()
    await page.getByTestId('settings-category-sidebar').click()
    const card = page.getByTestId('settings-header-buttons')
    await card.scrollIntoViewIfNeeded()
    await expect(card.locator('[data-header-button="related"]')).toHaveAttribute('aria-checked', 'false')
    expect(ctx.pageErrors).toEqual([])
})
