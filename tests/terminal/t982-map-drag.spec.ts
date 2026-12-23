import { test, expect, Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, resizeMainWindow } from './helpers'

/**
 * T982 — 「드래그 & 위치 변경 있으면 좋을듯함.」 (f08ae18b): dragging an empty spot of the Map moves it.
 *
 * Real mouse. The map follows the hand both ways and stops with the button; a press that barely moves is no drag; a drag
 * that starts on a pill moves nothing, and that pill's click still opens its panel, its double-click still centres.
 * Nothing on the map is selected. A map that fits its box shows no grab hand. Fails on the build before: nothing moves.
 * `T982_SHOTS=<dir>` keeps `<T982_LABEL>-map-start.png` and `-map-dragged.png`.
 */

const SHOTS = process.env.T982_SHOTS
const LABEL = process.env.T982_LABEL ?? 'after'
const TEAMS = ['Shop', 'Blog', 'Billing', 'Search', 'Mobile']

let ctx: LaunchResult | null = null
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
})

const scroller = (page: Page) => page.locator('[data-map-scroll]')
const at = (page: Page) => scroller(page).evaluate((el) => ({ left: Math.round(el.scrollLeft), top: Math.round(el.scrollTop) }))

/** A point of the box with nothing but the map under it. */
const emptySpot = (page: Page) => scroller(page).evaluate((el) => {
    const box = el.getBoundingClientRect()
    for (let y = box.top + el.clientHeight * 0.55; y < box.top + el.clientHeight - 20; y += 9) {
        for (let x = box.left + el.clientWidth * 0.55; x < box.left + el.clientWidth - 20; x += 17) {
            const under = document.elementFromPoint(x, y)
            if (under && el.contains(under) && !under.closest('button')) return { x, y }
        }
    }
    throw new Error('no empty spot')
})

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.screenshot({ path: path.join(SHOTS, `${LABEL}-map-${name}.png`) })
}

test('T982 dragging an empty spot moves the Map', async () => {
    test.setTimeout(120_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 't982-'))
    const sessions = [{ id: 'chief', name: 'Chief' }]
    const relations: Array<{ from: string; to: string; kind: string; at: number }> = []
    TEAMS.forEach((team, t) => {
        const lead = `lead-${t}`
        sessions.push({ id: lead, name: `${team} lead` })
        relations.push({ from: 'chief', to: lead, kind: 'opened', at: t + 1 })
        for (let w = 0; w < 5; w++) {
            sessions.push({ id: `${lead}-${w}`, name: `${team} worker ${w + 1}` })
            relations.push({ from: lead, to: `${lead}-${w}`, kind: 'opened', at: 10 * (t + 1) + w })
        }
    })
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w-t982', name: 'Company', path: home, sessions }],
        {
            settings: { showHomeWorkspace: false, showSessionStatus: false, portMonitorEnabled: false },
            config: { sessionRelations: relations },
            // the pictures hold nothing of this Mac's: no bots, no usage
            env: { CLIMANAGER_HOME: path.join(home, 'clim'), CODEX_HOME: path.join(home, 'codex') }
        }
    )
    const { app, page } = ctx
    await resizeMainWindow(app, 1200, 800)
    await page.locator('[data-session-item="chief"]').first().click()
    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="map"]').click()
    const pill = (id: string) => page.locator(`[data-map-page] [data-map-node="${id}"]`)
    await expect(pill('lead-0')).toBeVisible({ timeout: 15_000 })
    // wider and taller than its box
    for (let i = 0; i < 3; i++) await page.locator('[data-map-zoom-controls] button').last().click()
    await scroller(page).evaluate((el) => { el.scrollLeft = 60; el.scrollTop = 60 })
    await expect.poll(() => at(page)).toEqual({ left: 60, top: 60 })
    await shot(page, 'start')

    const from = await emptySpot(page)
    await page.mouse.move(from.x, from.y)
    expect.soft(await scroller(page).evaluate((el) => getComputedStyle(el).cursor)).toBe('grab')
    await page.mouse.down()
    await page.mouse.move(from.x - 40, from.y - 90, { steps: 4 })
    expect.soft(await scroller(page).evaluate((el) => getComputedStyle(el).cursor)).toBe('grabbing')
    await page.mouse.move(from.x - 50, from.y - 220, { steps: 6 })
    await shot(page, 'dragged')
    expect(await at(page), 'the map follows the hand').toEqual({ left: 110, top: 280 })
    await page.mouse.up()
    await page.mouse.move(from.x + 80, from.y - 80)
    expect(await at(page), 'and stops with the button').toEqual({ left: 110, top: 280 })
    expect(await page.evaluate(() => String(getSelection()))).toBe('')

    // an unsteady press is no drag
    const spot = await emptySpot(page)
    await page.mouse.move(spot.x, spot.y)
    await page.mouse.down()
    await page.mouse.move(spot.x + 2, spot.y + 2)
    await page.mouse.up()
    expect(await at(page)).toEqual({ left: 110, top: 280 })

    // from a pill: nothing moves; its click and double-click are its own
    const visible = await page.locator('[data-map-page] [data-map-node]').evaluateAll((pills) => {
        const area = document.querySelector('[data-map-scroll]')!.getBoundingClientRect()
        const whole = pills.find((p) => { const b = p.getBoundingClientRect(); return b.top > area.top + 120 && b.bottom < area.bottom - 120 && b.left > area.left && b.right < area.right })
        return whole!.getAttribute('data-map-node')!
    })
    const b = (await pill(visible).boundingBox())!
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
    await page.mouse.down()
    await page.mouse.move(b.x + b.width / 2 + 60, b.y + b.height / 2 + 60, { steps: 4 })
    await page.mouse.up()
    expect(await at(page)).toEqual({ left: 110, top: 280 })
    await expect(page.locator('[data-session-peek]')).toHaveCount(0)
    await pill(visible).click()
    await expect(page.locator(`[data-session-peek="${visible}"]`)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator('[data-session-peek]')).toHaveCount(0)
    await pill(visible).dblclick()
    await expect(page.locator('[data-map-page]')).toHaveAttribute('data-map-around', visible)

    // around one worker the map fits: no hand, and a drag does nothing
    await page.locator('[data-map-zoom-reset]').click()
    await expect.poll(() => scroller(page).evaluate((el) => el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth)).toBe(true)
    const calm = await emptySpot(page)
    await page.mouse.move(calm.x, calm.y)
    expect(await scroller(page).evaluate((el) => getComputedStyle(el).cursor)).not.toBe('grab')
})
