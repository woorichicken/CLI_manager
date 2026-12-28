import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { LaunchResult, closeApp, launchAppWithWorkspaces, resizeMainWindow } from './helpers'

/**
 * T361 — fb-1205b 6df972f9: ⌘+Click on a Map pill or Board card goes straight to that session
 * (without opening the peek panel and without the 260ms double-click wait on Map).
 * Hints in the Map status bar, Map hover card, and Board card tooltip mention "⌘ Click".
 */

const SHOTS = process.env.FB1205B_SHOTS
const LABEL = process.env.FB1205B_LABEL ?? 'after'

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.screenshot({ path: path.join(SHOTS, `${name}-${LABEL}.png`) })
}

async function openMap(page: Page): Promise<void> {
    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="map"]').click()
    await expect(page.locator('[data-map-page]')).toHaveAttribute('data-active', 'true')
}

async function openBoard(page: Page): Promise<void> {
    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="board"]').click()
    await expect(page.locator('[data-board-page]')).toHaveAttribute('data-active', 'true')
    await expect(page.locator('[data-board-loading]')).toHaveCount(0, { timeout: 15_000 })
}

test.describe('T361 Cmd+Click goes straight to session on Map and Board', () => {
    let ctx: LaunchResult | undefined
    let dir: string

    test.beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t361-'))
    })
    test.afterEach(async () => {
        if (ctx) await closeApp(ctx)
        ctx = undefined
        fs.rmSync(dir, { recursive: true, force: true })
    })

    test('6df972f9: ⌘+Click opens session immediately on Map pill and Board card; hints document ⌘ Click', async () => {
        test.setTimeout(120_000)
        ctx = await launchAppWithWorkspaces(
            [{
                id: 'ws-361',
                name: 'T361WS',
                path: dir,
                sessions: [
                    { id: 's-361-a', name: 'Alpha lead', role: 'lead' },
                    { id: 's-361-b', name: 'Bravo worker', role: 'work' }
                ]
            }],
            {
                workView: 'list',
                settings: { showBots: false, showSessionStatus: false },
                config: {
                    sessionRelations: [
                        { from: 's-361-a', to: 's-361-b', kind: 'opened', at: 1700000000000 }
                    ]
                }
            }
        )
        const { page, app } = ctx
        await resizeMainWindow(app, 1200, 800)
        await page.locator('[data-session-item="s-361-a"]').first().click()
        await expect(page.locator('[data-crumb="session"]:visible')).toHaveText('Alpha lead')

        // --- Map tab: hover card & status bar hints ---------------------------------------------
        await openMap(page)
        const pillB = page.locator('[data-map-node="s-361-b"]')
        await expect(pillB).toBeVisible()
        await pillB.hover()
        await expect(page.locator('[data-map-card]')).toBeVisible()
        await shot(page, '6df972f9')

        await expect(page.locator('[data-map-status]')).toContainText('⌘ Click')
        await expect(page.locator('[data-map-card-hints]')).toContainText('⌘ Click')
        await expect(page.locator('[data-map-card-hints]')).toContainText('Go to session')

        // --- Map tab: ⌘+Click goes straight to Bravo without 260ms wait or peek panel ----------
        const t0 = Date.now()
        await pillB.click({ modifiers: ['Meta'] })
        await expect(page.locator('[data-map-page]')).not.toHaveAttribute('data-active', 'true', { timeout: 220 })
        const elapsed = Date.now() - t0
        expect(elapsed, '⌘+Click must not wait 260ms for double-click').toBeLessThan(250)
        await expect(page.locator('[data-crumb="session"]:visible')).toHaveText('Bravo worker')
        await expect(page.locator('[data-session-peek]')).toHaveCount(0)

        // Plain click on Map still opens peek panel
        await openMap(page)
        await page.locator('[data-map-node="s-361-a"]').click()
        await expect(page.locator('[data-session-peek]')).toBeVisible({ timeout: 5_000 })
        // ⌘+Click while peek is open closes peek and goes straight to Bravo
        await page.locator('[data-map-node="s-361-b"]').click({ modifiers: ['Meta'] })
        await expect(page.locator('[data-map-page]')).not.toHaveAttribute('data-active', 'true', { timeout: 220 })
        await expect(page.locator('[data-crumb="session"]:visible')).toHaveText('Bravo worker')
        await expect(page.locator('[data-session-peek]')).toHaveCount(0)

        // --- Board tab: ⌘+Click on card and lead row goes straight to session ---------------
        await openBoard(page)
        await page.locator('[data-board-menu="group"]').click()
        await page.locator('[data-board-menu-list="group"] [data-board-menu-item="status"]').click()
        const cardB = page.locator('[data-board-card="s-361-b"]')
        await expect(cardB).toBeVisible()
        await expect(cardB).toHaveAttribute('title', /⌘ Click/)

        // ⌘+Click lead row Alpha -> goes straight to Alpha
        const groupByLead = async (): Promise<void> => {
            await page.locator('[data-board-menu="group"]').click()
            await page.locator('[data-board-menu-list="group"] [data-board-menu-item="lead"]').click()
        }
        await groupByLead()
        const laneHeadA = page.locator('[data-work-lead="s-361-a"]')
        await expect(laneHeadA).toBeVisible()
        await expect(laneHeadA).toHaveAttribute('title', /⌘ Click/)
        await laneHeadA.click({ modifiers: ['Meta'] })
        await expect(page.locator('[data-board-page]')).not.toHaveAttribute('data-active', 'true')
        await expect(page.locator('[data-crumb="session"]:visible')).toHaveText('Alpha lead')
        await expect(page.locator('[data-session-peek]')).toHaveCount(0)

        // Re-open Board, ⌘+Click card Bravo -> goes straight to Bravo
        await openBoard(page)
        await page.locator('[data-board-menu="group"]').click()
        await page.locator('[data-board-menu-list="group"] [data-board-menu-item="status"]').click()
        await cardB.click({ modifiers: ['Meta'] })
        await expect(page.locator('[data-board-page]')).not.toHaveAttribute('data-active', 'true')
        await expect(page.locator('[data-crumb="session"]:visible')).toHaveText('Bravo worker')
        await expect(page.locator('[data-session-peek]')).toHaveCount(0)

        // Re-open Board, plain click card Alpha still opens peek panel
        await openBoard(page)
        await groupByLead()
        await page.locator('[data-work-lead="s-361-a"]').click()
        await expect(page.locator('[data-session-peek]')).toBeVisible({ timeout: 5_000 })
    })
})
