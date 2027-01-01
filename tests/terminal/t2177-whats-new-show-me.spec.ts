import { test, expect } from '@playwright/test'
import { appWindowPage } from './fixtures/app-window-page'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/** T2177 — What's new: the picture of «Hide in Map» has no pill over another, and Show me of a setting comes to that setting. */

const SAMPLE = `
import { createRoot } from 'react-dom/client'
import { MapHideSample } from '@r/components/WhatsNew/samples'
createRoot(document.getElementById('root')).render(<div style={{ width: 298 }}><MapHideSample /></div>)
`

test('T2177 the pills of the picture stand apart', async () => {
    const view = await openComponentPage(SAMPLE, { appStyles: true })
    try {
        const boxes = await view.page.locator('[data-whats-new-sample="map-hide"] > span').evaluateAll((all) => all.map((one) => one.getBoundingClientRect().toJSON() as DOMRect))
        expect(boxes).toHaveLength(4)
        boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => {
            expect(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top, JSON.stringify([a, b])).toBe(true)
        }))
    } finally {
        await view.close()
    }
})

test.describe('Settings', () => {
    let view: ComponentPage
    test.beforeAll(async () => {
        view = await openComponentPage(appWindowPage(), { appStyles: true })
        view.page.setDefaultTimeout(5_000)
        await view.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1200, 800))
        await view.page.reload()
        await expect(view.page.getByText('Work', { exact: true }).first()).toBeVisible()
    })
    test.afterAll(async () => view.close())

    const setting = () => view.page.getByText('Keep Sessions Across Restarts', { exact: true }).last()

    test('T2177 Show me in the Guide scrolls to the setting', async () => {
        await view.page.evaluate(() => window.dispatchEvent(new CustomEvent('climanager:open-settings', { detail: 'general' })))
        await view.page.getByTestId('settings-category-guide').click()
        await view.page.locator('[data-guide-show="keep-sessions"]').click()
        await expect(view.page.locator('[data-settings-found]')).toContainText('Keep Sessions Across Restarts')
        await expect(setting()).toBeInViewport()
        await view.page.keyboard.press('Escape')
    })

    test('T2177 a request that names a setting opens there; the same tab asked for alone opens at its top', async () => {
        await view.page.evaluate(() => window.dispatchEvent(new CustomEvent('climanager:open-settings', { detail: { category: 'terminal', setting: 'Keep Sessions Across Restarts' } })))
        await expect(view.page.locator('[data-settings-found]')).toContainText('Keep Sessions Across Restarts')
        await expect(setting()).toBeInViewport()
        await view.page.keyboard.press('Escape')
        await expect(setting()).toHaveCount(0)
        await view.page.keyboard.press('Meta+,')
        await expect(view.page.getByText('Default Shell').first()).toBeInViewport()
        await view.page.waitForTimeout(300)
        await expect(view.page.locator('[data-settings-found]')).toHaveCount(0)
        await expect(setting()).not.toBeInViewport()
        await view.page.keyboard.press('Escape')
        await expect(setting()).toHaveCount(0)
        await view.page.evaluate(() => window.dispatchEvent(new CustomEvent('climanager:open-settings', { detail: 'terminal' })))
        await expect(view.page.getByText('Default Shell').first()).toBeInViewport()
        await view.page.waitForTimeout(300)
        await expect(view.page.locator('[data-settings-found]')).toHaveCount(0)
        await expect(setting()).not.toBeInViewport()
    })
})
