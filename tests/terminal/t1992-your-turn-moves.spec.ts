import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { APP_ROOT, closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'
import { readYourTurn } from './fixtures/your-turn'

/** T1992 — «Your turn» kept by a build that had it in the window: the update takes it over with nothing lost, and Done stays Done after a real restart. */

const AT = Date.now() - 60_000
const KEPT = { open: { at: AT }, second: { at: AT - 1 }, checked: { at: AT - 2, checked: true } }
let ctx: LaunchResult | null = null
let again: ElectronApplication | null = null
let dir = ''
test.afterEach(async () => {
    await again?.close().catch(() => undefined)
    if (ctx) await closeApp(ctx)
    ctx = again = null
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
})

const relaunch = (): Promise<ElectronApplication> => electron.launch({
    args: [path.join(APP_ROOT, 'out/main/index.js')],
    env: { ...process.env, CLIMANGER_TEST_USERDATA: dir, CLIMANAGER_HOME: path.join(dir, 'home'), CLIMANGER_TERM_DEBUG: '1', CLIMANGER_TEST_HEADLESS: '1' } as Record<string, string>
})

test('T1992 the marks a window kept come over with the update and outlive a restart, Done too', async () => {
    test.setTimeout(90_000)
    ctx = await launchAppWithWorkspaces([{ id: 'w', name: 'Shop', path: process.env.TMPDIR ?? '/tmp', sessions: ['open', 'second', 'checked'].map((id) => ({ id, name: id })) }], {
        noTerminals: true, settings: { showSessionStatus: true, showHomeWorkspace: false }
    } as never)
    dir = ctx.userDataDir
    // as an older build left it: in this window's storage, and no file
    await ctx.page.evaluate((kept) => localStorage.setItem('work-your-turn', JSON.stringify(kept)), KEPT)
    await ctx.app.close()
    fs.rmSync(path.join(dir, 'your-turn.json'), { force: true })

    again = await relaunch()
    let page = await again.firstWindow()
    await expect.poll(() => readYourTurn(page), { timeout: 20_000 }).toEqual(KEPT)
    expect(await page.evaluate(() => localStorage.getItem('work-your-turn'))).toBeNull()
    await page.getByTestId('sidebar-view-menu').click()
    await page.locator('[data-view-tab="board"]').click()
    await expect(page.locator('[data-work-turn="open"]').first()).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('[data-work-turn="checked"]')).toHaveCount(0)
    await page.locator('[data-work-turn="open"] [data-work-turn-done]').first().click()
    await expect(page.locator('[data-work-turn="open"]')).toHaveCount(0)
    await again.close()

    again = await relaunch()
    page = await again.firstWindow()
    await expect.poll(() => readYourTurn(page), { timeout: 20_000 }).toEqual({ ...KEPT, open: { at: AT, checked: true } })
})
