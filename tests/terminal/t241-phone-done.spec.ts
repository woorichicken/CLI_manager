import { test, expect, type CDPSession, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { chooseSidebarView, closeApp, launchAppWithWorkspaces, type LaunchResult, REPO_ROOT, resizeMainWindow, setMainWindowSeen, termText, writeToTerminal } from './helpers'
import type { PhoneSession } from '../../src/shared/phone'

/**
 * T241 — the phone's session list shows the Mac's "Finished — not viewed yet" (agent visualisation r3).
 *
 * agent-mock --box sessions, no hooks, the phone server on and a 390×844 touch phone let in as the Mac's owner (T210's
 * way). A turn that ends while another session is on the Mac's screen: green in the sidebar (Show Session Status on)
 * and `done` + a green dot in the phone's list, with one "finished" alert in the push log. Opening it on the phone
 * keeps the green (the phone is not "seen"); opening it on the Mac clears both, with no second alert. With the
 * sidebar's setting off the phone still gets the green; turning the setting off while a session is green leaves the
 * phone's; and a turn the Mac watched end is never green on the phone.
 *
 * Test windows are never focused: the Mac's "seen" is set by hand (`setMainWindowSeen`), and `__phoneMacInUse` is
 * false so alerts go out. Alerts go to CLIMANAGER_PHONE_PUSH_LOG.
 *
 * Fails on the code before this change: the phone row stays `idle` (the phone's poller had no marks).
 * `T241_SHOTS=<dir>` + `T241_LABEL` save the 390 phone list and the 1280 Mac sidebar before the checks;
 * `T241_BEFORE=1` only captures (for the old build).
 */

const SHOTS = process.env.T241_SHOTS
const LABEL = process.env.T241_LABEL ?? 'after'
const BEFORE = process.env.T241_BEFORE === '1'
const OWNER = 'owner-t241@example.com'
const SERVE = { 'Tailscale-User-Login': OWNER, 'X-Forwarded-For': '100.101.102.103' }
const AGENT = `node ${path.join(REPO_ROOT, 'scripts/mock-cli/agent-mock.cjs')} --box --work-ms 2500`
const HOME = 's-t241-home'
const DONE = 's-t241-done'
const WATCH = 's-t241-watch'
const KEYS = { p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM', auth: 'tBHItJI5svbpez7KI4CCXg' }

let result: LaunchResult | null = null
const tempDirs: string[] = []
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

interface Launched {
    result: LaunchResult
    port: number
    pushLog: string
}

async function launch(showSessionStatus: boolean): Promise<Launched> {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t241-'))
    tempDirs.push(home)
    const pushLog = path.join(home, 'push.log')
    const statusFile = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    result = await launchAppWithWorkspaces(
        [{
            id: 'w-t241',
            name: 'T241 phone done',
            sessions: [
                { id: HOME, name: 'T241 home' },
                // cliToolName: the push and the droplet tell agents' turns only (PhonePush session().agent)
                { id: DONE, name: 'T241 worker done', initialCommand: AGENT, cliToolName: 'claude' },
                { id: WATCH, name: 'T241 worker watched', initialCommand: AGENT, cliToolName: 'claude' }
            ]
        }],
        {
            settings: {
                hooks: { enabled: false, claudeCode: { enabled: true, detectRunning: true, detectReady: true, detectError: false, showInSidebar: true, autoDismissSeconds: 5 } },
                showSessionStatus,
                showHomeWorkspace: false,
                phone: { enabled: true, port: 0 }
            },
            env: {
                CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile,
                CLIMANAGER_HOME: path.join(home, 'climanager'),
                CLIMANAGER_PHONE_PUSH_LOG: pushLog,
                CLIMANAGER_PHONE_FINISH_MIN_MS: '500'
            }
        }
    )
    const { app, page } = result
    await resizeMainWindow(app, 1280, 800)
    await setMainWindowSeen(result, true)
    await app.evaluate(() => { (globalThis as { __phoneMacInUse?: boolean }).__phoneMacInUse = false })
    await expect.poll(() => page.evaluate(() => window.api.getPhoneState().then((s) => s.running)), { timeout: 15_000 }).toBe(true)
    const port = (await page.evaluate(() => window.api.getPhoneState())).port ?? 0
    expect(port).toBeGreaterThan(0)
    for (const id of [DONE, WATCH]) await expect.poll(() => termText(page, id), { timeout: 20_000 }).toContain('❯')
    // alerts on, the way the page subscribes (headless Chromium has no push service)
    const subscribe = await fetch(`http://127.0.0.1:${port}/api/phone/push/subscribe`, {
        method: 'POST',
        headers: { ...SERVE, 'Content-Type': 'application/json' },
        body: JSON.stringify({ subscription: { endpoint: 'https://push.example/t241', keys: KEYS } })
    })
    expect(subscribe.status).toBe(200)
    return { result, port, pushLog }
}

/** a 390×844 touch phone let in as `tailscale serve` lets the Mac's owner in */
async function openPhone(app: ElectronApplication, url: string): Promise<{ phone: Page; cdp: CDPSession }> {
    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow, session }, o) => {
        const jar = session.fromPartition(o.partition)
        jar.webRequest.onBeforeSendHeaders((details, callback) => {
            callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } })
        })
        const win = new BrowserWindow({ width: 390, height: 844, useContentSize: true, show: false, webPreferences: { partition: o.partition, backgroundThrottling: false } })
        void win.loadURL(o.url)
    }, { url, partition: 't241-phone', owner: OWNER })
    const phone = await opened
    await phone.waitForLoadState('domcontentloaded')
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await phone.reload()
    await phone.waitForLoadState('domcontentloaded')
    return { phone, cdp }
}

async function tap(cdp: CDPSession, page: Page, selector: string): Promise<void> {
    const box = await page.locator(selector).first().boundingBox()
    expect(box, selector).not.toBeNull()
    const at = { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
    await page.waitForTimeout(60)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

const row = (id: string) => `[data-testid="phone-session-row"][data-session-id="${id}"]`
const sidebarDot = (page: Page, id: string) => page.locator(`[data-session-item="${id}"] [data-session-status]`)
const finished = (log: string, name: string): number =>
    (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as { payload: { title: string } }) : [])
        .filter((line) => line.payload.title === `${name} finished`).length
async function listedState(phone: Page, id: string): Promise<string | undefined> {
    return phone.evaluate(async (sid) => ((await (await fetch('/api/phone/sessions')).json()) as { sessions: PhoneSession[] }).sessions.find((s) => s.id === sid)?.state, id)
}

/** One mock turn ("go" → ANSWER) in a session, waiting for its answer. */
async function runTurn(page: Page, id: string, n: number): Promise<void> {
    await writeToTerminal(page, id, 'go\r')
    await expect.poll(() => termText(page, id), { timeout: 20_000 }).toContain(`ANSWER[${n}]: go`)
}

async function shot(page: Page, name: string, setSize?: () => Promise<void>): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await setSize?.()
    await page.waitForTimeout(600)
    await page.screenshot({ path: path.join(SHOTS, `${LABEL}-${name}.png`) })
}

test('T241 app: a turn that ends off the Mac screen is green in the sidebar and the phone list; the Mac looking clears both', async () => {
    test.setTimeout(180_000)
    const { result: ctx, port, pushLog } = await launch(true)
    const { app, page } = ctx
    await chooseSidebarView(page, 'list')
    await page.locator(`[data-session-item="${HOME}"]`).click()
    const { phone, cdp } = await openPhone(app, `http://127.0.0.1:${port}/`)
    await expect(phone.locator(row(DONE))).toBeVisible({ timeout: 15_000 })

    await runTurn(page, DONE, 1)
    if (BEFORE) {
        await page.waitForTimeout(3000)
        await shot(phone, 'phone-list-390')
        await shot(page, 'mac-sidebar-1280')
        return
    }
    await expect(sidebarDot(page, DONE)).toHaveAttribute('data-session-status', 'done', { timeout: 15_000 })
    const doneRow = phone.locator(row(DONE))
    await expect(doneRow).toHaveAttribute('data-state', 'done', { timeout: 15_000 })
    await shot(phone, 'phone-list-390')
    await shot(page, 'mac-sidebar-1280')
    await expect(doneRow.locator('.phone-dot')).toHaveClass(/phone-dot-done/)
    expect(await doneRow.locator('.phone-dot').evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(52, 211, 153)')
    await expect(doneRow.locator('.phone-dot')).toHaveAttribute('title', 'Finished — not viewed yet')
    await expect(doneRow).toContainText('Finished — not viewed yet')
    // the turn-end alert, once
    await expect.poll(() => finished(pushLog, 'T241 worker done'), { timeout: 10_000 }).toBe(1)
    // the other agent has not run: idle on both
    await expect(phone.locator(row(WATCH))).toHaveAttribute('data-state', 'idle')

    // opening it on the phone is not "seen" on the Mac
    await tap(cdp, phone, row(DONE))
    await expect(phone.getByTestId('phone-session')).toHaveAttribute('data-session-id', DONE, { timeout: 10_000 })
    await phone.waitForTimeout(2500)
    expect(await listedState(phone, DONE)).toBe('done')
    await expect(sidebarDot(page, DONE)).toHaveAttribute('data-session-status', 'done')

    // the Mac opens it: both clear, no second alert
    await page.locator(`[data-session-item="${DONE}"]`).click()
    await expect(sidebarDot(page, DONE)).toHaveCount(0, { timeout: 10_000 })
    await expect.poll(() => listedState(phone, DONE), { timeout: 10_000 }).toBe('idle')
    // the open session's header dot follows the list
    await expect(phone.locator('.phone-header .phone-dot')).toHaveClass(/phone-dot-idle/, { timeout: 10_000 })
    await page.locator(`[data-session-item="${HOME}"]`).click()
    await page.waitForTimeout(2500)
    expect(await listedState(phone, DONE)).toBe('idle')
    expect(finished(pushLog, 'T241 worker done')).toBe(1)
})

test('T241 app: the sidebar setting off — the phone still turns green, keeps it as the setting goes off, and not for a watched turn', async () => {
    test.setTimeout(180_000)
    const { result: ctx, port, pushLog } = await launch(true)
    const { app, page } = ctx
    await chooseSidebarView(page, 'list')
    await page.locator(`[data-session-item="${HOME}"]`).click()
    const { phone } = await openPhone(app, `http://127.0.0.1:${port}/`)
    await expect(phone.locator(row(DONE))).toBeVisible({ timeout: 15_000 })

    // green on both, then the sidebar's setting goes off: the sidebar's dot goes, the phone's stays
    await runTurn(page, DONE, 1)
    await expect(sidebarDot(page, DONE)).toHaveAttribute('data-session-status', 'done', { timeout: 15_000 })
    await expect(phone.locator(row(DONE))).toHaveAttribute('data-state', 'done', { timeout: 15_000 })
    await page.evaluate(async () => {
        const settings = await window.api.getSettings()
        await window.api.saveSettings({ ...settings, showSessionStatus: false })
    })
    await expect(sidebarDot(page, DONE)).toHaveCount(0, { timeout: 10_000 })
    await page.waitForTimeout(2500)
    expect(await listedState(phone, DONE)).toBe('done')
    await expect(phone.locator(row(DONE))).toHaveAttribute('data-state', 'done')

    // setting off, the Mac watching when a turn ends: never green on the phone
    await page.locator(`[data-session-item="${WATCH}"]`).click()
    await runTurn(page, WATCH, 1)
    await page.waitForTimeout(2500)
    expect(await listedState(phone, WATCH)).toBe('idle')
    await page.locator(`[data-session-item="${HOME}"]`).click()
    await page.waitForTimeout(2500)
    expect(await listedState(phone, WATCH)).toBe('idle')
    await expect(phone.locator(row(WATCH))).toHaveAttribute('data-state', 'idle')

    // setting off, a turn that ends off screen: green on the phone only, one alert
    await runTurn(page, DONE, 2)
    await expect.poll(() => listedState(phone, DONE), { timeout: 15_000 }).toBe('done')
    await expect(sidebarDot(page, DONE)).toHaveCount(0)
    // the Mac looks: the phone's goes
    await page.locator(`[data-session-item="${DONE}"]`).click()
    await expect.poll(() => listedState(phone, DONE), { timeout: 10_000 }).toBe('idle')
    // one alert so far for this session: the second turn is inside the push's one-a-minute gap, and done → idle is none
    expect(finished(pushLog, 'T241 worker done')).toBe(1)
})
