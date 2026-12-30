import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { withTwoMacs } from './fixtures/two-macs'
import { resizeMainWindow } from './helpers'

/**
 * T921 — decision 0034 slice 6 in two real apps: what a session of the Mini asks for is in the MacBook's bell, marked with
 * its Mac; it is opened, answered and read from there, and a Mini that is off hears of it when it is back.
 * T921_SHOTS · T921_LABEL save captures; T921_BEFORE=1 only those.
 */

/** Many looks at the Mini's daemon under each of its names. */
const STAYS_CLOSED_MS = 5_000

async function shot(page: Page, name: string): Promise<void> {
    if (!process.env.T921_SHOTS) return
    fs.mkdirSync(process.env.T921_SHOTS, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(process.env.T921_SHOTS, `${name}-${process.env.T921_LABEL ?? 'run'}.png`) })
}

test('T921 the Mini\'s requests in the MacBook\'s bell', async () => {
    test.setTimeout(240_000)
    await withTwoMacs(undefined, async ({ mac, mini, miniCall, macCall, miniSession, macSession, root }) => {
        const { page } = mac
        const ask = async (text: string, kind = 'login'): Promise<string> => (await miniCall('POST', '/v1/inbox', { sessionId: miniSession, kind, text, url: 'https://example.com/sign-in' })).json.request.id
        const unreadThere = async (): Promise<number> => (await miniCall('GET', '/v1/inbox?unread=1')).json.unreadCount
        const first = await ask('Sign in to the shop, then say so')
        await macCall('POST', '/v1/inbox', { sessionId: macSession, kind: 'review', text: 'Look at the draft' })
        const bell = page.getByTestId('inbox-button').first()
        const inboxPage = page.getByTestId('inbox-page')
        if (process.env.T921_BEFORE === '1') {
            await page.waitForTimeout(5000)
            await bell.click()
            return shot(page, '1-bell')
        }
        await expect(bell).toHaveAttribute('data-unread', '2', { timeout: 40_000 })
        expect(await mac.app.evaluate(({ app }) => app.dock?.getBadge())).toBe('2')
        await bell.click()
        const row = inboxPage.locator(`[data-inbox-request="${first}"]`)
        await expect(row).toContainText('Mini lead')
        await expect(row.locator('[data-owner-mac]')).toHaveText('Mini')
        expect((await page.evaluate(() => window.api.updateRemoteHost('h-mini', { name: 'Studio' }))).ok).toBe(true)
        await expect(row.locator('[data-owner-mac]')).toHaveText('Studio')
        await expect(inboxPage.locator('[data-inbox-request]').filter({ hasText: 'Look at the draft' }).locator('[data-owner-mac]')).toHaveCount(0)
        const macFilter = inboxPage.getByRole('combobox')
        await macFilter.selectOption({ label: 'This Mac' })
        await expect(row).toHaveCount(0)
        await macFilter.selectOption({ label: 'Studio' })
        await expect(row).toBeVisible()
        await expect(inboxPage.locator('[data-inbox-request]')).toHaveCount(1)
        await macFilter.selectOption('')
        await shot(page, '1-bell')

        // answered from here: its session shows here, so the reply goes the usual way
        await row.click()
        await inboxPage.getByTestId('chat-composer').fill('done, go on')
        await inboxPage.getByTestId('chat-composer').press('Enter')
        await expect(inboxPage.getByTestId('chat-composer')).toHaveValue('', { timeout: 20_000 })
        await expect(inboxPage.getByTestId('chat-scroll')).toContainText('done, go on', { timeout: 20_000 })

        // let go here: it is not in this Mac's list, and comes back for the request
        expect((await macCall('DELETE', `/v1/sessions/${miniSession}`)).status).toBe(200)
        await expect(page.locator(`[data-session-id="${miniSession}"]`)).toHaveCount(0, { timeout: 15_000 })
        // the Mini is listed under two names, each looked at twice a second: neither brings it back by itself
        for (const until = Date.now() + STAYS_CLOSED_MS; Date.now() < until; await page.waitForTimeout(250)) {
            expect((await macCall('GET', '/v1/sessions?scope=all')).json.map((s: { id: string }) => s.id), 'let go here, it stays gone').not.toContain(miniSession)
        }
        await row.click()
        await inboxPage.getByRole('button', { name: 'Open it here' }).click()
        await expect(inboxPage.locator('[data-session-peek]')).toHaveAttribute('data-session-peek', miniSession, { timeout: 30_000 })
        await inboxPage.getByTestId('chat-thread-open-session').click()
        await expect(inboxPage).toHaveCount(0, { timeout: 30_000 })
        await expect(page.getByText('Session not found')).toHaveCount(0)
        await expect(page.locator(`[data-session-id="${miniSession}"]`).first()).toBeVisible({ timeout: 20_000 })
        expect(await unreadThere(), 'opened is not read').toBe(1)

        await bell.click()
        await row.click()
        await inboxPage.getByTestId('inbox-mark-read').click()
        await expect(bell).toHaveAttribute('data-unread', '1')
        await expect.poll(unreadThere, { timeout: 20_000 }).toBe(0)
        // what is left in the Mini's bell is the MacBook's
        const theirBell = mini.page.getByTestId('inbox-button').first()
        await expect(theirBell).toHaveAttribute('data-unread', '1')
        await theirBell.click()
        await expect(mini.page.getByTestId('inbox-page').locator('[data-read="false"]')).toContainText('Look at the draft')
        await expect(mini.page.getByTestId('inbox-page').locator('[data-read="false"] [data-owner-mac]')).toHaveText('MacBook')

        // off: read here all the same, and there once it answers
        await ask('Approve the post', 'review')
        await expect(bell).toHaveAttribute('data-unread', '2', { timeout: 40_000 })
        fs.writeFileSync(path.join(root, 'fail-hosts'), 'mini-host\nmini-address\n')
        await expect(inboxPage.locator('[data-owner-mac]').first()).toHaveAttribute('data-reachable', 'false', { timeout: 60_000 })
        await shot(page, '2-off')
        await inboxPage.getByTestId('inbox-mark-all-read').click()
        await expect(bell).toHaveAttribute('data-unread', '0')
        await resizeMainWindow(mac.app, 900, 700)
        expect(await unreadThere()).toBe(1)
        fs.rmSync(path.join(root, 'fail-hosts'))
        await expect.poll(unreadThere, { timeout: 90_000 }).toBe(0)

        await inboxPage.getByTestId('inbox-clear-read').click()
        await inboxPage.getByRole('button', { name: 'Click again to clear' }).click()
        await expect.poll(async () => (await miniCall('GET', '/v1/inbox')).json.requests.length, { timeout: 20_000 }).toBe(0)
        await expect(inboxPage.locator('[data-inbox-request]')).toHaveCount(0, { timeout: 20_000 })
    })
})
