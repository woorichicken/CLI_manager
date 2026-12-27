import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { activateSession, closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'

/**
 * T1451 — After a session is ended the one before it is on screen, and «Back to the previous session» goes to the one
 * before that. It does not take a press to go where one already is. With the Board in front the session it covers was not
 * seen, and is the one to go to.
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
        [{ id: 'w', name: 'T1451', path: folder, sessions: [{ id: ID.first, name: 'first one' }, { id: ID.second, name: 'second one' }, { id: ID.third, name: 'third one' }] }],
        { settings: { showBots: false } }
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

const board = (page: Page) => page.locator('[data-page-tab="app:board"]')

/** Ends the session under the Board from its card, as the Board stays in front. */
async function endUnderTheBoard({ app, page }: LaunchResult, id: string): Promise<void> {
    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="board"]').click()
    await expect(board(page)).toHaveAttribute('data-active', 'true')
    // a shell that is still starting counts as a running program, and the end is asked about
    await app.evaluate(({ dialog }) => {
        dialog.showMessageBox = (async () => ({ response: 1, checkboxChecked: false })) as unknown as typeof dialog.showMessageBox
    })
    await page.locator(`[data-board-card="${id}"]`).click({ button: 'right' })
    await page.locator('[data-sidebar-menu="session"]').getByRole('button', { name: 'Delete' }).click()
    await expect(page.locator(`[data-board-card="${id}"]`)).toHaveCount(0)
    await expect(board(page)).toHaveAttribute('data-active', 'true')
}

test('T1451 with the Board in front, Back goes to the session that came under it when one was ended', async () => {
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w', name: 'T1451', path: folder, sessions: [{ id: ID.first, name: 'first one' }, { id: ID.second, name: 'second one' }, { id: ID.third, name: 'third one' }] }],
        { settings: { showBots: false } }
    )
    const { page } = ctx
    for (const name of ['first one', 'second one', 'third one']) await activateSession(page, name)
    await expect(onScreen(page, ID.third)).toBeVisible()
    await endUnderTheBoard(ctx, ID.third)
    await page.keyboard.press('Meta+Alt+BracketLeft')
    await expect(board(page)).not.toHaveAttribute('data-active', 'true')
    await expect(onScreen(page, ID.second)).toBeVisible()
    await page.keyboard.press('Meta+Alt+BracketLeft')
    await expect(onScreen(page, ID.first)).toBeVisible()
})

test('T1451 with the Board in front, Back is there also when only one session is left', async () => {
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w', name: 'T1451', path: folder, sessions: [{ id: ID.first, name: 'first one' }, { id: ID.second, name: 'second one' }] }],
        { settings: { showBots: false } }
    )
    const { page } = ctx
    for (const name of ['first one', 'second one']) await activateSession(page, name)
    await expect(onScreen(page, ID.second)).toBeVisible()
    await endUnderTheBoard(ctx, ID.second)
    await expect(page.locator('[data-session-back]')).toBeEnabled()
    await page.keyboard.press('Meta+Alt+BracketLeft')
    await expect(board(page)).not.toHaveAttribute('data-active', 'true')
    await expect(onScreen(page, ID.first)).toBeVisible()
    await expect(page.locator('[data-session-back]')).toBeDisabled()
})
