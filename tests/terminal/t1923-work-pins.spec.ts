import { expect } from '@playwright/test'
import { workTest as test } from './fixtures/work-list'

test('T1923 only ordinary sessions in Everything can be pinned, without losing their turn', async ({ work: { page } }) => {
    await expect(page.locator('[data-work-pin]')).toHaveCount(0)
    await page.locator('[data-work-scope="all"]').click()
    await expect(page.locator('[data-work-pin="studio"]')).toHaveCount(0)
    const pin = page.locator('[data-work-pin="plain"]')
    await page.locator('[data-board-card="plain"]').focus()
    await page.keyboard.press('Tab')
    await expect(pin).toBeFocused()
    await pin.press('Enter')
    const pinned = page.locator('[data-work-section="pinned"]')
    await expect(pinned.locator('[data-board-card="plain"]')).toBeVisible()
    await expect(page.locator('[data-work-turn="plain"]')).toBeVisible()
    const checkPinned = async () => {
        const first = page.locator('[data-board-scroll] [data-work-section]').first()
        expect.soft(await first.getAttribute('data-work-section')).toBe('pinned')
        const right = (id: string) => page.locator(`[data-board-card="${id}"] [data-board-card-time]`).evaluate(el => el.getBoundingClientRect().right)
        expect.soft(await right('studio')).toBeCloseTo(await right('plain'), 0)
    }
    await checkPinned()
    await expect(page.locator('[data-work-section="loose"]')).toHaveCount(0)
    await page.locator('[data-board-menu="group"]').click()
    await page.locator('[data-board-menu-item="status"]').click()
    await expect(pinned).toBeVisible()
    await checkPinned()
    await expect(page.locator('[data-board-column] [data-board-card="plain"]')).toHaveCount(0)
    await expect(page.locator('[data-board-column="idle"] [data-work-section-count]')).toHaveText('4')
    await page.locator('[data-board-pill="working"]').click()
    await expect(pinned).toHaveCount(0)
    await page.locator('[data-board-pill="working"]').click()
    await pin.focus()
    await pin.press('Enter')
    await expect(pinned).toHaveCount(0)
    await expect(page.locator('[data-board-column="idle"] [data-work-section-count]')).toHaveText('5')
})

test('T1924 a pinned lead opens the whole tree and a previously pinned bot stays out', async ({ work: { app, page } }) => {
    await app.evaluate(({ ipcMain }) => {
        const h = (ipcMain as any)._invokeHandlers
        const original = h.get('get-workspaces')
        h.set('get-workspaces', async (...args: unknown[]) => {
            const list = await original(...args)
            for (const w of list) for (const s of w.sessions) s.isPinned = ['studio', 'plain'].includes(s.id)
            return list
        })
        h.set('get-session-relations', () => [{ from: 'plain', to: 'child', kind: 'opened', at: 1 }])
    })
    await page.reload()
    await page.getByTestId('sidebar-view-menu').click()
    await page.locator('[data-view-tab="board"]').click()
    await page.locator('[data-work-scope="all"]').click()
    const pinned = page.locator('[data-work-section="pinned"]')
    await expect(pinned.locator('[data-work-section-count]')).toHaveText('1')
    await expect(page.locator('[data-work-section="leads"]')).toHaveCount(0)
    await pinned.locator('[data-board-card="plain"]').click()
    await expect(page.locator('[data-work-tree-row="child"]')).toBeVisible()
    await expect(page.locator('[data-session-peek="plain"]')).toBeVisible()
})
