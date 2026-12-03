import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, writeToTerminal, resizeMainWindow, type LaunchResult } from './helpers'

/**
 * T280 — a session whose shell exited stays in the list; showing it or resizing the window resized its pty, whose
 * fd is closed, and every time the renderer got an unhandled `terminal-resize … ioctl(2) failed, EBADF` (qa-1203,
 * report 346e0c05 — also a remote session that ended on the host).
 */
let ctx: LaunchResult | undefined

test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = undefined
})

test('showing an exited terminal and resizing the window raise no error', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t280-'))
    ctx = await launchAppWithWorkspaces(
        [{ id: 'ws-t280', name: 'T280', path: folder, sessions: [{ id: 't280-a', name: 'alive' }, { id: 't280-b', name: 'leaver' }] }],
        { settings: { showHomeWorkspace: false } }
    )
    const { page, app } = ctx
    await page.locator('[data-session-item="t280-a"]').click()
    await writeToTerminal(page, 't280-b', 'exit\r')
    // Let the shell finish exiting (the pty's fd closes) while the session stays hidden.
    await page.waitForTimeout(2000)
    expect(ctx.pageErrors).toEqual([])

    await page.locator('[data-session-item="t280-b"]').click()
    await page.waitForTimeout(1000)
    await resizeMainWindow(app, 1000, 700)
    await page.waitForTimeout(800)
    await resizeMainWindow(app, 1300, 850)
    await page.waitForTimeout(800)

    expect(ctx.pageErrors.filter(e => e.includes('terminal-resize'))).toEqual([])
    // The live session still resizes after all this.
    await page.locator('[data-session-item="t280-a"]').click()
    await resizeMainWindow(app, 1100, 760)
    await page.waitForTimeout(800)
    expect(ctx.pageErrors).toEqual([])
})
