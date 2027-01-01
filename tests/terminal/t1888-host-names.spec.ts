import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow, writeToTerminal, type LaunchResult } from './helpers'
import { sandbox } from './fixtures/fake-ssh-host'

/**
 * T1888 (app) — sessions on another machine are called by its name in Settings › Remote hosts on the sidebar, the tab, the
 * Map, Work, the band of a lost connection and the phone (report 22c8685d); the alias is in the tooltip, and is the name
 * again once the entry is gone. T1888_SHOTS=<dir> keeps pictures, named by T1888_LABEL; T1888_BEFORE=1 takes only those.
 */

const SHOTS = process.env.T1888_SHOTS
const LABEL = process.env.T1888_LABEL ?? 'after'
const OWNER = 'owner-t1888@example.com'
const NAMED = 't1888-named'
const PLAIN = 't1888-plain'
const ALIAS = 'build-box-01'
const NAME = 'Studio Mac'

let ctx: LaunchResult | null = null
const temps: string[] = []
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(500)
    await page.screenshot({ path: path.join(SHOTS, `${name}-${LABEL}.png`) })
}

test('T1888 one name for a host everywhere, the alias in the tooltip', async () => {
    test.setTimeout(150_000)
    const box = sandbox()
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1888-'))
    temps.push(box.root, folder)
    const statusFile = path.join(box.root, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    ctx = await launchAppWithWorkspaces([{ id: 'ws-t1888', name: 'Shop', path: folder, sessions: [
        { id: NAMED, name: 'Checkout tests', remote: { host: ALIAS, cwd: '~' } },
        { id: PLAIN, name: 'Old server', remote: { host: 'kim@unlisted-box', cwd: '~' } },
        { id: 't1888-local', name: 'Front page' }
    ] }], {
        settings: { phone: { enabled: true, port: 0 }, showHomeWorkspace: false, showBots: false, showSessionStatus: false },
        config: { remoteHosts: [{ id: 'h-studio', name: NAME, target: ALIAS, enabled: true, createdAt: 1 }] },
        env: { CLIMANAGER_HOME: path.join(box.root, 'climanager'), CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh'), CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile }
    })
    const { app, page } = ctx
    await resizeMainWindow(app, 1200, 800)
    const mark = (root: string, id = NAMED) => page.locator(`${root}="${id}"] [data-session-host]`).first()
    const row = mark('[data-session-item')
    await expect(row).toHaveAttribute('data-remote-state', 'connected', { timeout: 20_000 })
    await page.locator(`[data-session-item="${PLAIN}"]`).first().click()
    await page.locator(`[data-session-item="${NAMED}"]`).first().click()
    await shot(page, 'sidebar')

    const before = process.env.T1888_BEFORE === '1'
    if (!before) {
        await expect(row).toHaveText(NAME)
        await expect(row).toHaveAttribute('title', new RegExp(`^Runs on ${NAME} \\(${ALIAS}\\) over ssh`))
        await expect(mark('[data-session-tab')).toHaveAttribute('aria-label', new RegExp(NAME))
        await expect(mark('[data-session-item', PLAIN)).toHaveText('unlisted-box')
        await expect(mark('[data-session-item', PLAIN)).toHaveAttribute('title', /^Runs on kim@unlisted-box over ssh/)
    }

    await page.keyboard.press('Meta+5')
    await expect(page.locator(`[data-map-page] [data-map-node="${NAMED}"]`)).toBeVisible({ timeout: 15_000 })
    await page.locator(`[data-map-page] [data-map-node="${NAMED}"]`).hover()
    await expect(page.locator('[data-map-card]')).toBeVisible()
    await shot(page, 'map')
    if (!before) {
        await expect(page.locator('[data-map-card] [data-session-host]')).toHaveText(NAME)
        expect(await page.locator(`[data-map-page] [data-map-node="${NAMED}"]`).getAttribute('aria-label')).toContain(`(on ${NAME})`)
    }
    await page.keyboard.press('Meta+4')
    await expect(page.locator('[data-board-page]')).toHaveAttribute('data-active', 'true')
    await expect(page.locator('[data-board-loading]')).toHaveCount(0, { timeout: 15_000 })
    await page.locator('button[data-work-view="list"]').click()
    await expect(mark('[data-board-page] [data-board-card')).toBeVisible()
    await shot(page, 'work')
    if (!before) await expect(mark('[data-board-page] [data-board-card')).toHaveText(NAME)

    const { port } = await page.evaluate(() => window.api.getPhoneState())
    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow, session }, o) => {
        session.fromPartition('t1888-phone').webRequest.onBeforeSendHeaders((details, callback) => {
            callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } })
        })
        void new BrowserWindow({ width: 390, height: 844, useContentSize: true, show: false, webPreferences: { partition: 't1888-phone', backgroundThrottling: false } }).loadURL(o.url)
    }, { owner: OWNER, url: `http://127.0.0.1:${port}/` })
    const phone = await opened
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await phone.reload()
    const phoneRow = phone.locator(`[data-testid="phone-session-row"][data-session-id="${NAMED}"]`)
    await expect(phoneRow).toBeVisible({ timeout: 15_000 })
    await shot(phone, 'phone-list')
    if (!before) {
        await expect(phoneRow.getByTestId('phone-host-tag')).toHaveText(NAME)
        await expect(phone.locator(`[data-testid="phone-session-row"][data-session-id="${PLAIN}"]`).getByTestId('phone-host-tag')).toHaveText('unlisted-box')
        const tag = (await phoneRow.getByTestId('phone-host-tag').boundingBox())!
        expect(tag.x + tag.width).toBeLessThanOrEqual(390)
    }

    await page.locator(`[data-session-item="${NAMED}"]`).first().click()
    fs.writeFileSync(path.join(box.root, 'ssh-hold'), '')
    await writeToTerminal(page, NAMED, 'exit 255\r')
    const band = page.locator('[data-remote-connection-bar="waiting"]:visible')
    await expect(band).toBeVisible({ timeout: 15_000 })
    await shot(page, 'lost')
    if (before) return
    await expect(band).toContainText(`Connection to ${NAME} lost`)
    fs.rmSync(path.join(box.root, 'ssh-hold'))

    await page.keyboard.press('Meta+5')
    const pill = page.locator(`[data-map-page] [data-map-node="${NAMED}"]`)
    await expect(pill).toHaveAttribute('aria-label', new RegExp(`\\(on ${NAME}\\)`))
    await page.evaluate((entry) => window.api.updateRemoteHost('h-studio', entry), { name: 'Render farm' })
    await expect(row).toHaveText('Render farm')
    await expect(pill).toHaveAttribute('aria-label', /\(on Render farm\)/)
    await expect(phoneRow.getByTestId('phone-host-tag')).toHaveText('Render farm', { timeout: 15_000 })
    await page.evaluate(() => window.api.removeRemoteHost('h-studio'))
    await expect(row).toHaveText(ALIAS)
    await expect(phoneRow.getByTestId('phone-host-tag')).toHaveText(ALIAS, { timeout: 15_000 })
    expect(ctx.pageErrors).toEqual([])
})
