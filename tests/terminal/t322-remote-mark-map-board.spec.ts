import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, resizeMainWindow, writeToTerminal } from './helpers'
import { sandbox, type Sandbox } from './fixtures/fake-ssh-host'
import { FOREST_NODE_WIDTH } from '../../src/renderer/src/utils/sessionMap'

/**
 * T322 — fb-1205 2081d033 + fb-1206 01accd6f: a remote session carries its host mark on the Map pill (icon-only,
 * like session tabs in T342, width ≤ 24px, connection colour, host name in title and aria-label), while the Map's
 * hover card, the Board card and the session panel's header keep the host name text; a local session has none of them.
 *
 * The remote session runs on the fake ssh host (CLIMANAGER_TEST_SSH, fixtures/fake-ssh-host.ts). Fails on the build
 * before 01accd6f: Map pill renders text instead of an icon. `T322_SHOTS=<dir>` leaves `<T322_LABEL>.png` (1200×800
 * Map with hover card) and `<T322_LABEL>-map-panel.png`, `<T322_LABEL>-board.png`; `T322_BEFORE=1` takes only those.
 */

const SHOTS = process.env.T322_SHOTS
const LABEL = process.env.T322_LABEL ?? 'after'
const BEFORE_ONLY = process.env.T322_BEFORE === '1'
const SINGLE_SHOT = process.env.T322_SINGLE === '1'

const HOME = 't322-home'
const REMOTE = 't322-remote'
const LOCAL = 't322-local'
/** a host saved with a port and a user: the app stores it as an ssh URI (decision 0021) */
const PORTED = 't322-ported'

let ctx: LaunchResult | null = null
const temps: string[] = []
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

const pill = (page: Page, id: string) => page.locator(`[data-map-page] [data-map-node="${id}"]`)
const peek = (page: Page, id: string) => page.locator(`[data-session-peek="${id}"]`)
const boardCard = (page: Page, id: string) => page.locator(`[data-board-page] [data-board-card="${id}"]`)

async function shot(page: Page, name?: string): Promise<void> {
    if (!SHOTS) return
    if (SINGLE_SHOT && name) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(500)
    await page.screenshot({ path: path.join(SHOTS, name ? `${LABEL}-${name}.png` : `${LABEL}.png`) })
}

async function openPage(page: Page, tab: 'map' | 'board'): Promise<void> {
    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator(`[data-view-tab="${tab}"]`).click()
    await expect(page.locator(tab === 'map' ? '[data-map-page]' : '[data-board-page]')).toHaveAttribute('data-active', 'true')
}

test('T322 a remote session carries its host mark on the Map, its card, the Board and the session panel', async () => {
    test.setTimeout(150_000)
    const box: Sandbox = sandbox()
    temps.push(box.root)
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t322-ws-'))
    const apiHome = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t322-clim-'))
    temps.push(folder, apiHome)
    ctx = await launchAppWithWorkspaces(
        [{ id: 'ws-t322', name: 'T322 project', path: folder, sessions: [
            { id: HOME, name: 'T322 home' },
            { id: REMOTE, name: '원격 세션 시연 — 맥미니', remote: { host: 'fakehost', cwd: '~' } },
            { id: LOCAL, name: 'T322 local' },
            { id: PORTED, name: 'T322 ported', remote: { host: 'ssh://bob@fakehost:2200', cwd: '~' } }
        ] }],
        {
            settings: { showBots: false, showSessionStatus: false, showHomeWorkspace: false },
            env: { CLIMANAGER_HOME: apiHome, CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh') }
        }
    )
    const { app, page } = ctx
    await resizeMainWindow(app, 1200, 800)
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(1200)
    // the sidebar row's mark, the one the Map should match: connected through the fake host
    const sidebarMark = page.locator(`[data-session-item="${REMOTE}"] [data-session-host]`).first()
    await expect(sidebarMark).toHaveAttribute('data-remote-state', 'connected', { timeout: 20_000 })
    await page.locator(`[data-session-item="${HOME}"]`).first().click()

    // --- the Map pill (icon-only, fb-1206 01accd6f), then its hover card (text) --------------------------------------
    await openPage(page, 'map')
    await expect(pill(page, REMOTE)).toBeVisible({ timeout: 15_000 })
    // Capture before hover so the hover card does not cover the pills
    await shot(page)
    await pill(page, REMOTE).hover()
    await expect(page.locator('[data-map-card]')).toBeVisible()
    await shot(page, 'map-card')
    if (!BEFORE_ONLY) {
        const pillMark = pill(page, REMOTE).locator('[data-session-host]')
        await expect(pillMark).toHaveAttribute('data-session-host', 'fakehost')
        await expect(pillMark).toHaveAttribute('data-remote-state', 'connected')
        await expect(pillMark).toHaveAttribute('data-icon-only', 'true')
        const pillMarkInfo = await pillMark.evaluate((el) => {
            const rect = el.getBoundingClientRect()
            return {
                text: (el.textContent ?? '').trim(),
                svgCount: el.querySelectorAll('svg').length,
                title: el.getAttribute('title') ?? '',
                ariaLabel: el.getAttribute('aria-label') ?? '',
                width: Math.round(rect.width),
                color: getComputedStyle(el).color
            }
        })
        expect(pillMarkInfo.text, 'Map pill remote mark shows no host text').toBe('')
        expect(pillMarkInfo.svgCount, 'Map pill remote mark renders one Server svg').toBe(1)
        expect(pillMarkInfo.width, 'Map pill remote mark stays icon-sized').toBeLessThanOrEqual(24)
        expect(pillMarkInfo.title).toContain('Runs on fakehost')
        expect(pillMarkInfo.ariaLabel).toContain('fakehost')
        await expect(pill(page, LOCAL).locator('[data-session-host]')).toHaveCount(0)
        // the pill keeps its width; the name keeps generous room and the icon stays inside the pill
        const pillBox = (await pill(page, REMOTE).boundingBox())!
        expect(Math.round(pillBox.width)).toBe(FOREST_NODE_WIDTH)
        const markBox = (await pillMark.boundingBox())!
        expect(markBox.x + markBox.width).toBeLessThanOrEqual(pillBox.x + pillBox.width)
        // the 20px pill holds the 16px icon top to bottom (#295 review 3)
        expect(markBox.y).toBeGreaterThanOrEqual(pillBox.y)
        expect(markBox.y + markBox.height).toBeLessThanOrEqual(pillBox.y + pillBox.height)
        const nameBox = (await pill(page, REMOTE).locator('[data-map-node-name]').boundingBox())!
        expect(nameBox.width).toBeGreaterThanOrEqual(80)
        expect(await pill(page, REMOTE).getAttribute('aria-label')).toContain('(on fakehost)')
        // a host with a port and a user: icon-only too, with short label in aria-label — no URI, no user name
        const portedMark = pill(page, PORTED).locator('[data-session-host]')
        await expect(portedMark).toHaveAttribute('data-icon-only', 'true')
        expect((await portedMark.textContent() ?? '').trim()).toBe('')
        const portedMarkLabel = (await portedMark.getAttribute('aria-label'))!
        expect(portedMarkLabel).toContain('fakehost')
        expect(portedMarkLabel).not.toContain('bob')
        expect(portedMarkLabel).not.toContain('ssh://')
        const portedLabel = (await pill(page, PORTED).getAttribute('aria-label'))!
        expect(portedLabel).toContain('(on fakehost)')
        expect(portedLabel).not.toContain('bob')
        expect(portedLabel).not.toContain('ssh://')
        // connection state colour shifts on Map pill icon when connection drops (waiting -> amber) and returns
        fs.writeFileSync(path.join(box.root, 'ssh-hold'), '')
        await writeToTerminal(page, REMOTE, 'exit 255\r')
        await expect(pillMark).toHaveAttribute('data-remote-state', 'waiting', { timeout: 15_000 })
        const pillWaitingColor = await pillMark.evaluate((el) => getComputedStyle(el).color)
        expect(pillWaitingColor, 'Map pill icon colour shifts on waiting state').not.toBe(pillMarkInfo.color)
        fs.rmSync(path.join(box.root, 'ssh-hold'))
        await expect(pillMark).toHaveAttribute('data-remote-state', 'connected', { timeout: 15_000 })
        // the hover card: still keeps the full host name text on the name's line
        await pill(page, REMOTE).hover()
        await expect(page.locator('[data-map-card]')).toBeVisible()
        const cardMark = page.locator('[data-map-card] [data-session-host]')
        await expect(cardMark).toHaveAttribute('data-session-host', 'fakehost')
        await expect(cardMark).toHaveAttribute('data-remote-state', 'connected')
        await expect(cardMark).toHaveText('fakehost')
        await pill(page, LOCAL).hover()
        await expect(page.locator('[data-map-card] [data-map-card-name]')).toHaveText('T322 local')
        await expect(page.locator('[data-map-card] [data-session-host]')).toHaveCount(0)
    }

    // --- the session panel beside the Map (keeps text) ---------------------------------------------------------------
    await pill(page, REMOTE).click()
    await expect(peek(page, REMOTE)).toBeVisible()
    await shot(page, 'map-panel')
    if (!BEFORE_ONLY) {
        const headMark = peek(page, REMOTE).locator('header [data-session-host]')
        await expect(headMark).toHaveAttribute('data-session-host', 'fakehost')
        await expect(headMark).toHaveAttribute('data-remote-state', 'connected')
        await expect(headMark).toHaveText('fakehost')
        // on the name's line, after the name
        const nameBox = (await peek(page, REMOTE).getByTestId('chat-thread-rename').boundingBox())!
        const headBox = (await headMark.boundingBox())!
        expect(headBox.x).toBeGreaterThan(nameBox.x)
        expect(Math.abs((headBox.y + headBox.height / 2) - (nameBox.y + nameBox.height / 2))).toBeLessThan(8)
        await pill(page, LOCAL).click()
        await expect(peek(page, LOCAL)).toBeVisible()
        await expect(peek(page, LOCAL).locator('[data-session-host]')).toHaveCount(0)
    }
    await page.keyboard.press('Escape')

    // --- the Board card (keeps text) ---------------------------------------------------------------------------------
    await openPage(page, 'board')
    await expect(page.locator('[data-board-loading]')).toHaveCount(0, { timeout: 15_000 })
    await expect(boardCard(page, REMOTE)).toBeVisible()
    await shot(page, 'board')
    if (BEFORE_ONLY) return
    const workView = (view: 'tree' | 'list') => page.locator(`button[data-work-view="${view}"]`)
    await workView('tree').click()
    const treeMark = boardCard(page, REMOTE).locator('[data-session-host]')
    await expect(treeMark).toHaveAttribute('data-icon-only', 'true')
    await expect(treeMark).toHaveAttribute('data-session-host', 'fakehost')
    await expect(treeMark).toHaveAttribute('data-remote-state', 'connected')
    await expect(boardCard(page, LOCAL).locator('[data-session-host]')).toHaveCount(0)
    await workView('list').click()
    const cardMark = boardCard(page, REMOTE).locator('[data-session-host]')
    await expect(cardMark).toHaveAttribute('data-session-host', 'fakehost')
    await expect(cardMark).toHaveAttribute('data-remote-state', 'connected')
    await expect(cardMark).toHaveText('fakehost')
    await expect(boardCard(page, LOCAL).locator('[data-session-host]')).toHaveCount(0)
    const cardBox = (await boardCard(page, REMOTE).boundingBox())!
    const markBox = (await cardMark.boundingBox())!
    expect(markBox.x + markBox.width).toBeLessThanOrEqual(cardBox.x + cardBox.width)
    // the mark follows the connection: the Board card turns amber with the sidebar's when it drops
    fs.writeFileSync(path.join(box.root, 'ssh-hold'), '')
    await writeToTerminal(page, REMOTE, 'exit 255\r')
    await expect(sidebarMark).toHaveAttribute('data-remote-state', 'waiting', { timeout: 15_000 })
    await expect(cardMark).toHaveAttribute('data-remote-state', 'waiting')
    fs.rmSync(path.join(box.root, 'ssh-hold'))
    await expect(cardMark).toHaveAttribute('data-remote-state', 'connected', { timeout: 15_000 })
})
