import { test, expect, type Locator, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { activateSession, closeApp, launchAppWithWorkspaces, REPO_ROOT, type LaunchResult } from './helpers'

/**
 * T1450 — A line being written about a plugin's panel is still there after a look at a session: the page goes behind the
 * session and comes back, as the other pages do. Esc and Cancel throw it away, as before. While it waits behind, the keys of
 * the page in front are that page's.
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

/** The plugin's page in front, a spot picked and the line typed, not saved. */
async function writeALine(): Promise<{ page: Page; tab: Locator; input: Locator }> {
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
    return { page, tab, input }
}

test('T1450 the line waits while a session is looked at', async () => {
    const { page, tab, input } = await writeALine()

    await activateSession(page, 'plugin dev')
    await expect(page.locator('[data-plugin-tab-page="hello-todos"]')).not.toHaveAttribute('data-active', 'true')
    await tab.click()
    await expect(input).toHaveValue(LINE)

    await input.press('Escape')
    await expect(input).toHaveCount(0)
})

test('T1450 while it waits, ⌘F and Esc on the Map and Esc on the System Monitor work as ever', async () => {
    const { page, tab, input } = await writeALine()

    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="map"]').click()
    const map = page.locator('[data-map-page][data-active="true"]')
    await expect(map).toBeVisible()
    await map.locator('[data-map-status]').click()
    await page.keyboard.press('Meta+f')
    await expect(map.locator('[data-map-find-input]')).toBeFocused()
    // the keyboard nowhere, as after a row that is gone: there the Map asks whose Esc it is
    await page.evaluate(() => (document.activeElement as HTMLElement).blur())
    await page.keyboard.press('Escape')
    await expect(map).toHaveCount(0)

    await page.locator('button[title="System Monitor"]').click()
    const monitor = page.locator('[data-page-tab="app:monitor"]')
    await expect(monitor).toHaveAttribute('data-active', 'true')
    await page.keyboard.press('Escape')
    await expect(monitor).not.toHaveAttribute('data-active', 'true')

    await tab.click()
    await expect(input).toHaveValue(LINE)
})
