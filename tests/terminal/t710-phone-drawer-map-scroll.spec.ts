import { test, expect, type CDPSession, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { SessionRelation } from '../../src/shared/types'
import { closeApp, launchAppWithWorkspaces, type LaunchResult, resizeMainWindow } from './helpers'

/**
 * T710 — fb-1220 on a 390×844 touch phone (CDP touch, scale 3, the owner's serve header, light theme — T641's way):
 *  a19f9c58  the session head's leftmost button opens the session list (the drawer): it is drawn as a sidebar panel,
 *            not a ‹ that reads as «back»; still «Sessions», still a 44px target, still opens the drawer.
 *  4741101f  Map › All with a four-level tree: the pills are wide enough that the sample names are not cut, the first
 *            zoom stops at 80% instead of shrinking to fit, and a real finger swipe scrolls it sideways — back from the
 *            left edge too, without opening the drawer — and after a zoom both ways; a tap still opens, a hold still centres — and its release opens no other pill that Around drew under the finger.
 * Fails on the code before it. `T710_SHOTS=<dir>` saves `<report id8>-<screen>-<T710_LABEL>.png` before the checks.
 */

const SHOTS = process.env.T710_SHOTS
const LABEL = process.env.T710_LABEL ?? 'after'
const OWNER = 'owner-t710@example.com'
const SESSIONS: Array<{ id: string; name: string }> = [
    { id: 's-t710-top', name: 'T710 총괄' },
    { id: 's-t710-chief', name: '공모전 - 팀장' },
    { id: 's-t710-lead', name: '러다이트 각색 정리' },
    { id: 's-t710-oss', name: 'OSS 드라마 실험 정리' },
    { id: 's-t710-port', name: 'OSS 이식 실험' },
    { id: 's-t710-short', name: '숏드라마 수정 초안' },
    { id: 's-t710-batch', name: '제작 묶음 A 1211' },
    { id: 's-t710-lotte', name: 'LOTTE 디지털 제안' },
    ...Array.from({ length: 7 }, (_, i) => ({ id: `s-t710-more-${i}`, name: `숏드라마 유입 ${i + 1}` }))
]
const [TOP, CHIEF, LEAD, OSS, PORT, SHORT, BATCH, LOTTE] = SESSIONS.map((s) => s.id)
const RELATIONS: SessionRelation[] = [
    { from: TOP, to: CHIEF, kind: 'opened', at: 1 },
    { from: CHIEF, to: LEAD, kind: 'opened', at: 2 },
    { from: LEAD, to: OSS, kind: 'opened', at: 3 },
    { from: LEAD, to: PORT, kind: 'opened', at: 4 },
    { from: LEAD, to: SHORT, kind: 'opened', at: 5 },
    { from: CHIEF, to: BATCH, kind: 'opened', at: 6 },
    { from: CHIEF, to: LOTTE, kind: 'opened', at: 7 },
    ...Array.from({ length: 7 }, (_, i): SessionRelation => ({ from: CHIEF, to: `s-t710-more-${i}`, kind: 'opened', at: 8 + i }))
]

let result: LaunchResult | null = null
const tempDirs: string[] = []
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

async function launch(): Promise<{ app: ElectronApplication; port: number }> {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t710-'))
    tempDirs.push(home)
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const statusFile = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    result = await launchAppWithWorkspaces([{ id: 'ws-t710', name: 'T710 project', path: project, sessions: SESSIONS }], {
        settings: { phone: { enabled: true, port: 0 }, showHomeWorkspace: false },
        config: { sessionRelations: RELATIONS },
        env: { CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile, CLIMANAGER_HOME: path.join(home, 'climanager') }
    })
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
    }, { url, partition: 't710-phone', owner: OWNER })
    const phone = await opened
    await phone.waitForLoadState('domcontentloaded')
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } })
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

async function swipe(cdp: CDPSession, page: Page, from: { x: number; y: number }, dx: number, dy = 0): Promise<void> {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] })
    const steps = 12
    for (let i = 1; i <= steps; i++) {
        await page.waitForTimeout(16)
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from.x + (dx * i) / steps, y: from.y + (dy * i) / steps }] })
    }
    await page.waitForTimeout(16)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await page.waitForTimeout(400)
}

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(SHOTS, `${name}-${LABEL}.png`) })
}

const row = (id: string) => `[data-testid="phone-session-row"][data-session-id="${id}"]`
const node = (id: string) => `[data-testid="phone-map-node"][data-session-id="${id}"]`
const scroll = (page: Page) =>
    page.getByTestId('phone-map-canvas').evaluate((el) => ({ left: el.scrollLeft, top: el.scrollTop, width: el.scrollWidth, height: el.scrollHeight, clientWidth: el.clientWidth, clientHeight: el.clientHeight }))

test('T710 a19f9c58: the session head opens the session list with a sidebar icon, not a ‹', async () => {
    test.setTimeout(120_000)
    const { app, port } = await launch()
    const { phone, cdp } = await openPhone(app, `http://127.0.0.1:${port}/`)
    await expect(phone.locator(row(OSS))).toBeVisible({ timeout: 20_000 })
    await tap(cdp, phone, row(OSS))
    await expect(phone.locator(`[data-testid="phone-session"][data-session-id="${OSS}"]`)).toBeVisible()
    await expect(phone.locator('html')).toHaveAttribute('data-phone-theme', 'light')
    await shot(phone, 'a19f9c58-session-head')
    const button = phone.getByTestId('phone-menu-button')
    const icon = await button.evaluate((el) => {
        const svg = el.querySelector('svg')!
        const r = el.getBoundingClientRect()
        return { cls: svg.getAttribute('class') ?? '', w: r.width, h: r.height }
    })
    expect.soft(icon.cls, 'a sidebar panel, like the Mac').toContain('lucide-panel-left')
    expect.soft(icon.cls, 'not the chevron that reads as back').not.toContain('chevron-left')
    expect(icon.w).toBeGreaterThanOrEqual(44)
    expect(icon.h).toBeGreaterThanOrEqual(44)
    await expect(button).toHaveAttribute('aria-label', 'Sessions')
    await tap(cdp, phone, '[data-testid="phone-menu-button"]')
    await expect(phone.getByTestId('phone-app')).toHaveAttribute('data-drawer', 'open')
    await expect(phone.locator(row(OSS))).toBeVisible()
})

test('T710 4741101f: Map › All opens wide enough to read, scrolls sideways under a finger, and after a zoom', async () => {
    test.setTimeout(180_000)
    const { app, port } = await launch()
    const { phone, cdp } = await openPhone(app, `http://127.0.0.1:${port}/`)
    await expect(phone.locator(row(OSS))).toBeVisible({ timeout: 20_000 })
    await tap(cdp, phone, row(OSS))
    await expect(phone.getByTestId('phone-session')).toBeVisible()
    await tap(cdp, phone, '[data-testid="phone-tab-map"]')
    await expect(phone.getByTestId('phone-map-panel')).toBeVisible()
    await tap(cdp, phone, '[data-testid="phone-map-mode-all"]')
    await expect(phone.getByTestId('phone-map-mode-all')).toHaveAttribute('aria-selected', 'true')
    await expect(phone.locator('[data-testid="phone-map-node"]')).toHaveCount(SESSIONS.length)
    await shot(phone, '4741101f-map-all')

    const level = Number((await phone.getByTestId('phone-map-zoom-level').textContent())?.replace('%', ''))
    const names = await phone.locator('[data-testid="phone-map-node"]').evaluateAll((pills) =>
        pills.map((pill) => {
            const name = pill.querySelector('.phone-map-pill-name') as HTMLElement
            return { id: pill.getAttribute('data-session-id'), shown: pill.getBoundingClientRect().width, cut: name.scrollWidth > name.clientWidth + 1 || name.scrollHeight > name.clientHeight + 1 }
        })
    )
    const detail = JSON.stringify({ level, names })
    expect.soft(level, `opens at 80% or more ${detail}`).toBeGreaterThanOrEqual(80)
    for (const name of names) {
        expect.soft(name.shown, `pill drawn 140px or wider ${detail}`).toBeGreaterThanOrEqual(140)
        expect.soft(name.cut, `name not cut ${name.id} ${detail}`).toBe(false)
    }

    const start = await scroll(phone)
    expect.soft(start.width, `wider than the phone ${JSON.stringify(start)}`).toBeGreaterThan(start.clientWidth + 100)
    const canvas = (await phone.getByTestId('phone-map-canvas').boundingBox())!
    const y = canvas.y + canvas.height * 0.45
    await swipe(cdp, phone, { x: canvas.x + canvas.width - 40, y }, -220)
    const moved = await scroll(phone)
    expect.soft(moved.left, `a finger swipe scrolls it sideways ${JSON.stringify({ start, moved })}`).toBeGreaterThan(start.left + 60)
    await expect(phone.getByTestId('phone-map-panel'), 'a swipe over pills opens nothing').toBeVisible()
    await shot(phone, '4741101f-map-scrolled')

    await swipe(cdp, phone, { x: canvas.x + 8, y }, 220)
    const back = await scroll(phone)
    expect.soft(back.left, `back from the left edge ${JSON.stringify({ moved, back })}`).toBeLessThan(moved.left - 60)
    await expect(phone.getByTestId('phone-app'), 'the edge swipe scrolls the map, not the drawer').toHaveAttribute('data-drawer', 'closed')

    await tap(cdp, phone, '[data-testid="phone-map-zoom-in"]')
    await tap(cdp, phone, '[data-testid="phone-map-zoom-in"]')
    await expect.poll(async () => Number((await phone.getByTestId('phone-map-zoom-level').textContent())?.replace('%', ''))).toBeGreaterThan(level)
    const zoomed = await scroll(phone)
    expect.soft(zoomed.height, `taller than the canvas after zoom ${JSON.stringify(zoomed)}`).toBeGreaterThan(zoomed.clientHeight)
    await swipe(cdp, phone, { x: canvas.x + canvas.width - 40, y }, -200, -200)
    const both = await scroll(phone)
    expect.soft(both.left, `sideways after zoom ${JSON.stringify({ zoomed, both })}`).toBeGreaterThan(zoomed.left + 60)
    expect.soft(both.top, `down after zoom ${JSON.stringify({ zoomed, both })}`).toBeGreaterThan(zoomed.top + 60)

    await phone.locator(node(LEAD)).scrollIntoViewIfNeeded()
    await phone.waitForTimeout(400)
    await tap(cdp, phone, node(LEAD), 700)
    // the hold puts it in the middle; the release lands on whatever pill Around drew under the finger and opens nothing
    await expect(phone.getByTestId('phone-map-mode-around')).toHaveAttribute('aria-selected', 'true')
    await expect(phone.locator(node(LEAD))).toHaveAttribute('data-role', 'center')
    await phone.waitForTimeout(500)
    await expect(phone.getByTestId('phone-map-panel')).toBeVisible()
    await expect(phone.locator('[data-testid="phone-session"]:not([data-session-id="' + OSS + '"])')).toHaveCount(0)
    await tap(cdp, phone, '[data-testid="phone-map-mode-all"]')
    await phone.locator(node(LOTTE)).scrollIntoViewIfNeeded()
    await tap(cdp, phone, node(LOTTE))
    await expect(phone.locator(`[data-testid="phone-session"][data-session-id="${LOTTE}"]`)).toBeVisible()
})
