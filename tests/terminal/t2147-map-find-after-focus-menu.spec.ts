import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'
import { wholeApp } from './fixtures/whole-app'

/** T2147 — In the Map ⌘F goes to the find box from the Focus button too, once its menu is closed. An open menu keeps the keyboard. */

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

const find = () => view.page.locator('[data-map-find-input]')
const focusButton = () => view.page.locator('[data-map-focus-chip]')
const focusMenu = () => view.page.locator('[data-map-focus-menu]')

test('T2147 ⌘F finds in the Map right after its Focus menu closed, and leaves an open menu alone', async () => {
    await view.page.keyboard.press(`${MOD}+5`)
    await focusButton().click()
    await expect(focusMenu()).toBeVisible()
    await view.page.keyboard.press(`${MOD}+f`)
    await expect(focusMenu()).toBeVisible()
    await expect(find()).not.toBeFocused()
    await view.page.keyboard.press('Escape')
    await expect(focusMenu()).toHaveCount(0)
    await expect(focusButton()).toBeFocused()
    await view.page.keyboard.press(`${MOD}+f`)
    await expect(find()).toBeFocused()
})
