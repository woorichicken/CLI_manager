import { test, expect } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { withTwoMacs } from './fixtures/two-macs'

/**
 * T1802 — the Mini's hooks on the MacBook (decision 0040, two real apps): Settings › Hooks shows when, for whom and the
 * whole text; the MacBook keeps none of it. A Mini that is gone says so. Fails before it: no «Other Macs».
 * T1802_SHOTS=<folder> saves settings- and bot-<label>.png; T1802_BEFORE=1 only takes those; T1802_OLD_APP_ROOT runs an older Mini.
 */
const SHOTS = process.env.T1802_SHOTS ?? ''
const LABEL = process.env.T1802_LABEL ?? 'after'

test('T1802 the hooks of the Mini are seen from the MacBook', async () => {
    test.setTimeout(150_000)
    await withTwoMacs(process.env.T1802_OLD_APP_ROOT, async ({ mini, mac, miniCall, macCall }) => {
        const text = 'Ask only about these:\n1. A new release\n2. Money and access\n\nThe rest: do it, then say what was done and how to take it back.'
        const made = await miniCall('POST', '/v1/hooks', { name: 'Before asking', for: { roles: ['lead'] }, text })
        expect(made.status, JSON.stringify(made.json)).toBe(201)
        expect((await miniCall('POST', '/v1/bots', { name: 'cli' })).status).toBe(201)
        expect((await miniCall('POST', '/v1/hooks', { name: 'For the bot', when: ['compact'], for: { bots: ['cli'] }, text: 'Read your notes again.' })).status).toBe(201)
        const { page } = mac
        await page.keyboard.press('Meta+,')
        await page.getByTestId('settings-category-hooks').click()
        const shot = async (name: string): Promise<void> => {
            if (!SHOTS) return
            fs.mkdirSync(SHOTS, { recursive: true })
            await page.waitForTimeout(400)
            await page.screenshot({ path: path.join(SHOTS, `${name}-${LABEL}.png`) })
        }
        const botScreen = async (): Promise<void> => {
            await page.getByTestId('settings-close').click()
            await page.locator('[data-sidebar-remote-bot$="/cli"]').first().click({ button: 'right' })
            await page.locator('[data-sidebar-remote-bot-menu] [data-sidebar-bot-settings]').click()
            await expect(page.getByText('Who I am and what I do')).toBeVisible()
            await page.locator('[data-bot-section="webhooks"]').evaluate((section) => section.scrollIntoView({ block: 'end' }))
        }
        if (process.env.T1802_BEFORE === '1') {
            await shot('settings')
            await botScreen()
            return shot('bot')
        }
        const there = page.locator('[data-other-mac-hooks]')
        await expect(there, 'one Mac under two names is one').toHaveCount(1)
        const row = there.locator('[data-looked-at-hook]').filter({ hasText: 'Before asking' })
        await expect(row.locator('[data-looked-at-hook-rule]')).toHaveText('A session starts · After compaction → Lead (role)')
        await shot('settings')
        await row.locator('[data-looked-at-hook-open]').click()
        await expect(row.locator('[data-looked-at-hook-text]')).toHaveText(text, { useInnerText: true })
        await there.scrollIntoViewIfNeeded()
        await shot('settings-open')
        expect((await macCall('GET', '/v1/hooks')).json.hooks).toEqual([])
        expect(fs.readFileSync(path.join(mac.userDataDir, 'config.json'), 'utf8')).not.toContain('Before asking')

        await botScreen()
        const bots = page.locator('[data-bot-section="hooks"]')
        await expect(bots.locator('[data-looked-at-hook]')).toHaveCount(1)
        await expect(bots).toContainText('After compaction → cli (bot)')
        await bots.scrollIntoViewIfNeeded()
        await shot('bot')
        await page.keyboard.press('Meta+,')
        await page.getByTestId('settings-category-hooks').click()

        // its terminals go on, so nothing in the hosts' list changes: only its Control API is gone, and back
        const miniApi = (enabled: boolean) => mini.page.evaluate((on) => window.api.setControlApi({ enabled: on, port: 0, aiFolderName: '' }), enabled)
        await expect(row).toBeVisible()
        await miniApi(false)
        await expect(there.locator('[data-other-mac-hooks-problem]')).toContainText(/can't be reached|did not answer/, { timeout: 45_000 })
        await miniApi(true)
        await expect(row).toBeVisible({ timeout: 45_000 })

        await mini.app.close()
        await expect(there.locator('[data-other-mac-hooks-problem]')).toContainText(/can't be reached|did not answer/, { timeout: 45_000 })
        await shot('settings-off')
    }, { miniEnv: { CLIMANAGER_ALLOW_HOOK_INSTALL: '1' } })
})
