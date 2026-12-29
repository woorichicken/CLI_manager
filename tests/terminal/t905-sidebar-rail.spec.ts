import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { chooseSidebarView, closeApp, launchAppWithWorkspaces, resizeMainWindow, type LaunchResult } from './helpers'

/**
 * T905 — the closed sidebar leaves a rail of icons (479b53c7): the ways back in (sidebar, search, inbox), the pages that
 * open as a tab (Board, Map, Bots) and the phone while it is on. The macOS traffic lights sit in its top row, normal and
 * split; under 640 there is no rail and the main header has its two buttons as before. Bots counts the questions waiting.
 * One more page is one more line: it fits, and a short window scrolls the rail.
 * `T905_SHOTS=<dir>`, `T905_LABEL`; `T905_BEFORE=1` only takes screens (an old build through CLIMANAGER_TEST_APP_ROOT).
 */

const SHOTS = process.env.T905_SHOTS ?? ''
const LABEL = process.env.T905_LABEL ?? 'after'
const BEFORE = process.env.T905_BEFORE === '1'
const isMac = process.platform === 'darwin'
/** The three buttons: ~13px wide, ~23px apart, from where main puts the first. */
const LIGHTS = { width: 60, height: 14 }

const lightsAt = (app: ElectronApplication): Promise<{ x: number; y: number } | null> =>
    app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.getWindowButtonPosition?.() ?? null)

/** A capture does not have the native lights: draw them where main put them. */
async function shot(app: ElectronApplication, page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(350)
    const at = await lightsAt(app)
    if (at) await page.evaluate(({ x, y }) => {
        ;['#ff5f57', '#febc2e', '#28c840'].forEach((color, i) => {
            const dot = document.createElement('div')
            dot.className = 't905-light'
            Object.assign(dot.style, { position: 'fixed', left: `${x + i * 23}px`, top: `${y}px`, width: '13px', height: '13px', borderRadius: '50%', background: color, zIndex: '99999', pointerEvents: 'none' })
            document.body.append(dot)
        })
    }, at)
    await page.screenshot({ path: path.join(SHOTS, `t905-${LABEL}-${name}.png`) })
    await page.evaluate(() => document.querySelectorAll('.t905-light').forEach((el) => el.remove()))
}

test('T905 the closed sidebar leaves a rail: ways in, pages, counts; the lights in it; split view; none at 390', async () => {
    test.setTimeout(150_000)
    const dirs = [0, 1].map(() => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t905-'))))
    const [home, work] = dirs
    let ctx: LaunchResult | undefined
    try {
        const status = path.join(home, 'tailscale-status.json')
        fs.writeFileSync(status, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: 'owner@example.com' } } }))
        ctx = await launchAppWithWorkspaces([{ id: 'w-1', name: 'site', path: work, sessions: ['Release notes', 'Banner', 'Error page'].map((name, i) => ({ id: `t905-${i}`, name })) }], {
            settings: { controlApi: { enabled: true, port: 0 }, phone: { enabled: true, port: 0 }, showHomeWorkspace: false },
            env: { CLIMANAGER_HOME: home, CLIMANAGER_PHONE_TAILSCALE_STATUS: status }
        })
        const { app, page } = ctx
        await resizeMainWindow(app, 1200, 800)
        const discovery = path.join(home, 'control-api.json')
        await expect.poll(() => fs.existsSync(discovery), { timeout: 15_000 }).toBe(true)
        const { url, token } = JSON.parse(fs.readFileSync(discovery, 'utf-8')) as { url: string; token: string }
        const api = async (route: string, body: unknown): Promise<any> => {
            const res = await fetch(url + route, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't905' }, body: JSON.stringify(body) })
            const json = await res.json()
            expect(res.status, JSON.stringify(json)).toBeLessThan(300)
            return json
        }
        await api('/v1/bots', { name: 'contest' })
        const list = (await api('/v1/checklists', { title: 'Contest', items: ['Entry 1', 'Entry 2', 'Entry 3'].map((text) => ({ text, assignee: 'bot:contest' })) })).checklist.id
        for (const n of [1, 2]) await api(`/v1/checklists/${list}/items/${n}`, { ask: { text: 'Which photo?', replies: ['Harbour', 'Market'] } })
        await api('/v1/inbox', { sessionId: 't905-1', kind: 'review', text: 'Look at the banner' })
        await chooseSidebarView(page, 'list')
        await page.locator('[data-session-item="t905-0"]').first().click()
        await shot(app, page, 'open-1200')

        await page.locator('button[title^="Close Sidebar"]').click()
        const rail = page.getByTestId('sidebar-rail')
        const open = page.locator('button[title^="Open Sidebar"]')
        await expect(open).toBeVisible()
        if (!BEFORE) await expect(page.getByTestId('rail-page-bots').locator('[data-rail-waiting]'), 'the rail reads the bots itself').toHaveText('2', { timeout: 10_000 })
        await shot(app, page, 'closed-1200')
        if (BEFORE) {
            await resizeMainWindow(app, 390, 800)
            await shot(app, page, 'closed-390')
            await resizeMainWindow(app, 1200, 800)
            await open.click()
            for (const id of ['t905-0', 't905-1']) {
                await page.locator(`[data-testid="sidebar-all-sessions"] [data-session-item="${id}"]`).hover()
                await page.locator(`[data-session-select="${id}"]`).click()
            }
            await page.getByTestId('session-selection-split').click()
            await page.locator('button[title^="Close Sidebar"]').click()
            await shot(app, page, 'closed-split')
            return
        }

        // ① the rail: its lines, one way in each — nothing of it is left in the main header
        await expect(rail).toBeVisible()
        expect((await rail.locator('button').allInnerTexts()).map((text) => text.split('\n')[0])).toEqual(['Sessions', 'Search', 'Inbox', 'Work', 'Map', 'Bots', 'Memos', '0 on'])
        await expect(open).toHaveCount(1)
        await expect(page.getByTestId('inbox-button')).toHaveCount(1)
        await expect(page.getByTestId('inbox-count')).toHaveText('1')
        const fitsLights = async (): Promise<void> => {
            if (!isMac) return
            await expect.poll(async () => {
                const at = (await lightsAt(app))!
                const row = (await page.locator('[data-rail-lights]').boundingBox())!
                return at.x >= row.x && at.x + LIGHTS.width <= row.x + row.width && Math.abs(at.y + LIGHTS.height / 2 - (row.y + row.height / 2)) <= 2
            }).toBe(true)
        }
        await fitsLights()

        // ② inbox opens beside it; a page opens as a tab with the rail left as it is
        await page.getByTestId('inbox-button').click()
        const inboxPage = (await page.getByTestId('inbox-page').boundingBox())!
        expect(inboxPage.x).toBeGreaterThanOrEqual((await rail.boundingBox())!.x + (await rail.boundingBox())!.width)
        await expect(page.locator('[data-page-tab="app:inbox"]')).toHaveAttribute('data-active', 'true')
        await expect(rail).toBeVisible()
        await page.keyboard.press('Escape')
        await page.getByTestId('rail-page-map').click()
        await expect(page.locator('[data-page-tab="app:map"]')).toHaveAttribute('data-active', 'true')
        await expect(page.getByTestId('rail-page-map')).toHaveAttribute('data-active', 'true')
        await expect(rail).toBeVisible()
        await shot(app, page, 'closed-map')
        await page.keyboard.press('Escape')

        // ③ one more page fits; a short window scrolls the rail, the phone line stays
        await page.getByTestId('rail-page-bots').evaluate((bots) => {
            const extra = bots.cloneNode(true) as HTMLElement
            extra.dataset.testid = 't905-extra'
            extra.querySelector('[data-rail-waiting]')?.remove()
            extra.querySelector('span')!.textContent = 'Extra'
            bots.after(extra)
        })
        await expect(page.getByTestId('t905-extra')).toBeInViewport({ ratio: 1 })
        await shot(app, page, 'closed-one-more')
        await resizeMainWindow(app, 1200, 420)
        await expect(page.getByTestId('rail-phone')).toBeInViewport({ ratio: 1 })
        await page.getByTestId('t905-extra').scrollIntoViewIfNeeded()
        await expect(page.getByTestId('t905-extra')).toBeInViewport({ ratio: 1 })
        await page.getByTestId('t905-extra').evaluate((el) => el.remove())
        await resizeMainWindow(app, 1200, 800)

        // ④ 390: no rail, the two buttons in the main header right of the lights
        await resizeMainWindow(app, 390, 800)
        await expect(rail).toHaveCount(0)
        await expect(open).toBeVisible()
        await expect(page.locator('[data-inbox-placement="header"]')).toBeVisible()
        await shot(app, page, 'closed-390')
        await resizeMainWindow(app, 1200, 800)
        await expect(rail).toBeVisible()

        // ⑤ Search opens the sidebar with the keys in its search; ⌘B goes back to the rail
        await page.getByTestId('rail-search').click()
        await expect(rail).toHaveCount(0)
        await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe('INPUT')
        await page.keyboard.press('Escape')
        await page.keyboard.press('Meta+b')
        await expect(rail).toBeVisible()
        await open.click()
        await expect(rail).toHaveCount(0)

        // ⑥ split view: the short header row, the lights with it
        for (const id of ['t905-0', 't905-1']) {
            await page.locator(`[data-testid="sidebar-all-sessions"] [data-session-item="${id}"]`).hover()
            await page.locator(`[data-session-select="${id}"]`).click()
        }
        await page.getByTestId('session-selection-split').click()
        await page.locator('button[title^="Close Sidebar"]').click()
        await expect(rail).toBeVisible()
        await fitsLights()
        await shot(app, page, 'closed-split')
    } finally {
        if (ctx) await closeApp(ctx)
        for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true })
    }
})
