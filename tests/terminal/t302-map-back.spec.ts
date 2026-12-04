import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow, type LaunchResult } from './helpers'

/**
 * T302 — fb-1204 71fef679 «센터 세션하였을때, 이전이 있어야할듯함».
 *
 * The Map keeps the centres it had (memory only). From All sessions: double-click the lead → Around the lead,
 * ‹ «Back to All sessions (⌫)»; double-click its worker → Around the worker, ‹ «Back to <lead>». ⌫ on the map goes
 * back to the lead, ‹ to All sessions; then nothing is left and ‹ is disabled. Around ▾ (the picker) is a centre change
 * too. ⌫ in the Find box deletes a character and does not go back.
 *
 * Fails on the code before this change: there is no `[data-map-back]`.
 * T302_SHOTS=<dir> + T302_LABEL leave captures.
 */

const SHOTS = process.env.T302_SHOTS
const LABEL = process.env.T302_LABEL ?? 'after'
const CHIEF = 'b-chief'
const LEAD = 'b-lead'
const WORKER = 'b-worker'
const OTHER = 'b-other'

let ctx: LaunchResult | null = null
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
})

const map = (page: Page) => page.locator('[data-map-page][data-active="true"]')
const back = (page: Page) => page.locator('[data-map-page] [data-map-back]')
const around = (page: Page) => map(page).getAttribute('data-map-around')

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(300)
    await page.screenshot({ path: path.join(SHOTS, `${LABEL}-${name}.png`) })
}

test('T302 the Map goes back to the centre before: ‹ and ⌫', async () => {
    test.setTimeout(120_000)
    ctx = await launchAppWithWorkspaces(
        [{
            id: 'w-t302',
            name: 'T302 back',
            path: fs.mkdtempSync(path.join(os.tmpdir(), 't302-')),
            sessions: [{ id: CHIEF, name: '총괄' }, { id: LEAD, name: '이벤트 팀장' }, { id: WORKER, name: '이벤트 웹' }, { id: OTHER, name: 'scratch' }]
        }],
        {
            settings: { showHomeWorkspace: false, showSessionStatus: false },
            config: {
                sessionRelations: [
                    { from: CHIEF, to: LEAD, kind: 'opened', at: 1 },
                    { from: LEAD, to: WORKER, kind: 'opened', at: 2 }
                ]
            }
        }
    )
    const { page, app } = ctx
    await resizeMainWindow(app, 1280, 800)
    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="map"]').click()
    await expect(map(page)).toBeVisible()
    await expect(back(page)).toBeDisabled()

    await page.locator(`[data-map-node="${LEAD}"]`).dblclick()
    await expect.poll(() => around(page)).toBe(LEAD)
    await expect(back(page)).toBeEnabled()
    await expect(back(page)).toHaveAttribute('title', 'Back to All sessions (⌫)')

    await page.locator(`[data-map-node="${WORKER}"]`).dblclick()
    await expect.poll(() => around(page)).toBe(WORKER)
    await expect(back(page)).toHaveAttribute('title', 'Back to 이벤트 팀장 (⌫)')
    await shot(page, 'around-worker')

    // a menu over the Map has the keyboard: ⌫ does not move the map behind it (#278 review 1)
    await page.locator(`[data-map-node="${WORKER}"]`).click({ button: 'right' })
    await expect(page.locator('[data-sidebar-menu="session"]')).toBeVisible()
    await page.keyboard.press('Backspace')
    await page.waitForTimeout(200)
    expect(await around(page)).toBe(WORKER)
    await page.keyboard.press('Escape')
    await expect(page.locator('[data-sidebar-menu="session"]')).toHaveCount(0)
    // a held ⌫'s repeats are not presses (#278 review 2)
    await page.evaluate(() => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', code: 'Backspace', repeat: true, bubbles: true, cancelable: true })))
    await page.waitForTimeout(200)
    expect(await around(page)).toBe(WORKER)
    // Ctrl+F on a Mac is the terminal's, not the Map's find (#278 review 3)
    await page.locator('[data-map-page] [data-map-status]').click()
    await page.keyboard.press('Control+f')
    expect(await page.evaluate(() => document.activeElement?.hasAttribute('data-map-find-input') ?? false)).toBe(false)

    // ⌫ on the map (the focus on the pill that was double-clicked)
    await page.locator(`[data-map-node="${WORKER}"]`).focus()
    await page.keyboard.press('Backspace')
    await expect.poll(() => around(page)).toBe(LEAD)
    await expect(back(page)).toHaveAttribute('title', 'Back to All sessions (⌫)')
    await shot(page, 'back-lead')

    // ⌫ in the Find box deletes, and stays
    const find = page.locator('[data-map-page] [data-map-find-input]')
    await find.fill('abc')
    await find.press('Backspace')
    await expect(find).toHaveValue('ab')
    expect(await around(page)).toBe(LEAD)
    await find.fill('')

    // ‹
    await back(page).click()
    await expect.poll(() => around(page)).toBeNull()
    await expect(back(page)).toBeDisabled()
    // nothing left: ⌫ does nothing (and the Map stays in front)
    await page.locator('[data-map-page] [data-map-status]').click()
    await page.keyboard.press('Backspace')
    await expect(map(page)).toBeVisible()
    expect(await around(page)).toBeNull()

    // the picker is a centre change too
    await page.locator(`[data-map-node="${WORKER}"]`).dblclick()
    await expect.poll(() => around(page)).toBe(WORKER)
    await page.locator('[data-map-scope-around]').click()
    await page.locator(`[data-map-around-option="${OTHER}"]`).click()
    await expect.poll(() => around(page)).toBe(OTHER)
    await expect(back(page)).toHaveAttribute('title', 'Back to 이벤트 웹 (⌫)')
    await back(page).click()
    await expect.poll(() => around(page)).toBe(WORKER)
    await back(page).click()
    await expect.poll(() => around(page)).toBeNull()
})
