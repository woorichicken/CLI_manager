import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { LaunchResult, closeApp, launchAppWithWorkspaces, openLoopTab, resizeMainWindow } from './helpers'

/**
 * T357 — fb-1205b Loop empty tip (5dccfb32) & Autocron form stale save error (6cb4e8d5).
 *
 *  - 5dccfb32: empty Loop tab shows a single Tip box referencing the sidebar's Folders view
 *    (no "main window", no duplicate tip, follows .claude/rules/tip-box-style.md).
 *  - 6cb4e8d5: after a failed Save due to invalid schedule, editing the schedule (or any field)
 *    clears the stale red error message immediately.
 */

const SHOTS = process.env.FB1205B_SHOTS
const LABEL = process.env.FB1205B_LABEL ?? 'after'

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.screenshot({ path: path.join(SHOTS, `${name}-${LABEL}.png`) })
}

test.describe('T357 Loop empty tip & Autocron stale save error', () => {
    let ctx: LaunchResult | undefined
    let dir: string

    test.beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t357-'))
    })
    test.afterEach(async () => {
        if (ctx) await closeApp(ctx)
        ctx = undefined
        fs.rmSync(dir, { recursive: true, force: true })
    })

    test('5dccfb32: empty Loop tab has one Tip mentioning sidebar Folders view and never "main window"', async () => {
        test.setTimeout(90_000)
        ctx = await launchAppWithWorkspaces([
            { id: 'ws-357', name: 'T357WS', path: dir, sessions: [{ id: 's357', name: 'T357 shell' }] }
        ])
        const { page, app } = ctx
        await resizeMainWindow(app, 1200, 800)
        await openLoopTab(page)
        const loopPage = page.locator('[data-loop-page]')
        await expect(loopPage).toHaveAttribute('data-active', 'true')
        await shot(page, '5dccfb32')

        const text = (await loopPage.innerText()).trim()
        expect(text.toLowerCase()).not.toContain('main window')
        expect(text).toContain('sidebar')
        expect(text).toContain('Folders')
        expect(text).toContain('Promote to Loop')

        const tips = loopPage.locator('strong', { hasText: /^Tip:$/ })
        await expect(tips).toHaveCount(1)

        // Tip box style rule: no emoji, standard blue box classes
        const tipBox = tips.first().locator('xpath=ancestor::div[1]')
        await expect(tipBox).toHaveClass(/bg-blue-500\/10/)
        await expect(tipBox).toHaveClass(/border-blue-500\/20/)
        expect(await tipBox.innerText()).not.toContain('💡')
    })

    test('6cb4e8d5: editing a field clears the stale Autocron save error', async () => {
        test.setTimeout(90_000)
        ctx = await launchAppWithWorkspaces([
            { id: 'ws-357b', name: 'T357WS', path: dir, sessions: [{ id: 's357b', name: 'T357 shell' }] }
        ])
        const { page, app } = ctx
        await resizeMainWindow(app, 1200, 800)
        await openLoopTab(page)
        await page.getByTestId('loop-tab-autocron').click()
        await page.getByTestId('autocron-new').click()
        await expect(page.getByTestId('autocron-form')).toBeVisible()

        await page.getByTestId('autocron-name').fill('Morning check')
        await page.getByTestId('autocron-cwd').fill(dir)
        await page.getByTestId('autocron-prompt').fill('check status')
        await page.getByTestId('autocron-schedule').fill('61 8 * * *')
        await page.getByTestId('autocron-save').click()

        await expect(page.getByTestId('autocron-error')).toBeVisible()
        await expect(page.getByTestId('autocron-error')).toContainText('61')

        // Fix the schedule — preview becomes valid and the stale save error must clear immediately
        await page.getByTestId('autocron-schedule').fill('0 9 * * *')
        await expect(page.getByTestId('autocron-schedule-preview')).toContainText('Next:')
        await shot(page, '6cb4e8d5')
        await expect(page.getByTestId('autocron-error')).toHaveCount(0)

        // Also check another error (empty name) clears when name is typed
        await page.getByTestId('autocron-name').fill('')
        await page.getByTestId('autocron-save').click()
        await expect(page.getByTestId('autocron-error')).toBeVisible()
        await page.getByTestId('autocron-name').fill('Morning check')
        await expect(page.getByTestId('autocron-error')).toHaveCount(0)

        // Saving now succeeds
        await page.getByTestId('autocron-save').click()
        await expect(page.getByTestId('autocron-detail')).toContainText('Morning check')
    })
})
