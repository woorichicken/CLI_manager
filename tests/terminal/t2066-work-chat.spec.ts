import { expect, type Page } from '@playwright/test'
import path from 'path'
import { workTest } from './fixtures/work-list'
import { resizeMainWindow } from './helpers'

async function shot(page: Page, name: string) {
    const dir = process.env.T2066_SHOTS
    if (dir) await page.screenshot({ path: path.join(dir, `${process.env.T2066_LABEL ?? 'after'}-${name}.png`) })
}

workTest('T2066 the session memo sits just before Go to session in Work', async ({ work: { app, page } }) => {
    await page.locator('[data-board-card="review"]').click()
    const panel = page.locator('[data-session-peek="review"]')
    const memo = panel.locator('[data-session-memo-toggle]')
    const draft = panel.getByTestId('chat-composer')
    await draft.fill('Keep this draft')
    for (const width of [1440, 900]) {
        await resizeMainWindow(app, width, 830)
        await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width)
        if (width === 1440) await panel.getByTestId('chat-thread-panel-resize').press('End')
        await memo.focus()
        await shot(page, `peek-${width}`)
        const box = (await memo.boundingBox())!
        const go = (await panel.getByTestId('chat-thread-open-session').boundingBox())!
        expect.soft(box.y).toBe(go.y)
        expect.soft(box.height).toBe(go.height)
        expect.soft(box.x + box.width).toBeLessThan(go.x)
        await memo.press('Enter')
        const pad = panel.locator('[data-session-memo-panel] textarea')
        await expect(pad).toBeFocused()
        await pad.press('Escape')
        await expect(draft).toBeFocused()
        await expect(draft).toHaveValue('Keep this draft')
    }
})
