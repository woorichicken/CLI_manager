import { test, expect, Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, resizeMainWindow, LaunchResult, openMapAround } from './helpers'

/**
 * T253 — the Map tab's nits from the agent visualisation review and the blind QA (r3-pr5, ④), in the real app.
 *
 * Seeded as the blind QA's shop: Release planning → Web lead → Cart bug; API lead opened Rate limiter fix, which was
 * then dragged under Cart bug by hand; Rate limiter fix opened a load test.
 * - blind (a): the header's ↰ on Rate limiter fix names Cart bug — the session «Around» shows above it — not API lead.
 * - blind (b): the filter's parts add up to All (Above 3 · Beside 0 · Below 1 · Also related 1 = All 5); Also related
 *   lists API lead, in the List and on the Map.
 * - the legend names every kind of line the view draws.
 * - ⌥ double-click opens the session beside once and does not re-centre the map.
 * - the hover card of the lowest pill stays inside the canvas (it grew the scroll area).
 * - the List sent behind the sessions comes back fresh (its name filter used to stay).
 * - #249 review: a session with no relations, Around · Map — its card stays inside a canvas only one pill tall (it
 *   opened upward past the top), and the card's 「now」 moves on while the pointer rests (a quiet peek did not render).
 *
 * Fails on the code before this change: ↰ names API lead, there is no Also related filter, the legend has two kinds,
 * Esc also sends the Map behind, the card grows the scroll area, the name filter stays.
 * `T253_SHOTS=<dir>` leaves captures (`<T253_LABEL>-<name>.png`).
 */

const SHOTS = process.env.T253_SHOTS
const LABEL = process.env.T253_LABEL ?? 'after'
/** `T253_BEFORE=1`: the old build's captures only (`CLIMANAGER_TEST_APP_ROOT=<old checkout>`), no checks. */
const BEFORE = process.env.T253_BEFORE === '1'

const PLAN = 'q-plan'
const WEB = 'q-web'
const CART = 'q-cart'
const API = 'q-api'
const FIX = 'q-fix'
const LOAD = 'q-load'

let ctx: LaunchResult | null = null

test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
})

async function launch(): Promise<LaunchResult> {
    const loose = Array.from({ length: 14 }, (_, i) => ({ id: `q-loose-${i}`, name: `scratch ${i}` }))
    return launchAppWithWorkspaces(
        [{
            id: 'w-t253',
            name: 'shop-api',
            path: fs.mkdtempSync(path.join(os.tmpdir(), 't253-map-')),
            sessions: [
                { id: PLAN, name: 'Release planning' },
                { id: WEB, name: 'Web lead' },
                { id: CART, name: 'Cart bug' },
                { id: API, name: 'API lead' },
                { id: FIX, name: 'Rate limiter fix' },
                { id: LOAD, name: 'Rate limiter load test' },
                ...loose
            ]
        }],
        {
            settings: { showHomeWorkspace: false, showSessionStatus: false },
            config: {
                sessionRelations: [
                    { from: PLAN, to: WEB, kind: 'opened', at: 1 },
                    { from: WEB, to: CART, kind: 'opened', at: 2 },
                    { from: API, to: FIX, kind: 'opened', at: 3 },
                    { from: CART, to: FIX, kind: 'manual', at: 4 },
                    { from: FIX, to: LOAD, kind: 'opened', at: 5 }
                ]
            }
        }
    )
}

const mapPage = (page: Page) => page.locator('[data-map-page]')
const option = (page: Page, key: string) => page.locator(`[data-map-page] [data-related-filter-option="${key}"]`)
const node = (page: Page, id: string) => page.locator(`[data-map-page] [data-map-node="${id}"]`)

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(SHOTS, `${LABEL}-${name}.png`) })
}

async function openMapAll(page: Page): Promise<void> {
    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="map"]').click()
    await expect(mapPage(page)).toHaveAttribute('data-active', 'true')
    if (await mapPage(page).getAttribute('data-map-around')) await mapPage(page).locator('[data-map-scope-all]').click()
}

test.describe('T253 map nits (④ · blind QA)', () => {
    test.setTimeout(90_000)

    test('blind (a) and (b): ↰ and Around agree on the session above; the filter adds up to All', async () => {
        ctx = await launch()
        const { page, app } = ctx
        await resizeMainWindow(app, 1280, 800)
        await page.locator(`[data-session-item="${FIX}"]`).first().click()
        if (BEFORE) {
            await openMapAround(page, FIX)
            await shot(page, 'filter-also-1280')
            await page.locator('[data-map-view-option="map"]').click()
            await shot(page, 'around-map-legend')
            return
        }

        // (a) the header's ↰: the session the tree puts above — the one it was dragged onto
        await expect(page.locator('[data-parent-session]').first()).toHaveAttribute('data-parent-session', CART)
        await shot(page, 'header-parent')
        await openMapAround(page, FIX)
        const list = page.locator(`[data-related-list="${FIX}"]`)
        const upRows = await list.locator('[data-related-tree="up"] [data-related-row]').evaluateAll(rows => rows.map(r => r.getAttribute('data-related-row')))
        expect(upRows[upRows.length - 1]).toBe(CART) // nearest last: farthest first

        // (b) the parts add up to All
        const count = async (key: string) => Number(await option(page, key).locator('span').innerText())
        const counts = Object.fromEntries(await Promise.all(['all', 'above', 'beside', 'below', 'also'].map(async key => [key, await count(key)] as const)))
        expect(counts).toEqual({ all: 5, above: 3, beside: 0, below: 1, also: 1 })
        await shot(page, 'filter-also-1280')
        await option(page, 'also').click()
        await expect(list.locator('[data-related-row]')).toHaveCount(1)
        await expect(list.locator(`[data-related-row="${API}"]`)).toBeVisible()
        await page.locator('[data-map-view-option="map"]').click()
        expect((await page.locator('[data-map-page] [data-map-node]').evaluateAll(els => els.map(el => el.getAttribute('data-map-node')))).sort()).toEqual([API, FIX].sort())
        // the legend says every kind this view draws (around: opened · by hand · beside)
        await option(page, 'all').click()
        expect(await page.locator('[data-map-legend-item]').evaluateAll(els => els.map(el => el.getAttribute('data-map-legend-item')))).toEqual(['opened', 'hand', 'beside'])
        await shot(page, 'around-map-legend')

        // the whole map: every line kind drawn is in the legend (the opener API lead lost its place: set aside)
        await page.locator('[data-map-scope-all]').click()
        const legend = await page.locator('[data-map-legend-item]').evaluateAll(els => els.map(el => el.getAttribute('data-map-legend-item')))
        expect(legend).toEqual(['opened', 'hand', 'aside'])
        const drawn = new Set(await page.locator('[data-map-page] [data-map-edge-kind]').evaluateAll(els => els.map(el => el.getAttribute('data-map-edge-kind'))))
        for (const kind of drawn) expect(legend, `${kind} drawn but not in the legend`).toContain(kind)
        expect([...drawn]).toContain('aside')
    })

    test('Esc with the inbox open is the inbox’s; ⌥ double-click opens beside once', async () => {
        test.skip(BEFORE, 'no captures here')
        ctx = await launch()
        const { page, app } = ctx
        await resizeMainWindow(app, 1280, 800)
        await page.locator(`[data-session-item="${WEB}"]`).first().click()
        await openMapAll(page)

        await page.getByTestId('sidebar-view-menu').click()
        const menu = page.getByTestId('sidebar-view-menu-list')
        await expect(menu).toBeVisible()
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
        await page.keyboard.press('Escape')
        await expect(menu).toHaveCount(0)
        await expect(mapPage(page)).toHaveAttribute('data-active', 'true')
        await page.locator('[data-testid="inbox-button"][data-inbox-placement="sidebar"]').click()
        await expect(page.getByTestId('inbox-page')).toBeVisible()
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
        expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true)
        await page.keyboard.press('Escape')
        await expect(page.getByTestId('inbox-page')).toHaveCount(0)
        await expect(mapPage(page)).not.toHaveAttribute('data-active', 'true')
        await page.locator('[data-page-tab="app:map"]').click()
        await expect(mapPage(page)).toHaveAttribute('data-active', 'true')
        // with nothing else open the same Esc goes back to the session, as before
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
        await page.keyboard.press('Escape')
        await expect(mapPage(page)).not.toHaveAttribute('data-active', 'true')

        // ⌥ double-click: beside the session on screen, once; the map is not centred on it
        await page.locator('[data-page-tab="app:map"]').click()
        await expect(mapPage(page)).toHaveAttribute('data-active', 'true')
        await node(page, LOAD).dblclick({ modifiers: ['Alt'] })
        await expect.poll(() => page.locator('[data-terminal-slot]').evaluateAll(els => els.map(el => el.getAttribute('data-terminal-slot')))).toEqual([WEB, LOAD])
        await page.waitForTimeout(600)
        expect(await page.locator('[data-terminal-slot]').evaluateAll(els => els.map(el => el.getAttribute('data-terminal-slot')))).toEqual([WEB, LOAD])
        expect(await mapPage(page).getAttribute('data-map-around')).toBeNull()
    })

    test('a session alone: the card stays in the canvas, and its time moves on while hovered (#249 review)', async () => {
        test.skip(BEFORE, 'no captures here')
        test.setTimeout(120_000)
        const LONE = 'q-loose-0'
        ctx = await launch()
        const { page, app } = ctx
        await resizeMainWindow(app, 1280, 800)
        await page.locator(`[data-session-item="${LONE}"]`).first().click()
        await openMapAround(page, LONE)
        await page.locator('[data-map-view-option="map"]').click()
        await expect(page.locator('[data-map-page] [data-map-node]')).toHaveCount(1)

        await node(page, LONE).hover()
        const card = page.locator('[data-map-page] [data-map-card]')
        await expect(card).toBeVisible()
        await page.waitForTimeout(300)
        const boxes = await page.evaluate(() => {
            const rect = (selector: string) => {
                const r = document.querySelector(selector)!.getBoundingClientRect()
                return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right) }
            }
            return { card: rect('[data-map-page] [data-map-card]'), canvas: rect('[data-map-page] [data-map-canvas]'), scroll: rect('[data-map-page] [data-map-scroll]') }
        })
        await shot(page, 'lone-card')
        for (const outer of [boxes.canvas, boxes.scroll]) {
            expect(boxes.card.top, JSON.stringify(boxes)).toBeGreaterThanOrEqual(outer.top)
            expect(boxes.card.bottom, JSON.stringify(boxes)).toBeLessThanOrEqual(outer.bottom)
        }

        // the shell's prompt was its last output: 「now」 — then two minutes pass with the pointer still on the pill
        await expect(card).toContainText('· now', { timeout: 10_000 })
        await page.evaluate(() => {
            const real = Date.now.bind(Date)
            Date.now = () => real() + 120_000
        })
        await expect(card).toContainText('· 2m', { timeout: 40_000 })
    })

    test('the lowest pill’s card stays in the canvas; the List comes back fresh', async () => {
        ctx = await launch()
        const { page, app } = ctx
        await resizeMainWindow(app, 1280, 800)
        await page.locator(`[data-session-item="${WEB}"]`).first().click()
        await openMapAll(page)

        // the lowest pill: hovering it must not grow what scrolls
        const scroll = page.locator('[data-map-page] [data-map-scroll]')
        const lowest = await page.locator('[data-map-page] [data-map-node]').evaluateAll(els => {
            const sorted = [...els].sort((a, b) => b.getBoundingClientRect().top - a.getBoundingClientRect().top)
            return sorted[0].getAttribute('data-map-node')!
        })
        const before = await scroll.evaluate(el => el.scrollHeight)
        await node(page, lowest).scrollIntoViewIfNeeded()
        await node(page, lowest).hover()
        await expect(page.locator('[data-map-page] [data-map-card]')).toBeVisible()
        if (BEFORE) return void (await shot(page, 'card-bottom'))
        const after = await scroll.evaluate(el => el.scrollHeight)
        const inside = await page.evaluate(() => {
            const canvas = document.querySelector('[data-map-page] [data-map-canvas]')!.getBoundingClientRect()
            const card = document.querySelector('[data-map-page] [data-map-card]')!.getBoundingClientRect()
            return { cardBottom: Math.round(card.bottom), canvasBottom: Math.round(canvas.bottom), cardTop: Math.round(card.top), canvasTop: Math.round(canvas.top) }
        })
        expect(after).toBe(before)
        expect(inside.cardBottom, JSON.stringify(inside)).toBeLessThanOrEqual(inside.canvasBottom)
        expect(inside.cardTop, JSON.stringify(inside)).toBeGreaterThanOrEqual(inside.canvasTop)
        await shot(page, 'card-bottom')

        // the List behind the sessions is not kept: its name filter starts empty when the tab comes back
        await page.mouse.move(5, 5)
        await openMapAround(page, FIX)
        const filter = page.locator(`[data-related-list="${FIX}"] [data-related-name-filter]`)
        await filter.fill('load')
        await expect(page.locator(`[data-related-list="${FIX}"] [data-related-row]`)).toHaveCount(1)
        await page.locator(`[data-session-item="${WEB}"]`).first().click()
        await expect(mapPage(page)).not.toHaveAttribute('data-active', 'true')
        await page.locator('[data-page-tab="app:map"]').click()
        await expect(mapPage(page)).toHaveAttribute('data-active', 'true')
        await expect(filter).toHaveValue('')
        await expect(page.locator(`[data-related-list="${FIX}"] [data-related-row]`)).toHaveCount(5)
    })
})
