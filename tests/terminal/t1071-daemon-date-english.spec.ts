import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow, type LaunchResult } from './helpers'

/**
 * T1071 — «daemon since Dec 23» is English on a Mac set to Korean (report 42203123: «daemon since 12월 23일»), its
 * tooltip too. The running daemon is one from before versions were noted. `T1071_SHOTS=<dir>`, `T1071_LABEL`.
 */

const STARTED = new Date(2026, 11, 23, 15, 4, 5).getTime()
const LANG_BEFORE = process.env.CLIMANGER_TEST_LANG
let ctx: LaunchResult | null = null
let home = ''

test.beforeEach(() => {
    process.env.CLIMANGER_TEST_LANG = 'ko-KR'
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t1071-'))
})
test.afterEach(async () => {
    if (LANG_BEFORE === undefined) delete process.env.CLIMANGER_TEST_LANG
    else process.env.CLIMANGER_TEST_LANG = LANG_BEFORE
    if (ctx) await closeApp(ctx)
    ctx = null
    fs.rmSync(home, { recursive: true, force: true })
})

test('T1071 the daemon\'s start is in English whatever the Mac\'s language', async () => {
    ctx = await launchAppWithWorkspaces([{ id: 'ws', name: 'Store', path: home, sessions: [{ id: 's-1', name: 'QA' }] }], { env: { CLIMANAGER_HOME: home } })
    const { app, page } = ctx
    await resizeMainWindow(app, 1200, 800)
    expect(await page.evaluate((at) => new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }), STARTED), 'the window runs in Korean').toBe('12월 23일')
    await app.evaluate(({ ipcMain }, startedAtMs) => {
        ipcMain.removeHandler('pty-daemon-running')
        ipcMain.handle('pty-daemon-running', () => ({ version: null, startedAtMs }))
    }, STARTED)
    await page.keyboard.press('Meta+,')
    const since = page.getByTestId('settings-daemon-version')
    await expect(since).toBeVisible({ timeout: 10_000 })
    if (process.env.T1071_SHOTS) {
        fs.mkdirSync(process.env.T1071_SHOTS, { recursive: true })
        await page.screenshot({ path: path.join(process.env.T1071_SHOTS, `${process.env.T1071_LABEL ?? 'after'}-settings-daemon-dark.png`) })
    }
    await expect.soft(since).toHaveText('daemon since Dec 23')
    await expect.soft(since).toHaveAttribute('title', /^Running since 12\/23\/2026, 3:04:05\sPM\. /)
})
