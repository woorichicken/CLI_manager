import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'
import { wholeApp } from './fixtures/whole-app'

/** T2143 — Terminal | Chat is in the header while its session is on screen, not while a page (Work, Map) covers it. */

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'
let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(wholeApp({ workspaces: `[workspace('w', 'Work', [session('Export', { cliToolName: 'claude', cliSessionId: 'c' }), session('Shell')])]` }), { appStyles: true })
    view.page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => {
    await view.page.evaluate(() => localStorage.clear())
    await view.page.reload()
})
test.afterAll(async () => view.close())

const page = (name: 'board' | 'map') => view.page.locator(`[data-${name}-page][data-active="true"]`)
const toggle = () => view.page.getByTestId('view-toggle')

test('T2143 Terminal | Chat leaves the header while a page covers the session, and comes back with it', async () => {
    const session = view.page.locator('[data-session-item="Export"]')
    await session.click()
    await expect(toggle()).toBeVisible()
    for (const [key, name] of [['4', 'board'], ['5', 'map']] as const) {
        await view.page.keyboard.press(`${MOD}+${key}`)
        await expect(page(name)).toBeVisible()
        await expect(toggle()).toHaveCount(0)
        await session.click()
        await expect(page(name)).toHaveCount(0)
        await expect(toggle()).toBeVisible()
    }
})
