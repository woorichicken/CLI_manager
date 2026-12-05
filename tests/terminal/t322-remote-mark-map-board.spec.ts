import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, resizeMainWindow, writeToTerminal } from './helpers'
import { sandbox, type Sandbox } from './fixtures/fake-ssh-host'
import { FOREST_NODE_WIDTH } from '../../src/renderer/src/utils/sessionMap'

/**
 * T322 — fb-1205 2081d033 「원격 세션이면 표시는 있어야할듯함」: the sidebar row of a remote session carries its host
 * mark (RemoteHostMark), the Map pill did not. Now the same mark, coloured by the connection, is on the Map pill, the
 * Map's hover card, the Board card and the session panel's header; a local session has none of them. The pill keeps
 * its width — the name gives way, not the pill.
 *
 * The remote session runs on the fake ssh host (CLIMANAGER_TEST_SSH, fixtures/fake-ssh-host.ts). Fails on the code
 * before this change: no mark under the Map. `T322_SHOTS=<dir>` leaves `<T322_LABEL>-map-card.png`,
 * `-map-panel.png`, `-board.png` at 1280; `T322_BEFORE=1` (on the build before) takes only those.
 */

const SHOTS = process.env.T322_SHOTS
const LABEL = process.env.T322_LABEL ?? 'after'
const BEFORE_ONLY = process.env.T322_BEFORE === '1'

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

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(500)
    await page.screenshot({ path: path.join(SHOTS, `${LABEL}-${name}.png`) })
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
            settings: { showSessionStatus: false, showHomeWorkspace: false },
            env: { CLIMANAGER_HOME: apiHome, CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh') }
        }
    )
    const { app, page } = ctx
    await resizeMainWindow(app, 1280, 800)
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(1280)
    // the sidebar row's mark, the one the Map should match: connected through the fake host
    const sidebarMark = page.locator(`[data-session-item="${REMOTE}"] [data-session-host]`).first()
    await expect(sidebarMark).toHaveAttribute('data-remote-state', 'connected', { timeout: 20_000 })
    await page.locator(`[data-session-item="${HOME}"]`).first().click()

    // --- the Map pill, then its hover card ---------------------------------------------------------------------------
    await openPage(page, 'map')
    await expect(pill(page, REMOTE)).toBeVisible({ timeout: 15_000 })
    await pill(page, REMOTE).hover()
    await expect(page.locator('[data-map-card]')).toBeVisible()
    await shot(page, 'map-card')
    if (!BEFORE_ONLY) {
        const pillMark = pill(page, REMOTE).locator('[data-session-host]')
        await expect(pillMark).toHaveAttribute('data-session-host', 'fakehost')
        await expect(pillMark).toHaveAttribute('data-remote-state', 'connected')
        await expect(pillMark).toHaveText('fakehost')
        expect(await pillMark.getAttribute('title')).toContain('Runs on fakehost')
        await expect(pill(page, LOCAL).locator('[data-session-host]')).toHaveCount(0)
        // the pill keeps its width; the name keeps room and the mark stays inside the pill
        const pillBox = (await pill(page, REMOTE).boundingBox())!
        expect(Math.round(pillBox.width)).toBe(FOREST_NODE_WIDTH)
        const markBox = (await pillMark.boundingBox())!
        expect(markBox.x + markBox.width).toBeLessThanOrEqual(pillBox.x + pillBox.width)
        // the 20px pill holds the 16px mark top to bottom (#295 review 3)
        expect(markBox.y).toBeGreaterThanOrEqual(pillBox.y)
        expect(markBox.y + markBox.height).toBeLessThanOrEqual(pillBox.y + pillBox.height)
        expect(markBox.width).toBeLessThanOrEqual(60)
        const nameBox = (await pill(page, REMOTE).locator('[data-map-node-name]').boundingBox())!
        expect(nameBox.width).toBeGreaterThanOrEqual(50)
        expect(await pill(page, REMOTE).getAttribute('aria-label')).toContain('(on fakehost)')
        // a host with a port and a user: the short label, as the sidebar shows it — no URI, no user name (#295 review 1)
        const portedLabel = (await pill(page, PORTED).getAttribute('aria-label'))!
        expect(portedLabel).toContain('(on fakehost)')
        expect(portedLabel).not.toContain('bob')
        expect(portedLabel).not.toContain('ssh://')
        await expect(pill(page, PORTED).locator('[data-session-host]')).toHaveText('fakehost')
        // the hover card: the same mark on the name's line
        const cardMark = page.locator('[data-map-card] [data-session-host]')
        await expect(cardMark).toHaveAttribute('data-session-host', 'fakehost')
        await expect(cardMark).toHaveAttribute('data-remote-state', 'connected')
        await pill(page, LOCAL).hover()
        await expect(page.locator('[data-map-card] [data-map-card-name]')).toHaveText('T322 local')
        await expect(page.locator('[data-map-card] [data-session-host]')).toHaveCount(0)
    }

    // --- the session panel beside the Map ----------------------------------------------------------------------------
    await pill(page, REMOTE).click()
    await expect(peek(page, REMOTE)).toBeVisible()
    await shot(page, 'map-panel')
    if (!BEFORE_ONLY) {
        const headMark = peek(page, REMOTE).locator('header [data-session-host]')
        await expect(headMark).toHaveAttribute('data-session-host', 'fakehost')
        await expect(headMark).toHaveAttribute('data-remote-state', 'connected')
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

    // --- the Board card ----------------------------------------------------------------------------------------------
    await openPage(page, 'board')
    await expect(page.locator('[data-board-loading]')).toHaveCount(0, { timeout: 15_000 })
    await expect(boardCard(page, REMOTE)).toBeVisible()
    await shot(page, 'board')
    if (BEFORE_ONLY) return
    const cardMark = boardCard(page, REMOTE).locator('[data-session-host]')
    await expect(cardMark).toHaveAttribute('data-session-host', 'fakehost')
    await expect(cardMark).toHaveAttribute('data-remote-state', 'connected')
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
