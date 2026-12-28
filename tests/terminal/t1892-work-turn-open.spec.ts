import { expect } from '@playwright/test'
import { workTest as test } from './fixtures/work-list'

test('T1892 Your turn opens a remote bot just as Bots does and a plain session stays a single panel', async ({ work: { page } }) => {
    await expect(page.locator('[data-work-bot="archive"]')).toHaveAttribute('data-awake', 'false')
    await expect(page.locator('[data-work-turn="archive"]')).toHaveCount(0)
    await page.locator('[data-work-scope="all"]').click()
    await page.locator('[data-work-turn-open="plain"]').click()
    await expect(page.locator('[data-session-peek="plain"]')).toBeVisible()
    await expect(page.locator('[data-work-tree-bar]')).toHaveCount(0)
    await page.getByTestId('chat-thread-panel-close').click()
    for (const selector of ['[data-work-bot="Studio Mac/studio"]', '[data-work-turn-open="studio"]']) {
        await page.locator(selector).click()
        await expect(page.locator('[data-session-peek="studio"]')).toBeVisible()
        await expect(page.locator('[data-work-tree-bar="studio"]')).toBeVisible()
        await expect(page.locator('[data-work-tree-row="studio"] button')).toHaveClass(/bg-ds-selected/)
        await expect(page.locator('[data-work-tree-row="child"]')).toBeVisible()
        await page.getByTestId('chat-thread-panel-close').click()
        await page.locator('[data-work-back]').click()
    }
})
