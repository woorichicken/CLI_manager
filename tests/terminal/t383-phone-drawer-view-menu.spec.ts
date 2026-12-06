import { test, expect, type CDPSession, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult, resizeMainWindow } from './helpers'

/**
 * T383 — fb-1206 dcaf18b6: View ▾ menu inside the phone drawer (344×746, scale 3) must escape the drawer's clipping
 * so every menu item is completely visible inside the viewport and hittable across its full width via `elementFromPoint`.
 *
 * `T383_SHOTS=<dir>` · `T383_LABEL=before|after` writes `<dir>/<label>.png`. Fails on the build before this fix.
 */

const SHOTS = process.env.T383_SHOTS
const LABEL = process.env.T383_LABEL ?? 'after'
const OWNER = 'owner-t383@example.com'
const PORT = 47983
const CHIEF = 't383-chief-0000-4000-8000-000000000001'
const LEAD = 't383-lead0-0000-4000-8000-000000000002'
const LOOSE = 't383-loose-0000-4000-8000-000000000003'

let result: LaunchResult | null = null
const tempDirs: string[] = []
test.afterEach(async () => {
    if (result) {
        const done = result
        result = null
        const closed = await Promise.race([closeApp(done).then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 20_000))])
        if (!closed) {
            done.app.process().kill('SIGKILL')
            fs.rmSync(done.userDataDir, { recursive: true, force: true })
        }
    }
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

async function shot(page: Page): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(300)
    await page.screenshot({ path: path.join(SHOTS, `${LABEL}.png`) })
}

async function openPhone(app: ElectronApplication, url: string, partition: string): Promise<{ phone: Page; cdp: CDPSession }> {
    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow, session }, o) => {
        const jar = session.fromPartition(o.partition)
        jar.webRequest.onBeforeSendHeaders((details, callback) => {
            callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } })
        })
        const win = new BrowserWindow({ width: 344, height: 746, useContentSize: true, show: false, webPreferences: { partition: o.partition, backgroundThrottling: false } })
        void win.loadURL(o.url)
    }, { url, partition, owner: OWNER })
    const phone = await opened
    await phone.waitForLoadState('domcontentloaded')
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 344, height: 746, deviceScaleFactor: 3, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await phone.reload()
    await phone.waitForLoadState('domcontentloaded')
    return { phone, cdp }
}

async function tapAt(cdp: CDPSession, page: Page, x: number, y: number): Promise<void> {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    await page.waitForTimeout(60)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

async function tap(cdp: CDPSession, page: Page, selector: string): Promise<void> {
    const box = await page.locator(selector).first().boundingBox()
    expect(box, selector).not.toBeNull()
    await tapAt(cdp, page, box!.x + box!.width / 2, box!.y + box!.height / 2)
}

test('T383 dcaf18b6: phone drawer View ▾ menu escapes drawer clipping and every row is hittable inside 344×746', async () => {
    test.setTimeout(180_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t383-'))
    tempDirs.push(home)
    const dir = path.join(home, 'ws')
    fs.mkdirSync(dir, { recursive: true })
    const statusFile = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))

    result = await launchAppWithWorkspaces(
        [{
            id: 'ws-t383',
            name: 'lab383',
            path: dir,
            sessions: [
                { id: CHIEF, name: 'T383 chief', sessionFolderId: 'sf-a' },
                { id: LEAD, name: 'T383 lead', sessionFolderId: 'sf-a' },
                { id: LOOSE, name: 'T383 loose' }
            ]
        }],
        {
            settings: { phone: { enabled: true, port: PORT }, showHomeWorkspace: false },
            config: {
                sessionFolders: [{ id: 'sf-a', name: 'Alpha', isExpanded: true, createdAt: 1 }],
                sessionRelations: [{ from: CHIEF, to: LEAD, kind: 'opened', at: 1 }]
            },
            env: { CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile, CLIMANAGER_HOME: path.join(home, 'climanager') }
        }
    )
    const { app, page } = result
    await resizeMainWindow(app, 1280, 800)
    const state = await page.evaluate(() => window.api.getPhoneState())
    expect(state.running).toBe(true)

    const { phone, cdp } = await openPhone(app, `http://127.0.0.1:${state.port}/`, 't383')
    await expect(phone.locator('[data-testid="phone-session-row"]')).toHaveCount(3, { timeout: 15_000 })

    // Open a session so the session list becomes the slide-over ☰ drawer (86vw ≈ 296px on 344px screen)
    await tap(cdp, phone, `[data-testid="phone-session-row"][data-session-id="${LOOSE}"]`)
    await expect(phone.getByTestId('phone-session-title')).toHaveText('T383 loose')
    await tap(cdp, phone, '[data-testid="phone-menu-button"]')
    await expect(phone.locator('.phone-drawer')).toBeVisible()

    // Open View ▾ in the drawer header
    await tap(cdp, phone, '[data-testid="phone-list-view"]')
    const menu = phone.getByTestId('phone-list-view-menu')
    await expect(menu).toBeVisible()
    await shot(phone)

    // Verify menu and every option row are inside 344×746 AND not clipped by the 296px drawer
    const audit = await phone.evaluate(() => {
        const vw = window.innerWidth
        const vh = window.innerHeight
        const menuEl = document.querySelector<HTMLElement>('[data-testid="phone-list-view-menu"]')!
        const listEl = document.querySelector<HTMLElement>('[data-testid="phone-session-list"]')!
        const m = menuEl.getBoundingClientRect()
        const options = Array.from(menuEl.querySelectorAll<HTMLElement>('[data-view-option]')).map((btn) => {
            const r = btn.getBoundingClientRect()
            const pts = [
                { name: 'left', x: r.left + 12, y: r.top + r.height / 2 },
                { name: 'center', x: r.left + r.width / 2, y: r.top + r.height / 2 },
                { name: 'right', x: r.right - 12, y: r.top + r.height / 2 }
            ]
            const hits = pts.map((p) => {
                const el = document.elementFromPoint(p.x, p.y)
                return { name: p.name, x: Math.round(p.x), hit: el === btn || btn.contains(el) }
            })
            return {
                option: btn.dataset.viewOption,
                inViewport: r.left >= 0 && r.right <= vw + 0.5 && r.top >= 0 && r.bottom <= vh + 0.5,
                hits
            }
        })
        return {
            vw,
            vh,
            menuInViewport: m.left >= 0 && m.right <= vw + 0.5 && m.top >= 0 && m.bottom <= vh + 0.5,
            listHorizontalScroll: listEl.scrollWidth <= listEl.clientWidth + 0.5,
            options
        }
    })
    expect.soft(audit.menuInViewport, 'View menu stays inside 344×746 viewport').toBe(true)
    expect.soft(audit.listHorizontalScroll, 'drawer list does not gain horizontal overflow from the menu').toBe(true)
    expect.soft(audit.options.length, 'List and Tree options present').toBe(2)
    for (const row of audit.options) {
        expect.soft(row.inViewport, `${row.option} row inside viewport`).toBe(true)
        for (const h of row.hits) {
            expect.soft(h.hit, `${row.option} row hittable at ${h.name} (x=${h.x})`).toBe(true)
        }
    }

    // Tapping the right side of the Tree row (which extends outside the 296px drawer) switches view without closing the drawer
    const treeBox = (await menu.locator('[data-view-option="tree"]').boundingBox())!
    await tapAt(cdp, phone, treeBox.x + treeBox.width - 14, treeBox.y + treeBox.height / 2)
    await expect.soft(menu).toHaveCount(0)
    await expect.soft(phone.locator('.phone-drawer')).toBeVisible()
    await expect.soft(phone.getByTestId('phone-list-view')).toHaveAttribute('data-view', 'tree')

    // Reopen and tap outside (drawer title) to close without closing the drawer
    await tap(cdp, phone, '[data-testid="phone-list-view"]')
    await expect(menu).toBeVisible()
    await tap(cdp, phone, '.phone-list-title')
    await expect.soft(menu).toHaveCount(0)
    await expect.soft(phone.locator('.phone-drawer')).toBeVisible()
})
