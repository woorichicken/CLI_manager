import { test, expect, type CDPSession, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'

/**
 * T2082 — the phone's settings menu on a low screen (a small phone with the browser's bars, a phone on its side): it
 * scrolls inside itself and ends above the tabs, so its last switch can be pressed. A tall phone has it whole, as before.
 * T2082_SHOTS=<dir> saves the menu's top and end on the low screens.
 */

const OWNER = 'owner@example.com'
const MENU = '[data-testid="phone-settings-menu"]'
const LAST = '[data-testid="phone-setting-asleep-bots"]'
const BUTTON = '[data-testid="phone-settings-button"]'

let ctx: LaunchResult
let home: string
let phone: Page
let cdp: CDPSession
let base: string

test.beforeAll(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t2082-'))
    const status = path.join(home, 'status.json')
    fs.writeFileSync(status, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'studio.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    ctx = await launchAppWithWorkspaces([{ id: 'grove', name: 'Grove', path: home, sessions: [{ id: 'oak', name: 'Oak' }] }], {
        settings: { phone: { enabled: true, port: 0 }, showHomeWorkspace: false },
        env: { CLIMANAGER_HOME: path.join(home, 'app'), CLIMANAGER_PHONE_TAILSCALE_STATUS: status }
    })
    await expect.poll(() => ctx.page.evaluate(() => window.api.getPhoneState().then((s) => s.running))).toBe(true)
    base = `http://127.0.0.1:${(await ctx.page.evaluate(() => window.api.getPhoneState())).port}/`
    const opened = ctx.app.waitForEvent('window')
    await ctx.app.evaluate(({ BrowserWindow, session }, { url, owner }) => {
        session.fromPartition('t2082').webRequest.onBeforeSendHeaders(({ requestHeaders }, callback) => {
            callback({ requestHeaders: { ...requestHeaders, 'Tailscale-User-Login': owner, 'X-Forwarded-For': '100.101.102.103' } })
        })
        void new BrowserWindow({ width: 390, height: 844, useContentSize: true, show: false, webPreferences: { partition: 't2082', backgroundThrottling: false } }).loadURL(url)
    }, { url: base, owner: OWNER })
    phone = await opened
    cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
})
test.afterAll(async () => {
    await closeApp(ctx)
    fs.rmSync(home, { recursive: true, force: true })
})

async function tap(selector: string): Promise<void> {
    const box = (await phone.locator(selector).boundingBox())!
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

async function openMenu(width: number, height: number, isDrawer: boolean): Promise<void> {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true })
    await phone.evaluate(() => localStorage.clear())
    await phone.goto(isDrawer ? `${base}?session=oak&view=terminal` : base)
    if (isDrawer) await tap('[data-testid="phone-menu-button"]')
    await expect(phone.locator(BUTTON)).toBeVisible()
    await phone.waitForTimeout(300)
    await tap(BUTTON)
    await expect(phone.locator(MENU)).toBeVisible()
}

const shot = async (name: string): Promise<void> => {
    if (process.env.T2082_SHOTS) await phone.screenshot({ path: path.join(process.env.T2082_SHOTS, `${name}.png`) })
}

for (const { width, height, isDrawer } of [
    { width: 344, height: 500, isDrawer: false },
    { width: 344, height: 500, isDrawer: true },
    { width: 740, height: 344, isDrawer: false }
]) test(`T2082 the settings menu ends above the tabs and its last switch is pressed: ${width}x${height}${isDrawer ? ', in the drawer' : ''}`, async () => {
    const name = `settings-${width}x${height}${isDrawer ? '-drawer' : ''}-light`
    await openMenu(width, height, isDrawer)
    await shot(`${name}-top`)
    const menu = (await phone.locator(MENU).boundingBox())!
    const tabs = (await phone.getByTestId('phone-tabbar').boundingBox())!
    expect(menu.y + menu.height).toBeLessThanOrEqual(tabs.y)

    await cdp.send('Input.synthesizeScrollGesture', { x: menu.x + menu.width / 2, y: menu.y + menu.height / 2, yDistance: -900, gestureSourceType: 'touch', speed: 3000 })
    await expect.poll(() => phone.locator(MENU).evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop))).toBe(0)
    expect(await phone.evaluate(() => window.scrollY)).toBe(0)
    await shot(`${name}-end`)
    const box = (await phone.locator(LAST).boundingBox())!
    expect(box.y).toBeGreaterThanOrEqual(menu.y)
    expect(box.y + box.height).toBeLessThanOrEqual(menu.y + menu.height)
    await tap(LAST)
    await expect(phone.locator(LAST)).toBeChecked()
    expect(await phone.evaluate(() => JSON.parse(localStorage.getItem('phone-chat-settings')!).showAsleepBots)).toBe(true)
})

for (const { width, height, isDrawer } of [
    { width: 390, height: 844, isDrawer: false },
    { width: 344, height: 746, isDrawer: false },
    { width: 344, height: 746, isDrawer: true }
]) test(`T2082 the settings menu is whole on a tall phone: ${width}x${height}${isDrawer ? ', in the drawer' : ''}`, async () => {
    await openMenu(width, height, isDrawer)
    expect(await phone.locator(MENU).evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0)
    const places = (): Promise<number[][]> => phone.locator(MENU).evaluate((el) => [el, ...Array.from(el.querySelectorAll('*'))].map((part) => {
        const { x, y, width, height } = part.getBoundingClientRect()
        return [x, y, width, height]
    }))
    const drawn = await places()
    await phone.locator(MENU).evaluate((el) => { Object.assign(el.style, { maxHeight: 'none', overflow: 'visible' }) })
    expect(await places(), 'laid out as without a limit').toEqual(drawn)
})
