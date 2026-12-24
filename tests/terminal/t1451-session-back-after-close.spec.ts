import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { activateSession, closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'

/**
 * T1451 — After a session is ended the one before it is on screen, and «Back to the previous session» goes to the one
 * before that. It does not take a press to go where one already is.
 */

const ID = { first: '14510000-0000-4000-8000-000000000001', second: '14510000-0000-4000-8000-000000000002', third: '14510000-0000-4000-8000-000000000003' }

let ctx: LaunchResult | undefined
let folder: string
test.beforeEach(() => { folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't1451-'))) })
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = undefined
    fs.rmSync(folder, { recursive: true, force: true })
})

const onScreen = (page: Page, id: string) => page.locator(`[data-session-id="${id}"]:has(.xterm)`)

test('T1451 one press of Back after ending a session', async () => {
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w', name: 'T1451', path: folder, sessions: [{ id: ID.first, name: 'first one' }, { id: ID.second, name: 'second one' }, { id: ID.third, name: 'third one' }] }],
        { settings: { previewSessionTabs: false } }
    )
    const { page } = ctx
    for (const name of ['first one', 'second one', 'third one']) await activateSession(page, name)
    await expect(onScreen(page, ID.third)).toBeVisible()
    await page.keyboard.press('Meta+w')
    await expect(onScreen(page, ID.second)).toBeVisible()
    await page.locator('[data-session-back]').click()
    await expect(onScreen(page, ID.first)).toBeVisible()
    await page.locator('[data-session-forward]').click()
    await expect(onScreen(page, ID.second)).toBeVisible()
    await expect(page.locator('[data-session-forward]')).toBeDisabled()
})

test('T1451 Back brings back the session whose tab was closed after another was ended', async () => {
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w', name: 'T1451', path: folder, sessions: [{ id: ID.first, name: 'first one' }, { id: ID.second, name: 'second one' }, { id: ID.third, name: 'third one' }] }]
    )
    const { page } = ctx
    for (const name of ['first one', 'second one', 'third one']) await activateSession(page, name)
    await expect(onScreen(page, ID.third)).toBeVisible()
    // preview tabs: the one tab there is follows the session on screen
    await page.keyboard.press('Meta+w')
    await expect(onScreen(page, ID.second)).toBeVisible()
    await page.locator(`[data-session-tab-close="${ID.second}"]`).click()
    await expect(page.getByTestId('session-tab-bar')).toHaveCount(0)
    await expect(onScreen(page, ID.second)).not.toBeVisible()
    await page.keyboard.press('Meta+Alt+BracketLeft')
    await expect(onScreen(page, ID.second)).toBeVisible()
    await expect(onScreen(page, ID.first)).not.toBeVisible()
})
