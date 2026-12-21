import { test, expect, type CDPSession, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { SessionRelation } from '../../src/shared/types'
import { closeApp, launchAppWithWorkspaces, type LaunchResult, REPO_ROOT, resizeMainWindow, setMainWindowSeen, termText, writeToTerminal } from './helpers'

/**
 * T500 — the phone in Muse's way (mobile-ux-1217 review): a 390×844 touch phone let in as the Mac's owner.
 *  1. Light by default; the phone's settings switch it to Dark and the choice survives a reload.
 *  2. The views' tab bar under the list: List · Tree · Board · Map, a finger's size each, over the Board and the Map
 *     (nothing covers it). Dock and Usage moved to the list's ⋯.
 *  3. A session's header: ‹ back to the list (a page of its own), memo · find · related under ⋯; the bar stays under it.
 *  5. A question: words typed in the chat box are its own answer (chat-mock prints `CHOSE: custom <text>`); the card
 *     leaves its «Type your own answer» field out.
 *  4. Map: All with no session open (the sidebar tree left to right — 7bf143b5); Around the session last open (opener above,
 *     what it opened below); holding a pill puts it in the middle.
 * Fails on the code before it: no tab bar, no map, the ☰ drawer. `T500_SHOTS=<dir>` + `T500_LABEL` save captures.
 */

const SHOTS = process.env.T500_SHOTS
const LABEL = process.env.T500_LABEL ?? 'after'
const OWNER = 'owner-t500@example.com'
const CHIEF = 's-t500-chief'
const LEAD_A = 's-t500-lead-a'
const LEAD_B = 's-t500-lead-b'
const WORKER = 's-t500-worker'
const HELPER = 's-t500-helper'
const SOLO = 's-t500-solo'
const CHAT = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const ASKER = 's-t500-asker'
const RELATIONS: SessionRelation[] = [
    { from: CHIEF, to: LEAD_A, kind: 'opened', at: 1 },
    { from: CHIEF, to: LEAD_B, kind: 'opened', at: 2 },
    { from: LEAD_A, to: WORKER, kind: 'opened', at: 3 },
    { from: LEAD_A, to: HELPER, kind: 'opened', at: 4 }
]

let result: LaunchResult | null = null
const tempDirs: string[] = []
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

async function launch(withAsker = false): Promise<{ app: ElectronApplication; port: number }> {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t500-'))
    tempDirs.push(home)
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const statusFile = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    const claudeDir = path.join(home, 'claude')
    const tdir = path.join(claudeDir, 'projects', project.replace(/[^A-Za-z0-9]/g, '-'))
    fs.mkdirSync(tdir, { recursive: true })
    const conv = '00000000-0000-4000-8000-0000000c5001'
    const transcript = path.join(tdir, `${conv}.jsonl`)
    fs.writeFileSync(transcript, '')
    const asker = withAsker ? [{ id: ASKER, name: 'T500 asker', cliSessionId: conv, cliToolName: 'claude', cliCommand: `node ${CHAT} --transcript ${transcript}` }] : []
    result = await launchAppWithWorkspaces(
        [{
            id: 'ws-t500',
            name: 'T500 project',
            path: project,
            sessions: [
                { id: CHIEF, name: 'T500 chief' },
                { id: LEAD_A, name: 'T500 lead A', memo: 'T500 memo' },
                { id: LEAD_B, name: 'T500 lead B' },
                { id: WORKER, name: 'T500 worker' },
                { id: HELPER, name: 'T500 helper' },
                { id: SOLO, name: 'T500 solo' },
                ...asker
            ]
        }],
        {
            settings: { phone: { enabled: true, port: 0 }, showHomeWorkspace: false },
            config: { sessionRelations: RELATIONS },
            env: { CLAUDE_CONFIG_DIR: claudeDir, CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile, CLIMANAGER_HOME: path.join(home, 'climanager') }
        }
    )
    const { app, page } = result
    await resizeMainWindow(app, 1280, 800)
    await expect.poll(() => page.evaluate(() => window.api.getPhoneState().then((s) => s.running)), { timeout: 15_000 }).toBe(true)
    return { app, port: (await page.evaluate(() => window.api.getPhoneState())).port ?? 0 }
}

async function openPhone(app: ElectronApplication, url: string): Promise<{ phone: Page; cdp: CDPSession }> {
    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow, session }, o) => {
        const jar = session.fromPartition(o.partition)
        jar.webRequest.onBeforeSendHeaders((details, callback) => {
            callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } })
        })
        const win = new BrowserWindow({ width: 390, height: 844, useContentSize: true, show: false, webPreferences: { partition: o.partition, backgroundThrottling: false } })
        void win.loadURL(o.url)
    }, { url, partition: 't500-phone', owner: OWNER })
    const phone = await opened
    await phone.waitForLoadState('domcontentloaded')
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await phone.reload()
    await phone.waitForLoadState('domcontentloaded')
    return { phone, cdp }
}

async function tap(cdp: CDPSession, page: Page, selector: string, holdMs = 60): Promise<void> {
    const box = await page.locator(selector).first().boundingBox()
    expect(box, selector).not.toBeNull()
    const at = { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
    await page.waitForTimeout(holdMs)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(SHOTS, `${LABEL}-${name}.png`) })
}

/** the element under the middle of `selector` is it (or inside it): nothing is drawn over it */
const onTop = (page: Page, selector: string) =>
    page.locator(selector).first().evaluate((el) => {
        const r = el.getBoundingClientRect()
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
        return !!hit && (el === hit || el.contains(hit))
    })
const node = (id: string) => `[data-testid="phone-map-node"][data-session-id="${id}"]`
const centreOf = (page: Page, id: string) => page.locator(node(id)).evaluate((el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })

test('T500 app: light by default, Dark from the phone settings, kept after a reload', async () => {
    test.setTimeout(120_000)
    const { app, port } = await launch()
    const { phone } = await openPhone(app, `http://127.0.0.1:${port}/`)
    await expect(phone.getByTestId('phone-session-list')).toBeVisible({ timeout: 20_000 })
    await expect(phone.locator('html')).toHaveAttribute('data-phone-theme', 'light')
    expect(await phone.locator('html').evaluate((el) => el.classList.contains('dark'))).toBe(false)
    expect(await phone.getByTestId('phone-sidebar').evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(252, 252, 252)')
    await shot(phone, 'light-list')
    await phone.getByTestId('phone-settings-button').click()
    await expect(phone.getByTestId('phone-setting-theme-light')).toHaveAttribute('aria-checked', 'true')
    await phone.getByTestId('phone-setting-theme-dark').click()
    await expect(phone.locator('html')).toHaveAttribute('data-phone-theme', 'dark')
    expect(await phone.getByTestId('phone-sidebar').evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe('rgb(252, 252, 252)')
    await shot(phone, 'dark-list')
    await phone.reload()
    await expect(phone.getByTestId('phone-session-list')).toBeVisible({ timeout: 20_000 })
    await expect(phone.locator('html')).toHaveAttribute('data-phone-theme', 'dark')
    expect(await phone.evaluate(() => localStorage.getItem('phone-theme'))).toBe('dark')
})

test('T500 app: the tab bar, the session header, and the Map (Around · All)', async () => {
    test.setTimeout(180_000)
    const { app, port } = await launch()
    const { phone, cdp } = await openPhone(app, `http://127.0.0.1:${port}/`)
    await expect(phone.getByTestId('phone-session-list')).toBeVisible({ timeout: 20_000 })

    const bar = phone.getByTestId('phone-tabbar')
    await expect(bar).toBeVisible()
    await expect(bar.locator('.phone-tab')).toHaveText(['List', 'Tree', 'Board', 'Map'])
    for (const tab of await bar.locator('.phone-tab').all()) {
        const box = (await tab.boundingBox())!
        expect(box.height).toBeGreaterThanOrEqual(44)
        expect(box.x).toBeGreaterThanOrEqual(0)
        expect(box.x + box.width).toBeLessThanOrEqual(390)
    }
    await expect(phone.getByTestId('phone-tab-list')).toHaveAttribute('aria-current', 'page')
    await expect(phone.getByTestId('phone-board-entry')).toHaveCount(1)
    await expect(phone.getByTestId('phone-dock-entry')).toHaveCount(0)
    await phone.getByTestId('phone-list-more').click()
    await expect(phone.getByTestId('phone-usage-entry')).toBeVisible()
    await tap(cdp, phone, '[data-testid="phone-usage-entry"]')
    await expect(phone.getByTestId('phone-usage-panel')).toBeVisible()
    await expect(phone.getByTestId('phone-tabbar'), 'no bar over the usage view').toHaveCount(0)
    await tap(cdp, phone, '[data-testid="phone-usage-close"]')
    await expect(phone.getByTestId('phone-tabbar')).toBeVisible()
    await shot(phone, 'tab-list')

    await tap(cdp, phone, '[data-testid="phone-tab-tree"]')
    await expect(phone.getByTestId('phone-tab-tree')).toHaveAttribute('aria-current', 'page')
    await expect
        .poll(() => phone.locator(`[data-testid="phone-session-row"][data-session-id="${WORKER}"]`).evaluate((el) => el.closest('[data-tree-depth]')?.getAttribute('data-tree-depth') ?? null))
        .toBe('2')
    await shot(phone, 'tab-tree')

    await tap(cdp, phone, '[data-testid="phone-board-entry"]')
    await expect(phone.getByTestId('phone-board-panel')).toBeVisible()
    await expect(phone.getByTestId('phone-board-entry')).toHaveAttribute('aria-current', 'page')
    expect(await onTop(phone, '[data-testid="phone-tabbar"]')).toBe(true)
    await shot(phone, 'tab-board')

    await tap(cdp, phone, '[data-testid="phone-tab-map"]')
    await expect(phone.getByTestId('phone-map-panel')).toBeVisible()
    await expect(phone.getByTestId('phone-board-panel')).toHaveCount(0)
    await expect(phone.getByTestId('phone-map-mode-all')).toHaveAttribute('aria-selected', 'true')
    await expect(phone.locator('[data-testid="phone-map-node"]')).toHaveCount(6)
    expect((await centreOf(phone, CHIEF)).x).toBeLessThan((await centreOf(phone, LEAD_A)).x)
    expect((await centreOf(phone, LEAD_A)).x).toBeLessThan((await centreOf(phone, WORKER)).x)
    expect(await onTop(phone, '[data-testid="phone-tabbar"]')).toBe(true)
    const before = await phone.getByTestId('phone-map-zoom-level').textContent()
    await tap(cdp, phone, '[data-testid="phone-map-zoom-in"]')
    await expect(phone.getByTestId('phone-map-zoom-level')).not.toHaveText(before ?? '')
    // two fingers spread: the map zooms with them, up to the top step
    const canvas = (await phone.getByTestId('phone-map-canvas').boundingBox())!
    const mid = { x: canvas.x + canvas.width / 2, y: canvas.y + canvas.height / 2 }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: mid.x - 40, y: mid.y, id: 1 }, { x: mid.x + 40, y: mid.y, id: 2 }] })
    for (const half of [60, 90, 120, 160]) {
        await phone.waitForTimeout(30)
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: mid.x - half, y: mid.y, id: 1 }, { x: mid.x + half, y: mid.y, id: 2 }] })
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await expect(phone.getByTestId('phone-map-zoom-level')).toHaveText('150%')
    await tap(cdp, phone, '[data-testid="phone-map-zoom-out"]')
    await expect(phone.getByTestId('phone-map-zoom-level')).toHaveText('125%')
    await shot(phone, 'map-all')

    await tap(cdp, phone, node(LEAD_A))
    await expect(phone.getByTestId('phone-session')).toBeVisible()
    await expect(phone.getByTestId('phone-tabbar'), 'the bar stays under a session (fb-1218b cb0c5a9d)').toBeVisible()
    await expect(phone.locator('[data-testid="phone-tabbar"] [aria-current="page"]')).toHaveCount(0)
    await expect(phone.getByTestId('phone-menu-button')).toHaveAttribute('aria-label', 'Sessions')
    await expect(phone.getByTestId('phone-memo-button')).toHaveCount(0)
    await tap(cdp, phone, '[data-testid="phone-session-more"]')
    await expect(phone.getByTestId('phone-session-more-menu')).toBeVisible()
    await expect(phone.getByTestId('phone-memo-button')).toBeVisible()
    await expect(phone.getByTestId('phone-related-button')).toBeVisible()
    // every item is one line at the menu's width with its icon drawn — the header's old 44px button rule once squeezed them
    const items = await phone.getByTestId('phone-session-more-menu').locator('[role="menuitem"]').evaluateAll((nodes) =>
        nodes.map((node) => {
            const box = node.getBoundingClientRect()
            const icon = node.querySelector('svg')?.getBoundingClientRect()
            return { width: box.width, height: box.height, icon: icon ? icon.width : 0 }
        })
    )
    expect(items.length).toBe(2)
    for (const item of items) {
        expect(item.width).toBeGreaterThan(150)
        expect(item.height).toBeLessThan(60)
        expect(item.icon).toBeGreaterThan(10)
    }
    await shot(phone, 'session-more')
    await tap(cdp, phone, '[data-testid="phone-memo-button"]')
    await expect(phone.getByTestId('phone-session-more-menu')).toHaveCount(0)
    await expect(phone.getByTestId('phone-memo-panel')).toBeVisible()
    await expect(phone.getByTestId('phone-memo-panel')).toContainText('T500 memo')
    await shot(phone, 'memo')
    await tap(cdp, phone, '[data-testid="phone-memo-close"]')
    await expect(phone.getByTestId('phone-memo-panel')).toHaveCount(0)

    await tap(cdp, phone, '[data-testid="phone-menu-button"]')
    await expect(phone.getByTestId('phone-sidebar')).toBeVisible()
    const drawer = (await phone.getByTestId('phone-sidebar').boundingBox())!
    const tabbar = (await phone.getByTestId('phone-tabbar').boundingBox())!
    expect(tabbar.x + tabbar.width, 'the bar stays on the drawer').toBeLessThanOrEqual(drawer.x + drawer.width)
    await expect(phone.getByTestId('phone-tabbar')).toBeVisible()
    await tap(cdp, phone, '[data-testid="phone-tab-map"]')
    await expect(phone.getByTestId('phone-map-mode-around')).toHaveAttribute('aria-selected', 'true')
    await expect(phone.locator(node(LEAD_A))).toHaveAttribute('data-role', 'center')
    await expect(phone.locator(node(CHIEF))).toHaveAttribute('data-role', 'above')
    await expect(phone.locator(node(LEAD_B))).toHaveAttribute('data-role', 'beside')
    await expect(phone.locator(node(WORKER))).toHaveAttribute('data-role', 'below')
    await expect(phone.locator(node(SOLO))).toHaveCount(0)
    for (const id of [CHIEF, LEAD_A, LEAD_B, WORKER, HELPER]) {
        const box = (await phone.locator(node(id)).boundingBox())!
        expect(box.x).toBeGreaterThanOrEqual(0)
        expect(box.x + box.width).toBeLessThanOrEqual(390)
    }
    await shot(phone, 'map-around')

    await tap(cdp, phone, node(CHIEF), 700)
    await expect(phone.locator(node(CHIEF))).toHaveAttribute('data-role', 'center', { timeout: 10_000 })
    await expect(phone.locator(node(LEAD_A))).toHaveAttribute('data-role', 'below')
    await expect(phone.getByTestId('phone-map-panel')).toBeVisible()
    await shot(phone, 'map-around-chief')
})

test('T500 app: words typed while a question is up are its own answer', async () => {
    test.setTimeout(180_000)
    const { app, port } = await launch(true)
    const page = result!.page
    await setMainWindowSeen(result!, true)
    await expect.poll(async () => (await termText(page, ASKER)).includes('Claude Code (mock)'), { timeout: 30_000 }).toBe(true)
    await writeToTerminal(page, ASKER, 'QUESTION\r')
    const { phone, cdp } = await openPhone(app, `http://127.0.0.1:${port}/?session=${ASKER}&view=chat`)
    await expect(phone.getByTestId('chat-prompt-card')).toBeVisible({ timeout: 20_000 })
    await expect(phone.getByTestId('chat-prompt-custom-input')).toHaveCount(0)
    const box = phone.getByTestId('chat-composer')
    await expect(box).toHaveAttribute('placeholder', 'Tap an option, or type your answer')
    await shot(phone, 'question')
    await box.fill('초록으로 해줘')
    await tap(cdp, phone, '[data-testid="chat-send"]')
    await expect.poll(async () => (await termText(page, ASKER)).includes('CHOSE: custom 초록으로 해줘'), { timeout: 20_000 }).toBe(true)
    await expect(box).toHaveValue('')
})
