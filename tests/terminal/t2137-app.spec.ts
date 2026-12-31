import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { writeBot } from './fixtures/bot-homes'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow, type LaunchResult } from './helpers'

/**
 * T2137 — in the app: a saved file without the setting lists the bots that are awake; the sleeping ones are found in the
 * Bots tab and by Work's find; Settings › Sidebar lists them again. No bot is woken.
 * T2137_SHOTS=<folder> · T2137_LABEL save captures; T2137_BEFORE=1 only takes the first (an older build).
 */

const SHOTS = process.env.T2137_SHOTS ?? ''
const LABEL = process.env.T2137_LABEL ?? 'after'
const AWAKE = ['harbor', 'lantern']
const ASLEEP = ['anchor', 'compass', 'meadow', 'willow']

let ctx: LaunchResult | null = null
const temp: string[] = []
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    for (const dir of temp.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.screenshot({ path: path.join(SHOTS, `${name}-${LABEL}.png`) })
}

test('T2137 the sidebar without the bots that are asleep, the ways to them, and the switch', async () => {
    test.setTimeout(120_000)
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't2137-')))
    temp.push(dir)
    const homes = new Map([...AWAKE, ...ASLEEP].map((name) => [name, writeBot(path.join(dir, 'bots'), name)]))
    ctx = await launchAppWithWorkspaces([
        { id: 'studio', name: 'Studio', path: dir, sessions: [{ id: 'studio-1', name: 'Garden plan' }] },
        ...AWAKE.map((name) => ({ id: `ws-${name}`, name, path: homes.get(name)!, sessions: [{ id: `b-${name}`, name, bot: name }] }))
    ], { env: { CLIMANAGER_HOME: dir, HOME: dir }, settings: { showHomeWorkspace: false, showAsleepBots: undefined, portFilter: { enabled: true, minPort: 65535, maxPort: 65535 } } })
    const { page, app, userDataDir } = ctx
    await resizeMainWindow(app, 1200, 800)
    const names = (): Promise<Array<string | null>> => page.locator('[data-sidebar-bot]').evaluateAll((rows) => rows.map((row) => row.getAttribute('data-sidebar-bot')))
    await expect(page.locator('[data-sidebar-bot="lantern"]')).toHaveAttribute('data-state', 'awake', { timeout: 15_000 })
    await shot(page, 'sidebar')
    if (process.env.T2137_BEFORE === '1') return
    expect(await names()).toEqual(AWAKE)

    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="bots"]').click()
    for (const name of ASLEEP) await expect(page.locator(`[data-bots-page-row="${name}"]`)).toBeVisible()
    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="board"]').click()
    await page.getByLabel('Find bots or sessions').fill('will')
    await expect(page.locator('[data-board-page]').getByText('willow', { exact: true })).toBeVisible()
    await page.getByLabel('Find bots or sessions').fill('')

    const settings = async (): Promise<void> => {
        await page.locator('button[title^="Settings"]').first().click()
        await page.getByTestId('settings-category-sidebar').click()
    }
    await settings()
    const toggle = page.getByTestId('settings-show-asleep-bots')
    await expect(toggle).toHaveAttribute('aria-checked', 'false')
    await toggle.scrollIntoViewIfNeeded()
    await shot(page, 'setting')
    await toggle.click()
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect.poll(names).toEqual([...AWAKE, ...ASLEEP].sort())
    expect(JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8')).settings.showAsleepBots).toBe(true)

    await settings()
    await page.getByTestId('settings-show-bots').click()
    await expect(toggle).toBeDisabled()
})
