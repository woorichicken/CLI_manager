import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow, type LaunchResult } from './helpers'

/**
 * T301 — fb-1204 cc5b1e47 «(Map) 내부에서 검색 가능했으면».
 *
 * A chief with 30 sessions under it: the column runs past the window, so a match can be off screen. Find in the Map
 * (toolbar box): matching pills outlined (`data-map-found="match"`), the current one stronger (`current`), the rest
 * dimmed (`other`), «1 / 3». Enter → the next match, scrolled into the middle of the map, the focus still in the box
 * and the Map still in front (a focused pill would take Enter as a press and leave); ⇧Enter → back; at 200% zoom the
 * match is still scrolled into view. Esc empties the box first (the Map stays); ⌘F from the map puts the focus back in
 * the box. Around › List (its own name filter) has no Find box.
 *
 * Fails on the code before this change: there is no `[data-map-find-input]`.
 * T301_SHOTS=<dir> + T301_LABEL leave captures.
 */

const SHOTS = process.env.T301_SHOTS
const LABEL = process.env.T301_LABEL ?? 'after'
const CHIEF = 'f-chief'
const workers = Array.from({ length: 30 }, (_, i) => ({ id: `f-w${String(i).padStart(2, '0')}`, name: i % 10 === 7 ? `needle ${i} 이벤트` : `worker ${i}` }))
const NEEDLES = workers.filter(w => w.name.startsWith('needle')).map(w => w.id)

let ctx: LaunchResult | null = null
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
})

const map = (page: Page) => page.locator('[data-map-page][data-active="true"]')
const findInput = (page: Page) => page.locator('[data-map-page] [data-map-find-input]')
const found = (page: Page, state: string) => page.locator(`[data-map-page] [data-map-found="${state}"]`).evaluateAll(els => els.map(el => el.getAttribute('data-map-node')))
const inputFocused = (page: Page) => page.evaluate(() => document.activeElement?.hasAttribute('data-map-find-input') ?? false)
/** The pill sits inside the map's scroll box on screen. */
const inView = (page: Page, id: string) => page.evaluate((nodeId) => {
    const box = document.querySelector('[data-map-page][data-active="true"] [data-map-scroll]')!.getBoundingClientRect()
    const pill = document.querySelector(`[data-map-page][data-active="true"] [data-map-node="${nodeId}"]`)!.getBoundingClientRect()
    return pill.top >= box.top && pill.bottom <= box.bottom && pill.left >= box.left && pill.right <= box.right
}, id)

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(300)
    await page.screenshot({ path: path.join(SHOTS, `${LABEL}-${name}.png`) })
}

test('T301 Find in the Map outlines the matches and Enter walks them, scrolled into view', async () => {
    test.setTimeout(150_000)
    ctx = await launchAppWithWorkspaces(
        [{
            id: 'w-t301',
            name: 'T301 find',
            path: fs.mkdtempSync(path.join(os.tmpdir(), 't301-')),
            sessions: [{ id: CHIEF, name: '총괄' }, ...workers]
        }],
        {
            settings: { showHomeWorkspace: false, showSessionStatus: false },
            config: { sessionRelations: workers.map((w, i) => ({ from: CHIEF, to: w.id, kind: 'opened', at: 1 + i })) }
        }
    )
    const { page, app } = ctx
    await resizeMainWindow(app, 1280, 800)
    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="map"]').click()
    await expect(map(page)).toBeVisible()
    await expect(findInput(page)).toBeVisible()
    await shot(page, 'map-1280')

    // the box keeps its width at the first letter: the map below does not move while typing (1329 = the report's width)
    await resizeMainWindow(app, 1329, 800)
    const mapTop = () => page.locator('[data-map-page] [data-map-scroll]').evaluate(el => el.getBoundingClientRect().top)
    const emptyTop = await mapTop()
    await findInput(page).fill('n')
    await page.waitForTimeout(150)
    expect(await mapTop()).toBe(emptyTop)
    await findInput(page).fill('')
    await resizeMainWindow(app, 1280, 800)

    // the last needle is off screen before any find
    const last = NEEDLES[NEEDLES.length - 1]
    expect(await inView(page, last)).toBe(false)

    await findInput(page).fill('needle')
    await expect(page.locator('[data-map-find-count]')).toHaveText('1 / 3')
    expect(await found(page, 'current')).toEqual([NEEDLES[0]])
    expect((await found(page, 'match')).sort()).toEqual(NEEDLES.slice(1).sort())
    expect((await found(page, 'other')).length).toBe(workers.length + 1 - NEEDLES.length)
    expect(await page.locator(`[data-map-node="${CHIEF}"]`).evaluate(el => getComputedStyle(el).opacity)).toBe('0.35')
    await shot(page, 'find-1')

    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await expect(page.locator('[data-map-find-count]')).toHaveText('3 / 3')
    expect(await found(page, 'current')).toEqual([last])
    await expect.poll(() => inView(page, last)).toBe(true)
    expect(await inputFocused(page)).toBe(true)
    await expect(map(page)).toBeVisible()
    await shot(page, 'find-3')

    // round the end, and back
    await page.keyboard.press('Enter')
    await expect(page.locator('[data-map-find-count]')).toHaveText('1 / 3')
    await expect.poll(() => inView(page, NEEDLES[0])).toBe(true)
    await page.keyboard.press('Shift+Enter')
    await expect(page.locator('[data-map-find-count]')).toHaveText('3 / 3')
    await expect.poll(() => inView(page, last)).toBe(true)

    // two words, Hangul
    await findInput(page).fill('needle 이벤트 17')
    await expect(page.locator('[data-map-find-count]')).toHaveText('1 / 1')
    await findInput(page).fill('nothing here')
    await expect(page.locator('[data-map-find-count]')).toHaveText('No match')
    expect((await found(page, 'other')).length).toBe(0)

    // zoomed in: the match still comes into view
    await findInput(page).fill('')
    await page.locator('[data-map-zoom-in]').click()
    await page.locator('[data-map-zoom-in]').click()
    await page.locator('[data-map-zoom-in]').click()
    await expect.poll(() => page.locator('[data-map-canvas]').getAttribute('data-map-zoom')).not.toBe('1')
    await findInput(page).fill('needle')
    await findInput(page).press('Enter')
    await findInput(page).press('Enter')
    await expect.poll(() => inView(page, last)).toBe(true)
    await shot(page, 'find-zoomed')

    // Esc: the text first, the Map stays; ⌘F from the map focuses the box again
    await findInput(page).press('Escape')
    await expect(findInput(page)).toHaveValue('')
    await expect(map(page)).toBeVisible()
    await page.locator('[data-map-page] [data-map-status]').click()
    expect(await inputFocused(page)).toBe(false)
    await page.keyboard.press('Meta+f')
    await expect.poll(() => inputFocused(page)).toBe(true)
    // empty box: Esc goes back to the session tab as anywhere on the Map
    await page.keyboard.press('Escape')
    await expect(map(page)).toHaveCount(0)

    // Around › List: no Find box (it has its own name filter)
    await page.locator('[data-page-tab="app:map"]').click()
    await page.locator(`[data-map-node="${CHIEF}"]`).dblclick()
    await expect(map(page)).toHaveAttribute('data-map-around', CHIEF)
    await expect(findInput(page)).toBeVisible()
    await page.locator('[data-map-view-option="list"]').click()
    await expect(findInput(page)).toHaveCount(0)
})
