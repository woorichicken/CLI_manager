import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, LaunchResult } from './helpers'

/**
 * T286 — QA 12-03 45c5863b: a Board filter that leaves no session says «No sessions match.» in the Status group too.
 *
 * The Lead group always did; the Status group drew four empty columns with 0 counts and no word — it looks like the
 * Board has not loaded. Taking the filter off brings the columns back.
 */

let ctx: LaunchResult | null = null

test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
})

async function openBoard(page: Page): Promise<void> {
    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="board"]').click()
    await expect(page.locator('[data-board-page]')).toHaveAttribute('data-active', 'true')
    await expect(page.locator('[data-board-loading]')).toHaveCount(0, { timeout: 15_000 })
}

test('T286 45c5863b: an empty filter result says «No sessions match.» in the Status group as in the Lead group', async () => {
    test.setTimeout(120_000)
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w-t286', name: 'T286 board', path: fs.mkdtempSync(path.join(os.tmpdir(), 't286-board-')), sessions: [
            { id: 's-one', name: 'T286 one', cliToolName: 'claude', role: 'work' },
            { id: 's-two', name: 'T286 two', role: 'lead' }
        ] }],
        { workView: 'list', settings: { showBots: false, showSessionStatus: false } }
    )
    const { page } = ctx
    await openBoard(page)
    const board = page.locator('[data-board-page]')
    await page.locator('[data-board-menu="group"]').click()
    await page.locator('[data-board-menu-list="group"] [data-board-menu-item="status"]').click()
    await expect(board).toHaveAttribute('data-board-group', 'status')
    await expect(page.locator('[data-board-column]')).toHaveCount(1)
    await expect(page.locator('[data-board-empty]')).toHaveCount(0)

    // nobody has the Talk role
    await page.locator('[data-board-menu="filter"]').click()
    await page.locator('[data-board-menu-list="filter"] [data-board-menu-item="role:talk"]').click()
    await page.keyboard.press('Escape')
    await expect(page.locator('[data-board-card]')).toHaveCount(0)
    await expect(page.locator('[data-board-empty]')).toHaveText('No sessions match.')

    // the Lead group says the same — one wording for both
    await page.locator('[data-board-menu="group"]').click()
    await page.locator('[data-board-menu-list="group"] [data-board-menu-item="lead"]').click()
    await expect(page.locator('[data-board-empty]')).toHaveText('No sessions match.')

    // take the filter off in the Status group: the columns are back
    await page.locator('[data-board-menu="group"]').click()
    await page.locator('[data-board-menu-list="group"] [data-board-menu-item="status"]').click()
    await page.locator('[data-board-menu="filter"]').click()
    await page.locator('[data-board-menu-list="filter"] [data-board-menu-item="role:talk"]').click()
    await page.keyboard.press('Escape')
    await expect(page.locator('[data-board-empty]')).toHaveCount(0)
    await expect(page.locator('[data-board-column]')).toHaveCount(1)
    await expect(page.locator('[data-board-card]')).not.toHaveCount(0)
})
