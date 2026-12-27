import { test, expect, type CDPSession, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult, REPO_ROOT, resizeMainWindow } from './helpers'

const SHOTS = process.env.T631_SHOTS
const LABEL = process.env.T631_LABEL ?? 'after'
const BEFORE = process.env.T631_BEFORE === '1'
const OWNER = 'guide@example.test'
const CHAT = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const CHAT_ID = 's-t631-chat'
const FILLER = Array.from({ length: 22 }, (_, i) => ({ id: `s-t631-${String(i).padStart(2, '0')}`, name: `Walking route ${String(i + 1).padStart(2, '0')}` }))
const LAST = FILLER[FILLER.length - 1].id

let result: LaunchResult | null = null
const tempDirs: string[] = []
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

async function launch(): Promise<{ app: ElectronApplication; port: number }> {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t631-'))
    tempDirs.push(home)
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const statusFile = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    const claudeDir = path.join(home, 'claude')
    const tdir = path.join(claudeDir, 'projects', project.replace(/[^A-Za-z0-9]/g, '-'))
    fs.mkdirSync(tdir, { recursive: true })
    const conv = '00000000-0000-4000-8000-0000000c6311'
    const transcript = path.join(tdir, `${conv}.jsonl`)
    fs.writeFileSync(transcript, '')
    result = await launchAppWithWorkspaces(
        [{
            id: 'ws-t631',
            name: 'Trail guide',
            path: project,
            sessions: [
                { id: CHAT_ID, name: 'Winter lake walk', cliSessionId: conv, cliToolName: 'claude', cliCommand: `node ${CHAT} --transcript ${transcript}` },
                ...FILLER
            ]
        }],
        {
            settings: { phone: { enabled: true, port: 0 }, showHomeWorkspace: false },
            env: { CLAUDE_CONFIG_DIR: claudeDir, CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile, CLIMANAGER_HOME: path.join(home, 'climanager') }
        }
    )
    const { app, page } = result
    await resizeMainWindow(app, 1280, 800)
    await expect.poll(() => page.evaluate(() => window.api.getPhoneState().then((s) => s.running)), { timeout: 15_000 }).toBe(true)
    return { app, port: (await page.evaluate(() => window.api.getPhoneState())).port ?? 0 }
}

async function metrics(cdp: CDPSession, height: number, width = 390): Promise<void> {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 3, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } })
}

async function openPhone(app: ElectronApplication, url: string, size = { width: 390, height: 844 }): Promise<{ phone: Page; cdp: CDPSession }> {
    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow, session }, o) => {
        const jar = session.fromPartition(o.partition)
        jar.webRequest.onBeforeSendHeaders((details, callback) => {
            callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } })
        })
        const win = new BrowserWindow({ width: o.width, height: o.height, useContentSize: true, show: false, webPreferences: { partition: o.partition, backgroundThrottling: false } })
        void win.loadURL(o.url)
    }, { url, partition: 't631-phone', owner: OWNER, ...size })
    const phone = await opened
    await phone.waitForLoadState('domcontentloaded')
    const cdp = await phone.context().newCDPSession(phone)
    await metrics(cdp, size.height, size.width)
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await phone.reload()
    await phone.waitForLoadState('domcontentloaded')
    return { phone, cdp }
}

async function tap(cdp: CDPSession, page: Page, selector: string): Promise<void> {
    await page.locator(selector).first().scrollIntoViewIfNeeded()
    const box = await page.locator(selector).first().boundingBox()
    expect(box, selector).not.toBeNull()
    const at = { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
    await page.waitForTimeout(60)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(400)
    const variant = await page.evaluate(() => document.documentElement.dataset.phoneTheme + '-' + window.innerWidth)
    await page.screenshot({ path: path.join(SHOTS, `${variant}-${name}-${LABEL}.png`), scale: 'css' })
}

const rect = (page: Page, selector: string) =>
    page.locator(selector).first().evaluate((el) => {
        const r = el.getBoundingClientRect()
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width }
    })
const onTop = (page: Page, selector: string) =>
    page.locator(selector).first().evaluate((el) => {
        const r = el.getBoundingClientRect()
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
        return !!hit && (el === hit || el.contains(hit))
    })
const BAR = '[data-testid="phone-tabbar"]'
/** the page's rules keyed on the bar (`data-tabbar`) that set `property` and reach the element: their selectors */
const barRules = (page: Page, selector: string, property: string) =>
    page.locator(selector).first().evaluate((el, prop) => {
        const hits: string[] = []
        for (const sheet of Array.from(document.styleSheets)) {
            for (const rule of Array.from(sheet.cssRules)) {
                if (!(rule instanceof CSSStyleRule) || !rule.selectorText.includes('data-tabbar')) continue
                if (rule.style.getPropertyValue(prop) && el.matches(rule.selectorText)) hits.push(rule.selectorText)
            }
        }
        return hits
    }, property)
const row = (id: string) => `[data-testid="phone-session-row"][data-session-id="${id}"]`
const sessionParam = (page: Page) => page.evaluate(() => new URLSearchParams(window.location.search).get('session'))

async function scrollListNearEnd(page: Page): Promise<void> {
    await page.locator('.phone-list').evaluate((el) => {
        el.scrollTop = el.scrollHeight - el.clientHeight - 40
    })
    await page.waitForTimeout(200)
}

async function scrollListToEnd(page: Page): Promise<void> {
    await page.locator('.phone-list').evaluate((el) => {
        el.scrollTop = el.scrollHeight
    })
    await page.waitForTimeout(200)
}

test('T631 before: captures only', async () => {
    test.skip(!BEFORE, 'T631_BEFORE=1 captures the old build')
    test.setTimeout(120_000)
    const { app, port } = await launch()
    const { phone, cdp } = await openPhone(app, `http://127.0.0.1:${port}/`)
    await expect(phone.getByTestId('phone-session-list')).toBeVisible({ timeout: 20_000 })
    await scrollListNearEnd(phone)
    await shot(phone, '8762880f-list-scrolling')
    await scrollListToEnd(phone)
    await shot(phone, '8762880f-list')
    await tap(cdp, phone, row(CHAT_ID))
    await expect(phone.getByTestId('phone-session')).toBeVisible()
    await shot(phone, 'cb0c5a9d-session')
})

async function expectBar(page: Page, width: number, height: number, inset = 0) {
    const bar = await rect(page, BAR)
    expect(bar.left).toBeCloseTo(12, 0)
    expect(bar.right).toBeCloseTo(width - 12, 0)
    expect(bar.bottom).toBeCloseTo(height - inset - 8, 0)
    expect(bar.top).toBeCloseTo(height - inset - 64, 0)
    await expect(page.locator(BAR)).toHaveCSS('border-top-left-radius', '30px')
    const tabs = await page.locator(`${BAR} .phone-tab`).evaluateAll(nodes => nodes.map(node => {
        const r = node.getBoundingClientRect()
        return r.width >= 44 && r.height >= 44 && node.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
    }))
    expect(tabs).toEqual([true, true, true, true])
    return bar
}

async function checkNarrow(width: number, height: number, theme: string) {
    test.skip(BEFORE, 'captures only')
    test.setTimeout(180_000)
    const { app, port } = await launch()
    const { phone, cdp } = await openPhone(app, `http://127.0.0.1:${port}/`, { width, height })
    await phone.evaluate(value => localStorage.setItem('phone-theme', value), theme)
    await phone.reload()
    await expect(phone.locator('html')).toHaveAttribute('data-phone-theme', theme)
    await expect(phone.getByTestId('phone-session-list')).toBeVisible({ timeout: 20_000 })

    const bar = await expectBar(phone, width, height)
    expect((await rect(phone, '.phone-list')).bottom).toBeCloseTo(height - 72, 0)
    await scrollListNearEnd(phone)
    expect((await rect(phone, '.phone-list')).bottom).toBeCloseTo(bar.top - 8, 0)
    expect(await onTop(phone, BAR)).toBe(true)
    await shot(phone, '8762880f-list-scrolling')
    await scrollListToEnd(phone)
    const last = await rect(phone, row(LAST))
    expect(last.bottom, 'the last row clears the reserved area').toBeLessThanOrEqual(bar.top - 19)
    expect(await onTop(phone, row(LAST)), 'nothing is drawn over the last row').toBe(true)
    await shot(phone, '8762880f-list')

    await tap(cdp, phone, row(CHAT_ID))
    await expect(phone.getByTestId('phone-session')).toBeVisible()
    await expect(phone.getByTestId('chat-composer')).toBeVisible({ timeout: 20_000 })
    await expect(phone.locator(BAR), 'the bar under a session').toBeVisible()
    await expect(phone.locator(`${BAR} [aria-current="page"]`), 'no view is marked on a session').toHaveCount(0)
    const sessionBar = await expectBar(phone, width, height)
    expect((await rect(phone, '[data-testid="chat-composer"]')).bottom, 'the chat box sits above the bar').toBeLessThanOrEqual(sessionBar.top - 7.5)
    expect((await rect(phone, '.phone-main')).bottom, 'the session ends at the bar').toBeLessThanOrEqual(sessionBar.top - 7.5)
    expect(await onTop(phone, '[data-testid="chat-composer"]')).toBe(true)
    expect(await barRules(phone, '.phone-session-body .chat-view', 'padding-bottom'), 'the chat leaves the inset to the bar').not.toEqual([])
    await shot(phone, 'cb0c5a9d-session')

    const entries = await phone.evaluate(() => window.history.length)
    await tap(cdp, phone, '[data-testid="phone-tab-list"]')
    await expect.poll(() => sessionParam(phone)).toBeNull()
    await expect(phone.getByTestId('phone-session')).toHaveCount(0)
    await expect(phone.getByTestId('phone-session-list')).toBeVisible()
    await expect(phone.getByTestId('phone-tab-list')).toHaveAttribute('aria-current', 'page')
    expect(await phone.evaluate(() => window.history.length), 'List pushed an entry').toBe(entries + 1)
    await phone.evaluate(() => window.history.back())
    await expect.poll(() => sessionParam(phone)).toBe(CHAT_ID)
    await expect(phone.getByTestId('chat-composer')).toBeVisible()

    await tap(cdp, phone, '[data-testid="phone-board-entry"]')
    await expect(phone.getByTestId('phone-board-panel')).toBeVisible()
    await expect(phone.getByTestId('phone-board-entry')).toHaveAttribute('aria-current', 'page')
    expect((await rect(phone, '[data-testid="phone-board-panel"]')).bottom, 'the Board ends at the bar').toBeLessThanOrEqual(sessionBar.top - 7.5)
    expect(await onTop(phone, BAR)).toBe(true)
    expect(await barRules(phone, '[data-testid="phone-board-list"]', 'padding-bottom'), 'the Board list leaves the inset to the bar').not.toEqual([])
    const lastBoardRow = phone.getByTestId('phone-board-row').last()
    await lastBoardRow.scrollIntoViewIfNeeded()
    await expect(lastBoardRow).toBeInViewport({ ratio: 0.99 })
    expect(await lastBoardRow.evaluate(el => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(sessionBar.top - 7.5)
    await shot(phone, 'cb0c5a9d-board')
    await tap(cdp, phone, '[data-testid="phone-tab-map"]')
    await expect(phone.getByTestId('phone-map-panel')).toBeVisible()
    await tap(cdp, phone, '[data-testid="phone-map-mode-all"]')
    await expect(phone.getByTestId('phone-map-zoom-level')).toBeVisible()
    expect(await barRules(phone, '.phone-map-zoom', 'bottom'), 'the Map zoom leaves the inset to the bar').not.toEqual([])
    expect((await rect(phone, '.phone-map-zoom')).bottom).toBeLessThanOrEqual(sessionBar.top - 8)
    expect(await onTop(phone, '[data-testid="phone-map-zoom-in"]')).toBe(true)
    await shot(phone, 'map')
    await tap(cdp, phone, '[data-testid="phone-tab-list"]')
    await expect.poll(() => sessionParam(phone)).toBeNull()
    await expect(phone.getByTestId('phone-board-panel')).toHaveCount(0)
    await phone.evaluate(() => window.history.back())
    await expect.poll(() => sessionParam(phone), 'List over the Board took its entry: Back is the session').toBe(CHAT_ID)
    await expect(phone.getByTestId('phone-board-panel')).toHaveCount(0)

    await tap(cdp, phone, '[data-testid="phone-lens-terminal"]')
    await expect(phone.getByTestId('phone-terminal-type')).toBeVisible({ timeout: 20_000 })
    await tap(cdp, phone, '[data-testid="phone-terminal-type"]')
    await expect(phone.getByTestId('phone-key-bar')).toBeVisible({ timeout: 20_000 })
    expect((await rect(phone, '[data-testid="phone-key-bar"]')).bottom, 'the key bar sits above the bar').toBeLessThanOrEqual(sessionBar.top - 7.5)
    await shot(phone, 'cb0c5a9d-terminal')
    await tap(cdp, phone, '[data-testid="phone-lens-chat"]')
    await expect(phone.getByTestId('chat-composer')).toBeVisible()

    await phone.getByTestId('chat-composer').focus()
    await metrics(cdp, 416, width)
    await expect.poll(() => phone.evaluate(() => window.innerHeight)).toBe(416)
    await expect(phone.locator('html')).toHaveAttribute('data-keyboard', '')
    await expect(phone.locator(BAR), 'the bar goes with the keyboard up').toBeHidden()
    expect((await rect(phone, '[data-testid="chat-composer"]')).bottom).toBeLessThanOrEqual(416)
    expect((await rect(phone, '.phone-main')).bottom, 'the chat takes the bar\'s room').toBeGreaterThanOrEqual(415)
    await shot(phone, 'cb0c5a9d-keyboard')
    await phone.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await metrics(cdp, height, width)
    await expect(phone.locator('html')).not.toHaveAttribute('data-keyboard', '')
    await expect(phone.locator(BAR)).toBeVisible()

    await tap(cdp, phone, '[data-testid="phone-menu-button"]')
    await expect(phone.getByTestId('phone-sidebar')).toBeVisible()
    const drawer = await rect(phone, '[data-testid="phone-sidebar"]')
    const drawerBar = await expectBar(phone, drawer.width, height)
    expect(drawer.bottom).toBeCloseTo(drawerBar.top - 8, 0)
    await scrollListToEnd(phone)
    expect(await onTop(phone, row(LAST))).toBe(true)
    await shot(phone, 'cb0c5a9d-drawer')
}

test('T631 app: the bar under the list, session, Board, Map and drawer', () => checkNarrow(390, 844, 'light'))
test('T1785 app: 390 dark', () => checkNarrow(390, 844, 'dark'))
test('T1785 app: 344 dark', () => checkNarrow(344, 758, 'dark'))
test('T1785 app: 344 light', () => checkNarrow(344, 758, 'light'))

test('T1786 app: the bottom safe area adds to the reserved space', async () => {
    test.skip(BEFORE, 'captures only')
    const { app, port } = await launch()
    const { phone, cdp } = await openPhone(app, `http://127.0.0.1:${port}/`)
    await expect(phone.getByTestId('phone-session-list')).toBeVisible()
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { bottom: 34 } })
    await expect.poll(async () => (await rect(phone, '.phone-list')).bottom).toBe(844 - 72 - 34)
    await expectBar(phone, 390, 844, 34)
    await scrollListToEnd(phone)
    expect(await onTop(phone, row(LAST))).toBe(true)
    await shot(phone, 'safe-area')
})

test('T631 r2 wide: the bar under the sidebar only — the session, the Board and the Map keep the inset', async () => {
    test.skip(BEFORE, 'captures only')
    test.setTimeout(180_000)
    const { app, port } = await launch()
    const { phone, cdp } = await openPhone(app, `http://127.0.0.1:${port}/?session=${CHAT_ID}&view=chat`, { width: 1024, height: 768 })
    await expect(phone.getByTestId('phone-app')).toHaveClass(/phone-wide/, { timeout: 20_000 })
    await expect(phone.getByTestId('chat-composer')).toBeVisible({ timeout: 20_000 })
    const bar = await expectBar(phone, 300, 768)
    expect((await rect(phone, '.phone-list')).bottom).toBeCloseTo(bar.top - 8, 0)
    expect((await rect(phone, '.phone-main')).bottom, 'the session beside it runs to the bottom').toBeGreaterThanOrEqual(767)
    expect(await barRules(phone, '.phone-session-body .chat-view', 'padding-bottom'), 'the chat keeps its inset').toEqual([])
    await shot(phone, 'cb0c5a9d-wide-session')
    await tap(cdp, phone, '[data-testid="phone-lens-terminal"]')
    await expect(phone.getByTestId('phone-terminal-type')).toBeVisible({ timeout: 20_000 })
    await tap(cdp, phone, '[data-testid="phone-terminal-type"]')
    await expect(phone.getByTestId('phone-key-bar')).toBeVisible()
    expect(await barRules(phone, '[data-testid="phone-key-bar"]', 'padding-bottom'), 'the key bar keeps its inset').toEqual([])
    await tap(cdp, phone, '[data-testid="phone-board-entry"]')
    await expect(phone.getByTestId('phone-board-panel')).toBeVisible()
    expect((await rect(phone, '[data-testid="phone-board-panel"]')).bottom, 'the Board runs to the bottom').toBeGreaterThanOrEqual(767)
    expect(await barRules(phone, '[data-testid="phone-board-list"]', 'padding-bottom'), 'the Board list keeps its inset').toEqual([])
    await tap(cdp, phone, '[data-testid="phone-tab-map"]')
    await expect(phone.getByTestId('phone-map-panel')).toBeVisible()
    await tap(cdp, phone, '[data-testid="phone-map-mode-all"]')
    await expect(phone.getByTestId('phone-map-zoom-level')).toBeVisible()
    expect(await barRules(phone, '.phone-map-zoom', 'bottom'), 'the Map zoom keeps its inset').toEqual([])
    await shot(phone, 'cb0c5a9d-wide-map')
})
