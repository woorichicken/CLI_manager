import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { activateSession, closeApp, launchAppWithWorkspaces, REPO_ROOT, type LaunchResult } from './helpers'

/**
 * T1450 — A line being written about a plugin's panel is still there after a look at a session: the page goes behind the
 * session and comes back, as the other pages do. Esc and Cancel throw it away, as before.
 */

const FIXTURE = path.join(REPO_ROOT, 'tests/fixtures/plugins/hello-todos')
const LINE = 'Show the due date next to each todo'

let ctx: LaunchResult | undefined
const temps: string[] = []
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = undefined
    for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

test('T1450 the line waits while a session is looked at', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't1450-')))
    temps.push(root)
    const plugin = path.join(root, 'hello-todos')
    fs.cpSync(FIXTURE, plugin, { recursive: true })
    ctx = await launchAppWithWorkspaces([{ id: 'w', name: 'T1450', path: root, sessions: [{ id: '14500000-0000-4000-8000-000000000001', name: 'plugin dev' }] }], {
        env: { CLIMANAGER_HOME: path.join(root, 'home') },
        config: { plugins: { enabled: true, list: [{ id: 'hello-todos', source: { kind: 'folder', path: plugin }, dir: plugin, enabled: true, installedAt: 1 }] } }
    })
    const { page } = ctx
    const tab = page.locator('[data-plugin-header-button="hello-todos"]')
    await tab.click()
    const panel = page.frameLocator('iframe[data-plugin-frame="hello-todos"]')
    await expect(panel.locator('body')).toHaveAttribute('data-loaded', '3', { timeout: 15_000 })
    await page.getByTestId('plugin-tab-feedback').click()
    const box = (await panel.locator('#list > li').first().boundingBox())!
    await page.mouse.move(box.x + 20, box.y + box.height / 2)
    await expect(page.locator('[data-plugin-feedback-hover]')).toBeVisible()
    await page.mouse.click(box.x + 20, box.y + box.height / 2)
    const input = page.getByTestId('plugin-feedback-input')
    await input.fill(LINE)

    await activateSession(page, 'plugin dev')
    await expect(page.locator('[data-plugin-tab-page="hello-todos"]')).not.toHaveAttribute('data-active', 'true')
    await tab.click()
    await expect(input).toHaveValue(LINE)

    await input.press('Escape')
    await expect(input).toHaveCount(0)
})
