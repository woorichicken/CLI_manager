import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow, type LaunchResult } from './helpers'

/**
 * T1070 — the Map's «All sessions | Around …» switch has two halves of one width (report 744e25cc), whatever the session
 * in the middle is called. `T1070_SHOTS=<dir>`, `T1070_LABEL`.
 */

let ctx: LaunchResult | null = null
let home = ''
test.beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t1070-')) })
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    fs.rmSync(home, { recursive: true, force: true })
})

const LONG = 'Quarterly storefront migration and checkout rewrite, second round'

async function shot(page: Page, name: string): Promise<void> {
    if (!process.env.T1070_SHOTS) return
    fs.mkdirSync(process.env.T1070_SHOTS, { recursive: true })
    await page.waitForTimeout(300)
    await page.screenshot({ path: path.join(process.env.T1070_SHOTS, `${process.env.T1070_LABEL ?? 'after'}-${name}-dark.png`) })
}

test('T1070 both halves are as wide as each other, in every state and at every width', async () => {
    ctx = await launchAppWithWorkspaces([{ id: 'ws', name: 'Store', path: home, sessions: [
        { id: 's-long', name: LONG },
        { id: 's-short', name: 'QA' }
    ] }], { settings: { showHomeWorkspace: false }, env: { CLIMANAGER_HOME: home } })
    const { app, page } = ctx
    await resizeMainWindow(app, 1200, 800)
    await page.getByText('QA', { exact: true }).first().click()
    await page.keyboard.press('Meta+5')
    const map = page.locator('[data-map-page]')
    const all = map.locator('[data-map-scope-all]')
    const around = map.locator('[data-map-scope-around]')
    const middle = map.locator('[data-map-around-name]')
    const widths = async (): Promise<[number, number, number]> => {
        const [a, b, whole] = await Promise.all([all, around, map.locator('[data-map-scope]')].map((l) => l.boundingBox()))
        return [a!.width, b!.width, whole!.width]
    }
    const seen: Record<string, [number, number, number]> = {}

    await expect(around).toHaveText('Around this session')
    seen.all = await widths()
    await shot(page, 'map-all')
    await around.click()
    await expect(middle).toHaveText('QA')
    seen.short = await widths()
    await around.click()
    await shot(page, 'map-around-picker')
    await map.locator('[data-map-around-option="s-long"]').click()
    await expect(middle).toHaveText(LONG)
    seen.long = await widths()
    await shot(page, 'map-around-long')
    expect.soft(await around.getAttribute('title'), 'a name the half cuts is in the tooltip').toContain(LONG)
    await resizeMainWindow(app, 900, 800)
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(900)
    seen.long900 = await widths()
    await shot(page, 'map-around-long-900')

    for (const [state, [a, b, whole]] of Object.entries(seen)) {
        expect.soft(Math.abs(a - b), `${state}: ${a} and ${b}`).toBeLessThan(1)
        expect.soft(whole, `${state}: a long name does not push the rest of the row away`).toBeLessThanOrEqual(seen.long[2])
    }
    const fits = await map.locator('[data-map-toolbar]').evaluate((el) => el.scrollWidth <= el.clientWidth)
    expect(fits).toBe(true)
})
