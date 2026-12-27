import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow, type LaunchResult } from './helpers'

/**
 * T943 — Settings › Chat says each setting in one line, the rest behind its (i) (6fbef9c4), and the settings search
 * still finds and lights «Open new sessions in».
 *
 * T943_SHOTS · T943_LABEL save captures; T943_BEFORE=1 only takes them (CLIMANAGER_TEST_APP_ROOT = an older build).
 */

let ctx: LaunchResult | null = null
let dir = ''
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
})

test('T943 Settings › Chat: one line each, the rest on its (i), and still found', async () => {
    test.setTimeout(90_000)
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 't943-'))
    ctx = await launchAppWithWorkspaces([{ id: 'ws-t943', name: 'T943WS', path: dir, sessions: [{ id: 's-t943', name: 'T943' }] }], { settings: { showHomeWorkspace: false }, env: { CLIMANAGER_HOME: path.join(dir, '.clim') } })
    const { app, page } = ctx
    await resizeMainWindow(app, 1200, 800)
    await page.locator('button[title^="Settings"]').first().click()
    await page.getByTestId('settings-category-chat').click()
    const chat = page.getByTestId('chat-view-settings')
    await expect(chat).toBeVisible()
    if (process.env.T943_SHOTS) {
        fs.mkdirSync(process.env.T943_SHOTS, { recursive: true })
        await page.waitForTimeout(300)
        await page.screenshot({ path: path.join(process.env.T943_SHOTS, `6fbef9c4-settings-chat-${process.env.T943_LABEL ?? 'after'}.png`) })
    }
    if (process.env.T943_BEFORE === '1') return

    const lines = await chat.locator('[data-setting-line]').evaluateAll((els) => els.map((el) => ({ text: el.textContent!, rows: Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)) })))
    expect(lines).toHaveLength(13)
    for (const line of lines) expect(line.rows, line.text).toBe(1)
    const more = await chat.locator('[data-setting-more]').evaluateAll((els) => els.map((el) => [el.getAttribute('title'), el.getAttribute('aria-label')]))
    expect(more).toHaveLength(13)
    for (const [title, label] of more) expect(title && title === label).toBe(true)
    expect(more[0][0]).toContain('On another Mac, Chat waits for the agent’s conversation')

    const search = page.getByTestId('settings-search')
    await search.fill('new sessions')
    await expect(page.getByTestId('settings-category-chat')).toBeVisible()
    await search.press('Enter')
    await expect(page.locator('[data-settings-found]')).toContainText('Open new sessions in')
})
