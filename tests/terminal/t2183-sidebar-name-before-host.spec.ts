import { test, expect } from '@playwright/test'
import { appWindowPage } from './fixtures/app-window-page'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/** T2183 — In the sidebar a session on another Mac keeps its name: the host's mark gives its room first, and is whole where there is room. */

const session = (id: string, name: string) => ({ id, name, cwd: '/w', type: 'regular', createdAt: 1, remote: { host: 'mini-host-name', via: 'daemon' } })
const NAMES = { short: '토큰 정리', middle: 'Release notes', long: 'A session name that is longer than any sidebar row' }

let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(appWindowPage(JSON.stringify(Object.entries(NAMES).map(([id, name]) => session(id, name)))), { appStyles: true })
    view.page.setDefaultTimeout(5_000)
    await view.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1200, 800))
})
test.afterAll(async () => view.close())

const row = (id: string) => view.page.locator(`[data-session-item="${id}"]`)
const cut = (id: string): Promise<{ name: number; mark: number }> => row(id).evaluate((element, name) => {
    const over = (one: Element): number => one.scrollWidth - one.clientWidth
    const title = Array.from(element.querySelectorAll('span')).find((span) => span.textContent === name && span.classList.contains('truncate'))!
    return { name: over(title), mark: element.querySelector('[data-session-host]')!.getBoundingClientRect().width }
}, NAMES[id as keyof typeof NAMES])

for (const mode of ['folders', 'all']) test(`T2183 ${mode}: a name that fits without the mark is whole, and the mark is still there`, async () => {
    await view.page.evaluate((to) => {
        localStorage.setItem('sidebar-view-mode', to)
        localStorage.setItem('sidebar-all-sessions-layout', 'list')
    }, mode)
    await view.page.reload()
    if (mode === 'folders') await view.page.locator('[data-workspace-item="w"]').click()
    await expect(row('middle')).toBeVisible()
    const middle = await cut('middle')
    expect(middle.name).toBeLessThanOrEqual(0)
    expect(middle.mark).toBeGreaterThanOrEqual(18)
    expect((await cut('short')).name).toBeLessThanOrEqual(0)
    const long = await cut('long')
    expect(long.name).toBeGreaterThan(0)
    expect(long.mark).toBeLessThanOrEqual(19)
    await expect(row('long').locator('[data-session-host]')).toHaveAttribute('title', /mini-host-name/)
    const shots = process.env.T2183_SHOTS
    if (shots) await view.page.screenshot({ path: `${shots}/${process.env.T2183_LABEL ?? 'after'}-${mode}.png`, clip: { x: 0, y: 0, width: 300, height: 320 } })
})
