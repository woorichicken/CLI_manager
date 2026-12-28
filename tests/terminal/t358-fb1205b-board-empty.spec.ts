import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { LaunchResult, closeApp, launchAppWithWorkspaces, resizeMainWindow } from './helpers'

/**
 * T358 — fb-1205b a9c40760: Board with 0 sessions and no active filters says "No sessions yet."
 * (matching Map and sidebar), while an active filter leaving 0 sessions still says "No sessions match.".
 */

const SHOTS = process.env.FB1205B_SHOTS
const LABEL = process.env.FB1205B_LABEL ?? 'after'

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.screenshot({ path: path.join(SHOTS, `${name}-${LABEL}.png`) })
}

async function openBoard(page: Page): Promise<void> {
    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="board"]').click()
    await expect(page.locator('[data-board-page]')).toHaveAttribute('data-active', 'true')
    await expect(page.locator('[data-board-loading]')).toHaveCount(0, { timeout: 15_000 })
}

test.describe('T358 Board empty wording without filters', () => {
    let ctx: LaunchResult | undefined
    let dir: string

    test.beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t358-'))
    })
    test.afterEach(async () => {
        if (ctx) await closeApp(ctx)
        ctx = undefined
        fs.rmSync(dir, { recursive: true, force: true })
    })

    test('a9c40760: 0 sessions with no filter says "No sessions yet." in Lead and Status groups; filter on says "No sessions match."', async () => {
        test.setTimeout(90_000)
        ctx = await launchAppWithWorkspaces(
            [{ id: 'ws-358', name: 'T358 Empty', path: dir, sessions: [] }],
            { noTerminals: true, workView: 'list', settings: { showBots: false, showSessionStatus: false, showHomeWorkspace: false } }
        )
        const { page, app } = ctx
        await resizeMainWindow(app, 1200, 800)
        await openBoard(page)

        // Lead group (default) with no filters
        await shot(page, 'a9c40760')
        await expect(page.locator('[data-board-empty]')).toHaveText('No sessions yet.')

        // Status group with no filters
        await page.locator('[data-board-menu="group"]').click()
        await page.locator('[data-board-menu-list="group"] [data-board-menu-item="status"]').click()
        await expect(page.locator('[data-board-empty]')).toHaveText('No sessions yet.')

        // Turn on a filter -> "No sessions match."
        await page.locator('[data-board-menu="filter"]').click()
        await page.locator('[data-board-menu-list="filter"] [data-board-menu-item="role:talk"]').click()
        await page.keyboard.press('Escape')
        await expect(page.locator('[data-board-empty]')).toHaveText('No sessions match.')

        // Back to Lead group with filter still on -> "No sessions match."
        await page.locator('[data-board-menu="group"]').click()
        await page.locator('[data-board-menu-list="group"] [data-board-menu-item="lead"]').click()
        await expect(page.locator('[data-board-empty]')).toHaveText('No sessions match.')

        // Clear filter -> back to "No sessions yet."
        await page.locator('[data-board-menu="filter"]').click()
        await page.locator('[data-board-menu-list="filter"] [data-board-menu-item="role:talk"]').click()
        await page.keyboard.press('Escape')
        await expect(page.locator('[data-board-empty]')).toHaveText('No sessions yet.')
    })
})
