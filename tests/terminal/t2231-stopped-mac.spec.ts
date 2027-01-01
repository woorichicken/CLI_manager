import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { APP_ROOT } from './helpers'
import { withTwoMacs } from './fixtures/two-macs'

/**
 * T2231 — the other Mac's app is killed: this Mac's Inbox says so once, though that Mac is listed under two names, and
 * takes it back when the app there answers again. `T2231_SHOTS=<dir>` leaves pictures; `T2231_BEFORE=1` takes them on an
 * older build and stops.
 */

const SHOTS = process.env.T2231_SHOTS
const LABEL = process.env.T2231_LABEL ?? 'after'
const BEFORE_ONLY = process.env.T2231_BEFORE === '1'

async function shot(page: Page, scene: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(500)
    await page.screenshot({ path: path.join(SHOTS, `${LABEL}-${scene}.png`) })
}

test('T2231 app: the app on another Mac is killed, and comes back', async () => {
    test.setTimeout(180_000)
    let again: ElectronApplication | null = null
    try {
        await withTwoMacs(undefined, async ({ mini, mac, miniHome }) => {
            const { page } = mac
            const inbox = page.getByTestId('inbox-page')
            const row = page.locator('[data-inbox-request]')
            await page.getByTestId('inbox-button').first().click()
            await expect(inbox).toBeVisible()
            await expect(row).toHaveCount(0)
            // heard from at least once: of a Mac that never answered nothing is said
            await expect.poll(() => page.evaluate(() => window.api.getResourceMacs().then(({ others }) => others.map((other) => other.name))), { timeout: 20_000 }).toContain('Mini')

            const gone = new Promise((resolve) => mini.app.process().once('exit', resolve))
            mini.app.process().kill('SIGKILL')
            await gone
            if (BEFORE_ONLY) {
                await page.waitForTimeout(15_000)
                return shot(page, 'inbox-1200')
            }
            await expect(row).toHaveCount(1, { timeout: 40_000 })
            await expect(row).toContainText('stopped without being quit')
            await expect(row).toContainText('Mini')
            await expect(inbox.getByText('This session is closed')).toHaveCount(0)
            await page.waitForTimeout(4_000)
            await expect(row).toHaveCount(1)
            await shot(page, 'inbox-1200')

            again = await electron.launch({
                args: [path.join(APP_ROOT, 'out/main/index.js')],
                env: { ...process.env, CLIMANGER_TEST_USERDATA: mini.userDataDir, CLIMANGER_TEST_HEADLESS: '1', HOME: miniHome, CLIMANAGER_HOME: path.join(miniHome, '.climanager'), CLIMANAGER_TEST_PTY_DAEMON: '1', CLIMANAGER_TEST_MAC_NAME: 'Mini' } as Record<string, string>
            })
            await expect(row).toHaveCount(0, { timeout: 40_000 })
        }, { macEnv: { CLIMANAGER_TEST_MAC_STOPPED_MS: '3000' } })
    } finally {
        await (again as ElectronApplication | null)?.close().catch(() => undefined)
    }
})
