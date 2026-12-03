import { test, expect, type CDPSession, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult, resizeMainWindow } from './helpers'

/**
 * T248 — phone-gap-1202: the phone's session list head, as the Mac sidebar's toolbar (T192 · 09aa3d01).
 * - `View ▾`: one chip and a menu instead of the List · Tree buttons — the current view ✓, a tap outside closes,
 *   Tree only while the Mac shows its Tree (the saved choice stays), kept as `phone-session-layout`.
 * - Fold every session folder at once (and «No folder»), back the same way: List only, hidden while searching,
 *   kept in `phone-session-folders-collapsed` (T173's key).
 * - r2 (with #247's status line): the head is «All sessions · n · View ▾ · fold-all · search», the status line right
 *   under it (the Mac sidebar's order) — no «N waiting» in the head any more (the waiting pill counts it); the head's
 *   44px targets end where the pills start; the View menu opens over the line and takes the taps there.
 * App (CDP touch 390×844, scale 3, let in as the Mac's owner). Finger-sized targets, nothing past the drawer's edge.
 *
 * T248_SHOTS=<dir> + T248_LABEL save captures — the first ones before any new selector, so the old code gives its «before».
 */

const LABEL = process.env.T248_LABEL ?? 'run'
const OWNER = 'owner-t248@example.com'
const PORT = 47938
const CHIEF = 't248-chief-0000-4000-8000-000000000001'
const LEAD = 't248-lead0-0000-4000-8000-000000000002'
const WORKER = 't248-work0-0000-4000-8000-000000000003'
const BETA = 't248-beta0-0000-4000-8000-000000000004'
const LOOSE = 't248-loose-0000-4000-8000-000000000005'
const LOOSE2 = 't248-loos2-0000-4000-8000-000000000006'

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

async function shot(page: Page, name: string): Promise<void> {
    const dir = process.env.T248_SHOTS
    if (!dir) return
    fs.mkdirSync(dir, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(dir, `${name}-${LABEL}.png`) })
}

async function openPhone(app: ElectronApplication, url: string, partition: string): Promise<{ phone: Page; cdp: CDPSession }> {
    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow, session }, o) => {
        const jar = session.fromPartition(o.partition)
        jar.webRequest.onBeforeSendHeaders((details, callback) => {
            callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } })
        })
        const win = new BrowserWindow({ width: 390, height: 844, useContentSize: true, show: false, webPreferences: { partition: o.partition, backgroundThrottling: false } })
        void win.loadURL(o.url)
    }, { url, partition, owner: OWNER })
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

/** A finger can press it: at least 44 high (and wide), and the press lands on it, not on something drawn over it. */
async function fingerSized(page: Page, selector: string): Promise<void> {
    const target = page.locator(selector).first()
    const box = (await target.boundingBox())!
    expect(box.height, `${selector} height`).toBeGreaterThanOrEqual(44)
    expect(box.width, `${selector} width`).toBeGreaterThanOrEqual(44)
    expect(await target.evaluate((el) => {
        const r = el.getBoundingClientRect()
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
        return hit === el || el.contains(hit)
    }), `${selector} is what a press there hits`).toBe(true)
}

test('T248 phone list: View ▾ menu, fold every folder at once, kept over a reload, nothing past the edge', async () => {
    test.setTimeout(240_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t248-'))
    tempDirs.push(home)
    const dir = path.join(home, 'ws')
    fs.mkdirSync(dir, { recursive: true })
    const statusFile = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    result = await launchAppWithWorkspaces(
        [{ id: 'ws-1', name: 'lab238', path: dir, sessions: [
            { id: CHIEF, name: 'T248 chief', sessionFolderId: 'sf-a' },
            { id: LEAD, name: 'T248 lead', sessionFolderId: 'sf-a' },
            { id: WORKER, name: 'T248 worker', sessionFolderId: 'sf-a' },
            { id: BETA, name: 'T248 beta', sessionFolderId: 'sf-b' },
            { id: LOOSE, name: 'T248 loose one' },
            { id: LOOSE2, name: 'T248 loose two' }
        ] }],
        {
            settings: { phone: { enabled: true, port: PORT }, showHomeWorkspace: false },
            config: {
                sessionFolders: [{ id: 'sf-a', name: 'Alpha', isExpanded: true, createdAt: 1 }, { id: 'sf-b', name: 'Beta', isExpanded: true, createdAt: 2 }],
                sessionRelations: [
                    { from: CHIEF, to: LEAD, kind: 'opened', at: 1 },
                    { from: LEAD, to: WORKER, kind: 'opened', at: 2 }
                ]
            },
            env: { CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile, CLIMANAGER_HOME: path.join(home, 'climanager') }
        }
    )
    const { app, page } = result
    await resizeMainWindow(app, 1280, 800)
    const state = await page.evaluate(() => window.api.getPhoneState())
    expect(state.running).toBe(true)
    const { phone, cdp } = await openPhone(app, `http://127.0.0.1:${state.port}/`, 't248')
    const rows = () => phone.locator('[data-testid="phone-session-row"]')
    await expect(rows()).toHaveCount(6, { timeout: 15_000 })
    await shot(phone, 'head-390')

    // ── View ▾ (one chip, no List · Tree buttons) ──
    const chip = phone.getByTestId('phone-list-view')
    await expect(chip).toHaveAttribute('data-view', 'list')
    await expect(chip).toHaveText(/List/)
    await expect(phone.getByTestId('phone-list-layout')).toHaveCount(0)
    await fingerSized(phone, '[data-testid="phone-list-view"]')
    await tap(cdp, phone, '[data-testid="phone-list-view"]')
    const menu = phone.getByTestId('phone-list-view-menu')
    await expect(menu).toBeVisible()
    await expect(chip).toHaveAttribute('aria-expanded', 'true')
    const options = menu.locator('[data-view-option]')
    await expect(options).toHaveText([/List/, /Tree/])
    await expect(menu.locator('[data-view-option="list"]')).toHaveAttribute('aria-checked', 'true')
    await expect(menu.locator('[data-view-option="tree"]')).toHaveAttribute('aria-checked', 'false')
    await fingerSized(phone, '[data-view-option="tree"]')
    const menuBox = (await menu.boundingBox())!
    const width = await phone.evaluate(() => window.innerWidth)
    expect(menuBox.x, 'menu inside the screen').toBeGreaterThanOrEqual(0)
    expect(menuBox.x + menuBox.width, 'menu inside the screen').toBeLessThanOrEqual(width)
    await shot(phone, 'menu-open-390')
    // r2: the status line sits right under the head; the menu opens over it — a press where a pill is under the menu
    // lands on the menu, not the pill (the pills are drawn after the head)
    const summary = phone.getByTestId('phone-status-summary')
    await expect(summary).toBeVisible()
    const overLine = await phone.evaluate(() => {
        const menuEl = document.querySelector('[data-testid="phone-list-view-menu"]')!
        const m = menuEl.getBoundingClientRect()
        const covered = Array.from(document.querySelectorAll<HTMLElement>('[data-status-pill]')).filter((pill) => {
            const r = pill.getBoundingClientRect()
            return r.left + r.width / 2 > m.left && r.left + r.width / 2 < m.right && r.top + r.height / 2 > m.top && r.top + r.height / 2 < m.bottom
        })
        return {
            covered: covered.length,
            onMenu: covered.every((pill) => {
                const r = pill.getBoundingClientRect()
                return menuEl.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
            })
        }
    })
    expect(overLine.covered, 'the menu opens over the status line').toBeGreaterThan(0)
    expect(overLine.onMenu, 'presses there land on the menu').toBe(true)
    // a tap outside closes it and opens nothing
    await tap(cdp, phone, '.phone-list-title')
    await expect(menu).toHaveCount(0)
    await expect(phone.getByTestId('phone-session-title')).toHaveCount(0)
    // a tap on the chip again closes it too
    await tap(cdp, phone, '[data-testid="phone-list-view"]')
    await expect(menu).toBeVisible()
    await tap(cdp, phone, '[data-testid="phone-list-view"]')
    await expect(menu).toHaveCount(0)
    // the View menu and a row's ⋯ menu are never open together
    await tap(cdp, phone, '[data-testid="phone-list-view"]')
    await expect(menu).toBeVisible()
    await tap(cdp, phone, `[data-testid="phone-row-more"][data-session-id="${LOOSE}"]`)
    await expect(menu).toHaveCount(0)
    await expect(phone.locator(`[data-testid="phone-row-menu"][data-session-id="${LOOSE}"]`)).toBeVisible()
    await tap(cdp, phone, '[data-testid="phone-list-view"]')
    await expect(phone.locator('[data-testid="phone-row-menu"]')).toHaveCount(0)
    await expect(menu).toBeVisible()

    // Tree: the forest, the chip names it, the choice is kept
    await tap(cdp, phone, '[data-view-option="tree"]')
    await expect(menu).toHaveCount(0)
    await expect(chip).toHaveAttribute('data-view', 'tree')
    await expect(phone.locator(`[data-testid="phone-session-row"][data-session-id="${WORKER}"]`).locator('xpath=..')).toHaveAttribute('data-tree-depth', '2')
    expect(await phone.evaluate(() => localStorage.getItem('phone-session-layout'))).toBe('tree')
    // no folder headings in Tree: no fold-all button either
    await expect(phone.getByTestId('phone-list-collapse-all')).toHaveCount(0)
    await phone.reload()
    await expect(chip).toHaveAttribute('data-view', 'tree', { timeout: 15_000 })
    await tap(cdp, phone, '[data-testid="phone-list-view"]')
    await expect(menu.locator('[data-view-option="tree"]')).toHaveAttribute('aria-checked', 'true')
    await tap(cdp, phone, '[data-view-option="list"]')
    await expect(chip).toHaveAttribute('data-view', 'list')
    expect(await phone.evaluate(() => localStorage.getItem('phone-session-layout'))).toBe('list')

    // ── fold every folder at once ──
    const all = phone.getByTestId('phone-list-collapse-all')
    const heading = (id: string) => phone.locator(`[data-testid="phone-list-folder"][data-folder-id="${id}"]`)
    await expect(all).toHaveAttribute('data-state', 'expanded')
    await expect(all).toHaveAttribute('aria-label', 'Collapse all folders')
    await fingerSized(phone, '[data-testid="phone-list-collapse-all"]')
    // one folded by hand: some are still open, so the button still folds
    await tap(cdp, phone, '[data-testid="phone-list-folder"][data-folder-id="sf-b"]')
    await expect(heading('sf-b')).toHaveAttribute('data-state', 'collapsed')
    await expect(all).toHaveAttribute('data-state', 'expanded')
    await tap(cdp, phone, '[data-testid="phone-list-collapse-all"]')
    for (const id of ['sf-a', 'sf-b', '']) await expect(heading(id)).toHaveAttribute('data-state', 'collapsed')
    await expect(rows()).toHaveCount(0)
    await expect(heading('sf-a')).toHaveAttribute('data-count', '3')
    await expect(all).toHaveAttribute('data-state', 'collapsed')
    await expect(all).toHaveAttribute('aria-label', 'Expand all folders')
    expect(await phone.evaluate(() => JSON.parse(localStorage.getItem('phone-session-folders-collapsed') ?? '[]').sort())).toEqual(['none', 'sf-a', 'sf-b'])
    await shot(phone, 'all-folded-390')
    // kept over a reload
    await phone.reload()
    await expect(heading('sf-a')).toHaveAttribute('data-state', 'collapsed', { timeout: 15_000 })
    await expect(rows()).toHaveCount(0)
    await expect(all).toHaveAttribute('data-state', 'collapsed')
    // a folder id saved earlier and since deleted does not count as «open»: one tap unfolds what is shown
    await phone.evaluate(() => localStorage.setItem('phone-session-folders-collapsed', JSON.stringify(['gone', 'sf-a', 'sf-b', 'none'])))
    await phone.reload()
    await expect(all).toHaveAttribute('data-state', 'collapsed', { timeout: 15_000 })
    await tap(cdp, phone, '[data-testid="phone-list-collapse-all"]')
    await expect(rows()).toHaveCount(6)
    for (const id of ['sf-a', 'sf-b', '']) await expect(heading(id)).toHaveAttribute('data-state', 'expanded')
    await expect(all).toHaveAttribute('data-state', 'expanded')
    expect(await phone.evaluate(() => JSON.parse(localStorage.getItem('phone-session-folders-collapsed') ?? '[]'))).not.toContain('sf-a')

    // searching: no fold-all (the result has no headings), back after
    await tap(cdp, phone, '[data-testid="phone-list-search-toggle"]')
    await expect(phone.getByTestId('phone-list-search')).toBeVisible()
    await expect(all).toHaveCount(0)
    await tap(cdp, phone, '[data-testid="phone-list-search-toggle"]')
    await expect(all).toBeVisible()

    // r2: the head and the status line, one after the other — no «N waiting» in the head, the line right under it,
    // the head's 44px targets (View ▾, fold-all, search) ending where the pills' begin, left edges together
    await expect(phone.getByTestId('phone-waiting-count')).toHaveCount(0)
    const stack = () => phone.evaluate(() => {
        const head = document.querySelector<HTMLElement>('.phone-list-head')!
        const line = document.querySelector<HTMLElement>('[data-testid="phone-status-summary"]')!
        const targets = Array.from(head.querySelectorAll<HTMLElement>('button')).map((b) => b.getBoundingClientRect())
        const pills = Array.from(line.querySelectorAll<HTMLElement>('[data-status-pill]')).map((p) => p.getBoundingClientRect())
        const overlap = targets.some((t) => pills.some((p) => t.left < p.right && p.left < t.right && t.top < p.bottom - 0.5 && p.top < t.bottom - 0.5))
        const h = head.getBoundingClientRect()
        const l = line.getBoundingClientRect()
        return { lineBelowHead: l.top >= h.bottom - 0.5, overlap, leftEdge: Math.round(l.left - h.left), lineInside: l.right <= window.innerWidth }
    })
    expect(await stack()).toEqual({ lineBelowHead: true, overlap: false, leftEdge: 12, lineInside: true })
    await shot(phone, 'head-and-line-390')
    // the head fits the drawer, even with a three-digit session count beside the chip and both buttons
    const fits = () => phone.evaluate(() => {
        const head = document.querySelector<HTMLElement>('.phone-list-head')!
        // the icon buttons' 44px reach into the head's padding (negative margins) — but not past its edge
        const box = head.getBoundingClientRect()
        const children = Array.from(head.children) as HTMLElement[]
        return {
            scroll: head.scrollWidth <= head.clientWidth,
            inside: children.every((child) => child.getBoundingClientRect().right <= box.right + 0.5 && child.getBoundingClientRect().left >= box.left - 0.5),
            page: document.documentElement.scrollWidth <= window.innerWidth
        }
    })
    expect(await fits()).toEqual({ scroll: true, inside: true, page: true })
    await phone.evaluate(() => {
        document.querySelector<HTMLElement>('.phone-list-head .phone-group-count')!.textContent = '120'
    })
    expect(await fits()).toEqual({ scroll: true, inside: true, page: true })
    await expect(phone.getByTestId('phone-list-view')).toBeVisible()

    // the Mac's «Show Session Tree» off: the chip stays, its menu has List only; the saved Tree stays for later
    await tap(cdp, phone, '[data-testid="phone-list-view"]')
    await tap(cdp, phone, '[data-view-option="tree"]')
    await expect(chip).toHaveAttribute('data-view', 'tree')
    await page.locator('button[title^="Settings"]').first().click()
    await page.getByTestId('settings-category-sidebar').click()
    await page.getByTestId('settings-show-session-tree').click()
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(chip).toHaveAttribute('data-view', 'list', { timeout: 15_000 })
    await tap(cdp, phone, '[data-testid="phone-list-view"]')
    await expect(menu.locator('[data-view-option]')).toHaveText([/List/])
    await expect(menu.locator('[data-view-option="list"]')).toHaveAttribute('aria-checked', 'true')
    expect(await phone.evaluate(() => localStorage.getItem('phone-session-layout'))).toBe('tree')
    await shot(phone, 'menu-no-tree-390')
    // tapping the List shown there is no switch: the saved Tree stays for when the Mac turns it back on
    await tap(cdp, phone, '[data-view-option="list"]')
    await expect(menu).toHaveCount(0)
    expect(await phone.evaluate(() => localStorage.getItem('phone-session-layout'))).toBe('tree')
    await tap(cdp, phone, '[data-testid="phone-list-view"]')
    await tap(cdp, phone, '.phone-list-title')

    // with a session open the list is the drawer (86vw): the head still fits, a three-digit count and all; the line too
    await tap(cdp, phone, `[data-testid="phone-session-row"][data-session-id="${LOOSE}"]`)
    await expect(phone.getByTestId('phone-session-title')).toHaveText('T248 loose one')
    await tap(cdp, phone, '[data-testid="phone-menu-button"]')
    await expect(phone.getByTestId('phone-list-collapse-all')).toBeVisible()
    await phone.evaluate(() => {
        document.querySelector<HTMLElement>('.phone-list-head .phone-group-count')!.textContent = '120'
    })
    expect(await fits()).toEqual({ scroll: true, inside: true, page: true })
    expect(await stack()).toEqual({ lineBelowHead: true, overlap: false, leftEdge: 12, lineInside: true })
    await fingerSized(phone, '[data-testid="phone-list-view"]')
    await fingerSized(phone, '[data-testid="phone-list-collapse-all"]')
    await shot(phone, 'drawer-390')
})
