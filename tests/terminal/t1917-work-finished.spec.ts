import { expect } from '@playwright/test'
import { workTest as test } from './fixtures/work-list'
import type { LaunchResult } from './helpers'

async function finish({ app, page }: LaunchResult, late = false) {
    await app.evaluate(({ ipcMain }, late) => {
        const h = (ipcMain as any)._invokeHandlers
        h.set('conversation-get', async (_: unknown, id: string) => {
            if (late && id === 'studio') await new Promise(resolve => setTimeout(resolve, 850))
            return {
                agent: 'claude', sessionId: id, conversationId: id, remoteHost: 'studio-mac',
                working: false, inputShown: true, totalTurns: 1, truncated: false, prompt: null, queued: [], meta: null, revision: 1,
                turns: [{ role: 'assistant', ts: null, parts: [{ kind: 'text', text: 'Ready.' }] }],
                work: { unknown: false, asks: false, via: id === 'review' ? { kind: 'api', client: 'autocron' } : { kind: 'api', from: 'Planner' } }
            }
        })
    }, late)
    await page.reload()
    if (!(await page.locator('[data-board-page][data-active]').count())) {
        await page.getByTestId('sidebar-view-menu').click()
        await page.locator('[data-view-tab="board"]').click()
    }
}

test('T1917 Finished remembers expansion and opens a bot beside its tree', async ({ work }) => {
    await finish(work)
    const { page } = work
    const toggle = page.locator('[data-work-finished-toggle]')
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await toggle.click()
    await expect(page.locator('[data-work-finished="review"]')).toContainText('after Autocron')
    await page.locator('[data-work-scope="all"]').click()
    await expect(page.locator('[data-work-turn="plain"]')).toBeVisible()
    await finish(work)
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await page.locator('[data-work-finished="studio"]').click()
    await expect(page.locator('[data-session-peek="studio"]')).toBeVisible()
    await expect(page.locator('[data-work-tree-row="child"]')).toBeVisible()
})

test('T1918 Clear touches only the shown matches, leaving a newer same-session turn alone', async ({ work }) => {
    await finish(work)
    const { page } = work
    const clear = page.locator('[data-work-finished-clear]')
    await expect(clear).toBeVisible()
    await page.evaluate(() => {
        const marks = JSON.parse(localStorage.getItem('work-your-turn')!)
        marks.studio.at += 100
        localStorage.setItem('work-your-turn', JSON.stringify(marks))
    })
    await clear.click()
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('work-your-turn')!))
    expect(saved.review.checked).toBe(true)
    expect(saved.studio.checked).toBeUndefined()
    expect(saved.plain.checked).toBeUndefined()
})

test('T1919 late copies move together, never through partial counts', async ({ work }) => {
    await finish(work, true)
    const { page } = work
    await page.evaluate(() => {
        const counts: string[] = (window as any).observed = []
        new MutationObserver(() => {
            const count = document.querySelector('[data-work-finished-toggle] [data-work-section-count]')
            if (count) counts.push(count.textContent!)
        }).observe(document.body, { subtree: true, childList: true, characterData: true })
    })
    await expect(page.locator('[data-work-finished-toggle]')).toContainText('2')
    expect(await page.evaluate(() => (window as any).observed)).not.toContain('1')
})

test('T1929 search reveals folded results and clears only those matches', async ({ work }) => {
    await finish(work)
    const { page } = work
    const field = page.locator('[data-board-bar] input')
    await expect(page.locator('[data-work-finished-toggle]')).toHaveAttribute('aria-expanded', 'false')
    await field.fill('review')
    await expect(page.locator('[data-work-finished="review"]')).toBeVisible()
    await page.locator('[data-work-finished-clear]').click()
    await field.press('Escape')
    await expect(page.locator('[data-work-finished-toggle]')).toHaveAttribute('aria-expanded', 'false')
    await page.locator('[data-work-finished-toggle]').click()
    await expect(page.locator('[data-work-finished="studio"]')).toBeVisible()
})
