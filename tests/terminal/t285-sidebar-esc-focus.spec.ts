import { test, expect, Page } from '@playwright/test'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, writeToTerminal, chooseSidebarView, setMainWindowSeen, LaunchResult, REPO_ROOT } from './helpers'

/**
 * T285 — QA 12-03 ecaa40b5: in All sessions the first Esc lets go of the picked sessions and the second lets go of the
 * status filter — also when the mouse is no longer over the check box.
 *
 * The check box that held the keyboard disappears with the pick; focus fell to <body>, the next Esc never reached the
 * sidebar and the «waiting» pill stayed pressed. (With the pointer still on the row the box stays, so it worked —
 * which is why the order seemed to depend on where the mouse was.)
 */

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/agent-mock.cjs')
const AGENT = `node ${MOCK} --box --work-ms 2500`
let ctx: LaunchResult | null = null

test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
})

const termText = (page: Page, id: string) => page.evaluate((sid) => (window as unknown as { __termDebug: { text: (id: string) => string } }).__termDebug.text(sid), id)

test('T285 ecaa40b5: Esc, Esc — the pick, then the status filter — with the mouse away from the check box', async () => {
    test.setTimeout(120_000)
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w-t285', name: 'T285 esc', sessions: [
            { id: 's-ask', name: 'T285 asking', initialCommand: AGENT },
            { id: 's-ask2', name: 'T285 asking two', initialCommand: AGENT },
            { id: 's-home', name: 'T285 home' }
        ] }],
        { settings: { hooks: { enabled: false, claudeCode: { enabled: true, detectRunning: true, detectReady: true, detectError: false, showInSidebar: true, autoDismissSeconds: 5 } }, showSessionStatus: true } }
    )
    const { page } = ctx
    await setMainWindowSeen(ctx, true)
    await chooseSidebarView(page, 'list')
    await page.locator('[data-session-item="s-home"]').click()
    for (const id of ['s-ask', 's-ask2']) await expect.poll(() => termText(page, id), { timeout: 20_000 }).toContain('❯')
    for (const id of ['s-ask', 's-ask2']) await writeToTerminal(page, id, 'ASK\r')

    const pill = page.getByTestId('sidebar-status-summary').locator('[data-status-pill="waiting"]')
    await expect(pill).toHaveAttribute('data-count', '2', { timeout: 15_000 })
    await pill.click()
    await expect(pill).toHaveAttribute('aria-pressed', 'true')

    const row = page.locator('[data-session-item="s-ask"]')
    await row.hover()
    await row.locator('input[type="checkbox"]').first().click()
    await expect(page.getByTestId('session-selection-bar')).toBeVisible()
    // the pointer leaves the row: the check box will not stay once the pick is gone
    await page.mouse.move(900, 700)
    await page.waitForTimeout(300)

    await page.keyboard.press('Escape')
    await expect(page.getByTestId('session-selection-bar')).toHaveCount(0)
    await expect(pill, 'the first Esc leaves the filter alone').toHaveAttribute('aria-pressed', 'true')
    // the keyboard stayed in the sidebar's list
    expect(await page.evaluate(() => document.activeElement?.closest('[data-testid="sidebar-all-sessions"]') !== null)).toBe(true)

    await page.keyboard.press('Escape')
    await expect(pill, 'the second Esc lets go of the filter').toHaveAttribute('aria-pressed', 'false')
})
