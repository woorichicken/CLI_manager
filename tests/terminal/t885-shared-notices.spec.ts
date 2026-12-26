import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { withTwoMacs } from './fixtures/two-macs'
import { resizeMainWindow, termText } from './helpers'

/**
 * T885 — decision 0034 slice 2 in two real apps: a notice posted on the MacBook reaches an agent of the Mini that the
 * MacBook shows too, once — with the Mini listed twice; a Mini that does not answer gets it when it does; a release goes
 * the same way; on the Mini the notice says where it was made. T885_OLD_APP_ROOT=<an older checkout with out/> also runs
 * a Mini on that app. T885_SHOTS · T885_LABEL save captures (1200×800, 900×700).
 */

const NOTICE_LINE = /ANSWER\[\d+\]: \[Notice · until [^\]]+\]/g

const openNotices = async (page: Page): Promise<void> => {
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('climanager:open-app-page-tab', { detail: { id: 'app:notices', title: 'Notices' } })))
    await page.locator('[data-notices-page]').waitFor()
}
const typed = async (page: Page, id: string): Promise<number> => ((await termText(page, id)).match(NOTICE_LINE) ?? []).length
async function shot(page: Page, name: string): Promise<void> {
    if (!process.env.T885_SHOTS) return
    fs.mkdirSync(process.env.T885_SHOTS, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(process.env.T885_SHOTS, `${name}-${process.env.T885_LABEL ?? 'run'}.png`) })
}

test('T885 posted on the MacBook: once in each session of both Macs, later on one that was off, released the same way', async () => {
    test.setTimeout(240_000)
    await withTwoMacs(undefined, async ({ mini, mac, miniCall, macCall, miniSession, macSession, root }) => {
        const { page } = mac
        if (process.env.T885_BEFORE === '1') {
            await openNotices(page)
            await page.locator('[data-notice-new]').click()
            await page.locator('[data-notice-text]').fill('Use the work account today')
            await shot(page, '1-form')
            await page.locator('[data-notice-post]').click()
            await page.waitForTimeout(6000)
            return shot(page, '2-sent')
        }
        await expect.poll(async () => (await page.evaluate(() => window.api.getNoticeMacs())).map((entry) => entry.name), { timeout: 30_000 }).toEqual(['Mini'])
        await openNotices(page)
        await page.locator('[data-notice-new]').click()
        await page.locator('[data-notice-text]').fill('Use the work account today')
        await expect(page.locator('[data-notice-mac="all"]')).toHaveAttribute('aria-pressed', 'true')
        await shot(page, '1-form')
        await page.locator('[data-notice-who="folders"]').click()
        await expect(page.locator('[data-notice-macs]')).toHaveCount(0)
        await expect(page.locator('[data-notice-folder-local]')).toBeVisible()
        await page.locator('[data-notice-who="all"]').click()
        await page.locator('[data-notice-post]').click()

        await expect.poll(() => typed(mini.page, miniSession), { timeout: 30_000 }).toBe(1)
        await expect.poll(() => typed(page, macSession), { timeout: 30_000 }).toBe(1)
        const card = page.locator('[data-notice]').first()
        await expect(card.locator('[data-notice-mac-state="sent"]')).toHaveText('Mini has it', { timeout: 20_000 })
        await expect(card.locator(`[data-notice-session="${miniSession}"]`)).toHaveAttribute('data-state', /sent|read/, { timeout: 30_000 })
        await expect(card.locator(`[data-notice-session="${miniSession}"] [data-notice-session-mac]`)).toContainText('Mini · Mini work')
        await shot(page, '2-sent')
        // many rounds of both apps later: still once
        await page.waitForTimeout(4000)
        expect(await typed(mini.page, miniSession)).toBe(1)
        expect(await typed(page, macSession)).toBe(1)

        const id = (await card.getAttribute('data-notice'))!
        const there = (await miniCall('GET', '/v1/notices')).json.notices
        expect(there.map((notice: { id: string }) => notice.id)).toEqual([id])
        await openNotices(mini.page)
        await expect(mini.page.locator('[data-notice]')).toContainText('on MacBook')
        await shot(mini.page, '3-on-the-mini')
        // the Mini does not list the MacBook: it cannot ask it, and says so
        const refused = await miniCall('POST', `/v1/notices/${id}/release`, {})
        expect(refused.status).toBe(502)
        expect(refused.json.error.message).toMatch(/nothing was changed/i)

        // the Mini stops answering
        fs.writeFileSync(path.join(root, 'fail-hosts'), 'mini-host\nmini-address\n')
        const later = await macCall('POST', '/v1/notices', { text: 'Second notice', to: { all: true }, days: 1 })
        expect(later.status, JSON.stringify(later.json)).toBe(201)
        await expect.poll(() => typed(page, macSession), { timeout: 30_000 }).toBe(2)
        await page.locator(`[data-notice-row="${later.json.notice.id}"]`).click()
        await expect(page.locator(`[data-notice="${later.json.notice.id}"] [data-notice-mac-state="waiting"]`)).toHaveText('Mini gets it when it answers')
        await shot(page, '4-waiting')
        expect(await typed(mini.page, miniSession)).toBe(1)
        fs.rmSync(path.join(root, 'fail-hosts'))
        await expect.poll(() => typed(mini.page, miniSession), { timeout: 60_000 }).toBe(2)

        const released = await macCall('POST', `/v1/notices/${id}/release`, { sessions: [miniSession], text: 'Back to normal' })
        expect(released.status, JSON.stringify(released.json)).toBe(200)
        await expect.poll(() => termText(mini.page, miniSession), { timeout: 40_000 }).toContain('[Notice released] Back to normal')
        expect(await termText(page, macSession)).not.toContain('[Notice released]')
        await resizeMainWindow(mac.app, 900, 700)
        await shot(page, '5-narrow')
        expect((await macCall('DELETE', `/v1/notices/${id}`)).status).toBe(200)
        await expect.poll(async () => (await miniCall('GET', '/v1/notices')).json.notices.map((notice: { id: string }) => notice.id), { timeout: 40_000 }).toEqual([later.json.notice.id])
        expect(await typed(mini.page, miniSession)).toBe(2)
    })
})

test('T885 a Mini on an older app is typed into from here, once', async () => {
    test.skip(!process.env.T885_OLD_APP_ROOT, 'needs an older checkout with a build')
    test.setTimeout(180_000)
    await withTwoMacs(process.env.T885_OLD_APP_ROOT, async ({ mini, mac, macCall, miniSession, macSession }) => {
        await expect.poll(async () => (await mac.page.evaluate(() => window.api.getNoticeMacs())).length, { timeout: 30_000 }).toBeGreaterThanOrEqual(0)
        expect((await macCall('POST', '/v1/notices', { text: 'For all', to: { all: true }, days: 1 })).status).toBe(201)
        await expect.poll(() => typed(mini.page, miniSession), { timeout: 60_000 }).toBe(1)
        await expect.poll(() => typed(mac.page, macSession), { timeout: 30_000 }).toBe(1)
        await mac.page.waitForTimeout(4000)
        expect(await typed(mini.page, miniSession)).toBe(1)
    })
})
