import { test, expect, Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, LaunchResult } from './helpers'

/**
 * T461 — the Map toolbar's one row has one height (fb-1212 b6bad360 「한줄인데, 높이가 다름」): the All | Around segment,
 * the List | Map segment, the Focus chip and the find box are all 28px tall and share a centre line.
 * `T461_SHOTS=<dir>` leaves `<T461_LABEL>-toolbar.png`.
 *
 * Fails on origin/main: the Focus chip is 24px beside the 28px segment and find box.
 */

const SHOTS = process.env.T461_SHOTS
const LABEL = process.env.T461_LABEL ?? 'after'
const LEAD = 't461-lead'
const WORKER = 't461-worker'

let ctx: LaunchResult | null = null

test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
})

const map = (page: Page) => page.locator('[data-map-page][data-active="true"]')

async function boxes(page: Page, selectors: string[]): Promise<{ selector: string; height: number; centre: number }[]> {
    const out: { selector: string; height: number; centre: number }[] = []
    for (const selector of selectors) {
        const box = await map(page).locator(selector).first().boundingBox()
        expect(box, selector).not.toBeNull()
        out.push({ selector, height: Math.round(box!.height * 10) / 10, centre: box!.y + box!.height / 2 })
    }
    return out
}

test('T461 the scope and view segments, the Focus chip and the find box are 28px tall on one line', async () => {
    ctx = await launchAppWithWorkspaces(
        [{ id: 'ws-t461', name: 'T461', path: fs.mkdtempSync(path.join(os.tmpdir(), 't461-')), sessions: [{ id: LEAD, name: '팀장' }, { id: WORKER, name: '작업' }] }],
        { settings: { showHomeWorkspace: false, showSessionStatus: false }, config: { sessionRelations: [{ from: LEAD, to: WORKER, kind: 'opened', at: 1 }] } }
    )
    const { page } = ctx
    await page.locator(`[data-session-item="${LEAD}"]`).first().click()
    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="map"]').click()
    await expect(map(page)).toBeVisible()
    await expect(map(page).locator(`[data-map-node="${LEAD}"]`)).toBeVisible({ timeout: 15_000 })

    const all = await boxes(page, ['[data-map-scope]', '[data-map-focus] button', '[data-map-find]'])
    for (const row of all) expect(row.height, `${row.selector} height`).toBe(28)
    for (const row of all) expect(Math.abs(row.centre - all[0].centre), `${row.selector} centre`).toBeLessThanOrEqual(1)
    if (SHOTS) {
        fs.mkdirSync(SHOTS, { recursive: true })
        await map(page).locator('[data-map-toolbar]').screenshot({ path: path.join(SHOTS, `${LABEL}-toolbar.png`) })
    }

    await map(page).locator('[data-map-scope]').getByText('Around').click()
    await expect(map(page).locator('[data-map-view]')).toBeVisible()
    const around = await boxes(page, ['[data-map-scope]', '[data-map-view]'])
    for (const row of around) expect(row.height, `${row.selector} height (Around)`).toBe(28)
    const pills = await boxes(page, ['[data-map-scope-all]', '[data-map-scope-around]', '[data-map-view-option="list"]'])
    for (const row of pills) expect(row.height, `${row.selector} pill height`).toBe(pills[0].height)
})
