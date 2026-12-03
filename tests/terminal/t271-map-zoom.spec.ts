import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow, type LaunchResult } from './helpers'

/**
 * T271 — fb-1203 942dddd9 «확대 / 축소 필요함» on the Map tab.
 *
 * ⌘+ / ⌘- / ⌘0 zoom the Map while the focus is in it (keys through main — `webContents.sendInputEvent`, as T54 · T209);
 * the terminals keep their font then, and with the focus outside the Map the same keys zoom the terminals as before.
 * The − 100% + buttons at the bottom right step and reset; ⌘ + the real mouse wheel zooms smoothly. The zoom scales the
 * drawing and its scroll box together (the layout stays — a pill's box grows by the zoom); clicking a pill still goes
 * to the session. The zoom is kept while the app runs: the Map closed and opened again shows the same zoom.
 *
 * Fails on the code before this change: there are no zoom controls and ⌘+ zooms the terminal under the Map.
 * FB1203_SHOTS=<dir> + FB1203_LABEL save the Map at 100% and zoomed.
 */

const SHOTS = process.env.FB1203_SHOTS
const LABEL = process.env.FB1203_LABEL ?? 'after'
const CHIEF = 'z-chief'
const LEAD = 'z-lead'
const WORK = 'z-work'

let ctx: LaunchResult | null = null
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
})

async function key(c: LaunchResult, keyCode: string): Promise<void> {
    await c.app.evaluate(({ BrowserWindow }, code) => {
        const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().includes('index.html')) ?? BrowserWindow.getAllWindows()[0]
        win.webContents.sendInputEvent({ type: 'keyDown', keyCode: code, modifiers: ['meta'] })
        win.webContents.sendInputEvent({ type: 'keyUp', keyCode: code, modifiers: ['meta'] })
    }, keyCode)
    await c.page.waitForTimeout(250)
}

const fontSize = (page: Page, id: string): Promise<number | null> =>
    page.evaluate((sessionId) => (window as unknown as { __termDebug: { fontSize: (id: string) => number | null } }).__termDebug.fontSize(sessionId), id)
const zoomOf = async (page: Page): Promise<number> => Number(await page.locator('[data-map-page] [data-map-canvas]').getAttribute('data-map-zoom'))
const pillBox = async (page: Page, id: string) => (await page.locator(`[data-map-page] [data-map-node="${id}"]`).boundingBox())!

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(300)
    await page.screenshot({ path: path.join(SHOTS, `${LABEL}-${name}-1280.png`) })
}

test('T271 Map zoom: keys only with the focus in the Map, the buttons, ⌘ wheel; terminals keep their font', async () => {
    test.setTimeout(150_000)
    ctx = await launchAppWithWorkspaces(
        [{
            id: 'w-t271',
            name: 'T271 map',
            path: fs.mkdtempSync(path.join(os.tmpdir(), 't271-')),
            sessions: [{ id: CHIEF, name: 'Chief' }, { id: LEAD, name: 'Lead one' }, { id: WORK, name: 'Worker under the lead' }]
        }],
        {
            settings: { showHomeWorkspace: false, showSessionStatus: false },
            config: {
                sessionRelations: [
                    { from: CHIEF, to: LEAD, kind: 'opened', at: 1 },
                    { from: LEAD, to: WORK, kind: 'opened', at: 2 }
                ]
            }
        }
    )
    const c = ctx
    const { page, app } = c
    await resizeMainWindow(app, 1280, 800)
    await page.locator(`[data-session-item="${CHIEF}"]`).first().click()
    await page.waitForTimeout(400)
    const startFont = (await fontSize(page, CHIEF))!

    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="map"]').click()
    const map = page.locator('[data-map-page]')
    await expect(map).toHaveAttribute('data-active', 'true')
    await expect(page.locator(`[data-map-page] [data-map-node="${LEAD}"]`)).toBeVisible()
    await shot(page, 'map-100')
    const controls = page.locator('[data-map-zoom-controls]')
    await expect(controls).toBeVisible()
    await expect(page.locator('[data-map-zoom-reset]')).toHaveText('100%')
    expect(await zoomOf(page)).toBe(1)
    const base = await pillBox(page, LEAD)

    // the page has the focus (it took it on opening): ⌘+ twice zooms the Map, not the terminal
    await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('[data-map-page]')))).toBe(true)
    await key(c, '=')
    await key(c, '=')
    expect(await zoomOf(page)).toBe(1.25)
    await expect(page.locator('[data-map-zoom-reset]')).toHaveText('125%')
    expect(await fontSize(page, CHIEF), 'the terminal keeps its font').toBe(startFont)
    const zoomed = await pillBox(page, LEAD)
    expect(zoomed.width / base.width).toBeCloseTo(1.25, 1)
    expect(zoomed.height / base.height).toBeCloseTo(1.25, 1)
    await shot(page, 'map-125')
    // the scroll box grows with the drawing
    const canvas = (await page.locator('[data-map-page] [data-map-canvas]').boundingBox())!
    expect(canvas.width).toBeGreaterThan(base.width)

    // ⌘0 back to 100%, ⌘- out
    await key(c, '0')
    expect(await zoomOf(page)).toBe(1)
    await key(c, '-')
    expect(await zoomOf(page)).toBe(0.9)
    expect(await fontSize(page, CHIEF)).toBe(startFont)

    // the buttons: + steps, the middle resets, − steps
    await page.locator('[data-map-zoom-in]').click()
    expect(await zoomOf(page)).toBe(1)
    await page.locator('[data-map-zoom-in]').click()
    expect(await zoomOf(page)).toBe(1.1)
    await page.locator('[data-map-zoom-reset]').click()
    expect(await zoomOf(page)).toBe(1)
    await page.locator('[data-map-zoom-out]').click()
    expect(await zoomOf(page)).toBe(0.9)
    await page.locator('[data-map-zoom-reset]').click()

    // ⌘ + the real wheel over the map: in, smoothly; the plain wheel only scrolls
    const scroll = page.locator('[data-map-page] [data-map-scroll]')
    const area = (await scroll.boundingBox())!
    await page.mouse.move(area.x + 200, area.y + 100)
    await page.mouse.wheel(0, 120)
    expect(await zoomOf(page), 'a plain wheel does not zoom').toBe(1)
    await page.keyboard.down('Meta')
    await page.mouse.wheel(0, -120)
    await page.keyboard.up('Meta')
    await expect.poll(() => zoomOf(page)).toBeGreaterThan(1)
    const wheeled = await zoomOf(page)
    expect(wheeled).toBeLessThan(1.5)
    expect(await fontSize(page, CHIEF)).toBe(startFont)

    // at 200%: the hover card opens beside its pill, a double-click centres the map, a click still goes there
    await page.locator('[data-map-zoom-reset]').click()
    await key(c, '=')
    for (let i = 0; i < 6 && (await zoomOf(page)) < 2; i++) await key(c, '=')
    expect(await zoomOf(page)).toBe(2)
    const lead = page.locator(`[data-map-page] [data-map-node="${LEAD}"]`)
    await lead.scrollIntoViewIfNeeded()
    await lead.hover()
    const card = page.locator('[data-map-page] [data-map-card-place]')
    await expect(card).toBeVisible()
    const pill2 = (await lead.boundingBox())!
    const cardBox = (await card.boundingBox())!
    const beside = cardBox.x >= pill2.x + pill2.width - 1 || cardBox.x + cardBox.width <= pill2.x + 1
    expect(beside, 'the card is beside the pill, not over it').toBe(true)
    expect(Math.abs(cardBox.y - (pill2.y + pill2.height / 2)), 'the card starts at the pill').toBeLessThan(cardBox.height)

    // wheel anchor: two ⌘ wheel steps before a render both land, and the point under the pointer stays put
    const atPointer = { x: pill2.x + pill2.width / 2, y: pill2.y + pill2.height / 2 }
    await page.evaluate(({ x, y }) => {
        const body = document.querySelector('[data-map-page] [data-map-scroll]')!
        for (let i = 0; i < 2; i++) body.dispatchEvent(new WheelEvent('wheel', { deltaY: -40, clientX: x, clientY: y, metaKey: true, bubbles: true, cancelable: true }))
    }, atPointer)
    const expected = Math.round(2 * Math.exp(0.08) * Math.exp(0.08) * 1000) / 1000
    await expect.poll(() => zoomOf(page)).toBeCloseTo(expected, 1)
    expect(Math.abs((await zoomOf(page)) - expected), 'both steps landed').toBeLessThan(0.01)
    const after = (await lead.boundingBox())!
    expect(Math.abs(after.x + after.width / 2 - atPointer.x), 'the pill stayed under the pointer').toBeLessThanOrEqual(3)

    // a double-click centres the map on that session at this zoom
    await page.mouse.move(after.x + after.width / 2, after.y + after.height / 2)
    await page.mouse.dblclick(after.x + after.width / 2, after.y + after.height / 2)
    await expect(map).toHaveAttribute('data-map-around', LEAD)
    await page.locator('[data-map-page] [data-map-scope-all]').click()
    await expect(map).not.toHaveAttribute('data-map-around', LEAD)

    // closed and opened again: the same zoom (memory)
    const kept = await zoomOf(page)
    await page.locator('[data-page-tab-close="app:map"]').click()
    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="map"]').click()
    await expect(map).toHaveAttribute('data-active', 'true')
    expect(await zoomOf(page)).toBe(kept)
    // a pill clicked at this zoom opens its session beside the map (fb-1203 b943c54c), and «Go to session» goes there;
    // behind the Map now, the keys zoom the terminal as before
    const goViaPanel = async (): Promise<void> => {
        await page.locator(`[data-map-page] [data-map-node="${LEAD}"]`).click()
        await page.locator(`[data-session-peek="${LEAD}"] [data-testid="chat-thread-open-session"]`).click()
        await expect(map).not.toHaveAttribute('data-active', 'true')
    }
    await goViaPanel()
    await page.locator('[data-page-tab="app:map"]').click()
    await page.locator('[data-map-zoom-reset]').click()
    await goViaPanel()
    await page.locator(`[data-session-id="${LEAD}"] .xterm`).click()
    await key(c, '=')
    await expect.poll(() => fontSize(page, LEAD)).toBeGreaterThan(startFont)
    expect(await zoomOf(page), 'the Map behind keeps its zoom').toBe(1)
})
