import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { chooseSidebarView, closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'

/**
 * T283 — QA 2026-12-03 (Lasso 893820ca): the Map's hover card is drawn at its own size whatever the Map's zoom.
 *
 * The card sat inside the layer the zoom scales, so it grew with it: 264px at 100%, 528px at 200%, cut off by the
 * canvas at 300%, and unreadable at 50%. It is placed by the zoomed pill now and drawn at 264px: the zoom moves where
 * it opens, not how large its words are. It stays inside the canvas — opened to the pill's left when the right is short,
 * upward when the bottom is — at every zoom from 50% to 300%.
 *
 * Fails on the code before this change (the card is 132px at 50%, 528px at 200%, and 792px at 300% — past the canvas).
 * T271 (zoom) and T275 (peek) cover the neighbouring behaviour.
 */

const CARD_WIDTH = 264
let ctx: LaunchResult | null = null
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
})

const zoomOf = async (page: Page): Promise<number> => Number(await page.locator('[data-map-page] [data-map-canvas]').getAttribute('data-map-zoom'))

async function zoomTo(page: Page, target: number): Promise<void> {
    for (let i = 0; i < 30 && Math.abs((await zoomOf(page)) - target) > 0.001; i++) {
        const button = page.locator((await zoomOf(page)) < target ? '[data-map-zoom-in]' : '[data-map-zoom-out]')
        await button.click()
        await page.waitForTimeout(120)
    }
    expect(await zoomOf(page)).toBeCloseTo(target, 3)
}

test('T283 the Map hover card keeps its size at every zoom and stays inside the canvas', async () => {
    test.setTimeout(150_000)
    ctx = await launchAppWithWorkspaces(
        [{
            id: 'w-t283',
            name: 'T283 map',
            path: fs.mkdtempSync(path.join(os.tmpdir(), 't283-')),
            sessions: [{ id: 'k-parent', name: 'Parent' }, { id: 'k-a', name: 'Child a' }, { id: 'k-b', name: 'Child b' }]
        }],
        {
            settings: { showHomeWorkspace: false, showSessionStatus: false },
            config: { sessionRelations: [{ from: 'k-parent', to: 'k-a', kind: 'opened', at: 1 }, { from: 'k-parent', to: 'k-b', kind: 'opened', at: 2 }] }
        }
    )
    const { page } = ctx
    await chooseSidebarView(page, 'tree')
    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="map"]').click()
    await expect(page.locator('[data-map-page]')).toHaveAttribute('data-active', 'true')
    await expect(page.locator('[data-map-page] [data-map-node]')).toHaveCount(3)

    const seen: string[] = []
    for (const zoom of [0.5, 1, 1.25, 2, 3]) {
        await zoomTo(page, zoom)
        // k-b is the lowest pill: its card opens upward and ends at the pill's bottom
        for (const id of ['k-parent', 'k-a', 'k-b']) {
            await page.mouse.move(5, 5)
            await page.locator(`[data-map-page] [data-map-node="${id}"]`).scrollIntoViewIfNeeded()
            await page.locator(`[data-map-page] [data-map-node="${id}"]`).hover()
            const card = page.locator('[data-map-page] [data-map-card]')
            await expect(card).toBeVisible()
            await page.waitForTimeout(150)
            const box = (await card.boundingBox())!
            const canvas = (await page.locator('[data-map-page] [data-map-canvas]').boundingBox())!
            seen.push(`${zoom}×${id}: card ${Math.round(box.width)}×${Math.round(box.height)}`)
            expect(Math.round(box.width), `card width at ${zoom * 100}%`).toBe(CARD_WIDTH)
            expect(box.height, `card height at ${zoom * 100}% — the same words, the same size`).toBeLessThan(200)
            // inside the canvas: its left, right and top edges (the bottom opens upward when it is short)
            expect(box.x, `card left at ${zoom * 100}%`).toBeGreaterThanOrEqual(canvas.x - 1)
            expect(box.x + box.width, `card right at ${zoom * 100}%`).toBeLessThanOrEqual(canvas.x + canvas.width + 1)
            expect(box.y, `card top at ${zoom * 100}%`).toBeGreaterThanOrEqual(canvas.y - 1)
            expect(box.y + box.height, `card bottom at ${zoom * 100}%`).toBeLessThanOrEqual(canvas.y + canvas.height + 1)
        }
    }
    test.info().annotations.push({ type: 'cards', description: seen.join(' | ') })
    expect(ctx.pageErrors).toEqual([])
})
