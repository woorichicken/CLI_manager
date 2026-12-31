import { test, expect, type CDPSession, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { rowsStandStill } from './fixtures/phone-rows'
import { chooseSidebarView, closeApp, launchAppWithWorkspaces, type LaunchResult, resizeMainWindow } from './helpers'

/**
 * T265 — phone gap (decision 0009 amendment 2026-12-03): the row ⋯ has Pin to Top / Unpin and Move to Folder ▸.
 *
 * App + a touch phone (CDP 390×844, scale 3, let in as the Mac's owner). Two session folders, both empty at first —
 * so the list draws no folder heading, and Move still offers both (`allSessionFolders`).
 *  ⋯ → Pin to Top → config.json `isPinned`, the Mac sidebar's List puts it first with the pinned line under it (no
 *  click on the Mac), the phone's row goes first with its divider under it → Unpin undoes all three.
 *  ⋯ → Move to Folder ▸ Alpha → config.json `sessionFolderId`, the Mac's All sessions folder row counts it, the
 *  phone draws Alpha's heading with the row under it → ⋯ → Move to Folder shows Alpha ticked and «No folder» → No folder
 *  takes it out. A row low on the screen: its folders stay inside 390×844 and are what a finger lands on.
 *  A view-only device: no ⋯ at all, and the routes refuse it.
 *
 * T265_SHOTS=<dir> + T265_LABEL save captures before the checks; T265_BEFORE=1 only captures the menu and a low
 * row's menu, for the old build's «before».
 */

const LABEL = process.env.T265_LABEL ?? 'run'
const OWNER = 'owner-t265@example.com'
const PIN = 't265-pin-00-4000-8000-000000000001'
const MOVE = 't265-move-0-4000-8000-000000000002'
const KEPT = 't265-kept-0-4000-8000-000000000003'
const LOW = Array.from({ length: 12 }, (_, i) => `t265-low-${String(i).padStart(2, '0')}-4000-8000-0000000000${String(10 + i)}`)
const ALPHA = 'sf-t265-alpha'
const BETA = 'sf-t265-beta'

let result: LaunchResult | null = null
const tempDirs: string[] = []
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

async function shot(page: Page, name: string): Promise<void> {
    const dir = process.env.T265_SHOTS
    if (!dir) return
    fs.mkdirSync(dir, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(dir, `${LABEL}-${name}.png`) })
}

/** a 390×844 touch phone; `owner` lets it in as `tailscale serve` lets the Mac's owner in, else it pairs */
async function openPhone(app: ElectronApplication, url: string, partition: string, owner = true): Promise<{ phone: Page; cdp: CDPSession }> {
    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow, session }, o) => {
        const jar = session.fromPartition(o.partition)
        if (o.owner) {
            jar.webRequest.onBeforeSendHeaders((details, callback) => {
                callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } })
            })
        }
        const win = new BrowserWindow({ width: 390, height: 844, useContentSize: true, show: false, webPreferences: { partition: o.partition, backgroundThrottling: false } })
        void win.loadURL(o.url)
    }, { url, partition, owner: owner ? OWNER : '' })
    const phone = await opened
    await phone.waitForLoadState('domcontentloaded')
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await phone.reload()
    await phone.waitForLoadState('domcontentloaded')
    return { phone, cdp }
}

/** a short CDP touch on the middle of the element — a finger, not a mouse */
async function tap(cdp: CDPSession, page: Page, selector: string): Promise<void> {
    const box = await page.locator(selector).first().boundingBox()
    expect(box, selector).not.toBeNull()
    const at = { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
    await page.waitForTimeout(60)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

interface StoredSession {
    id: string
    isPinned?: boolean
    sessionFolderId?: string
}
const stored = (userDataDir: string, id: string): StoredSession | undefined =>
    (JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8')).workspaces as Array<{ sessions: StoredSession[] }>)
        .flatMap((w) => w.sessions)
        .find((s) => s.id === id)

/** the phone list's children in order: a row's session id, `|` for the pinned divider, `#<id>` for a folder heading */
// checked within 1.5 s: the list polls every 3 s, so a row there that soon came from the read after the 200
const phoneOrder = (phone: Page): Promise<string[]> =>
    phone.evaluate(() =>
        Array.from(document.querySelectorAll('[data-testid="phone-session-list"] [data-testid="phone-session-row"], [data-testid="phone-session-list"] [data-testid="phone-pinned-divider"], [data-testid="phone-session-list"] [data-testid="phone-list-folder"]')).map((el) => {
            const testId = el.getAttribute('data-testid')
            if (testId === 'phone-pinned-divider') return '|'
            if (testId === 'phone-list-folder') return `#${el.getAttribute('data-folder-id') ?? ''}`
            return el.getAttribute('data-session-id') ?? ''
        })
    )

/** the Mac sidebar's All sessions List, top to bottom: session ids, `|` for the pinned divider */
const macOrder = (page: Page): Promise<string[]> =>
    page.evaluate(() =>
        Array.from(document.querySelectorAll('[data-session-item], [data-testid="session-list-pinned-divider"]'))
            .filter((el) => (el as HTMLElement).offsetParent !== null)
            .map((el) => (el.getAttribute('data-testid') === 'session-list-pinned-divider' ? '|' : el.getAttribute('data-session-item') ?? ''))
    )

async function launch(): Promise<{ app: ElectronApplication; page: Page; userDataDir: string; base: string }> {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t265-'))
    tempDirs.push(home)
    const project = path.join(home, 'project')
    fs.mkdirSync(project, { recursive: true })
    const statusFile = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    result = await launchAppWithWorkspaces(
        [
            {
                id: 'ws-t265',
                name: 'T265 project',
                path: project,
                sessions: [
                    { id: KEPT, name: 'T265 kept' },
                    { id: MOVE, name: 'T265 move me' },
                    { id: PIN, name: 'T265 pin me' },
                    ...LOW.map((id, i) => ({ id, name: `T265 low ${i}` }))
                ]
            }
        ],
        {
            settings: { phone: { enabled: true, port: 0 }, showHomeWorkspace: false },
            config: { sessionFolders: [{ id: ALPHA, name: 'Alpha', isExpanded: true, createdAt: 1 }, { id: BETA, name: 'Beta', isExpanded: true, createdAt: 2 }] },
            env: { CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile, CLIMANAGER_HOME: path.join(home, 'climanager') }
        }
    )
    const { app, page, userDataDir } = result
    await resizeMainWindow(app, 1280, 800)
    await expect.poll(() => page.evaluate(() => window.api.getPhoneState().then((s) => s.running)), { timeout: 15_000 }).toBe(true)
    const port = (await page.evaluate(() => window.api.getPhoneState())).port
    await expect(page.locator(`[data-session-item="${PIN}"]`).first()).toBeVisible({ timeout: 15_000 })
    return { app, page, userDataDir, base: `http://127.0.0.1:${port}` }
}

const row = (id: string) => `[data-testid="phone-session-row"][data-session-id="${id}"]`
const more = (id: string) => `[data-testid="phone-row-more"][data-session-id="${id}"]`
const folderItem = (id: string) => `[data-testid="phone-row-menu-folder"][data-folder-id="${id}"]`

test('T265 app: ⋯ → Pin to Top / Unpin and Move to Folder follow on the Mac without a click', async () => {
    test.setTimeout(180_000)
    const { app, page, userDataDir, base } = await launch()
    // the Mac's List: where pinned order shows (Folders, the default, keeps the sidebar's own order)
    await chooseSidebarView(page, 'list')
    const { phone, cdp } = await openPhone(app, `${base}/`, 't265-phone')
    await expect(phone.locator(row(PIN))).toBeVisible({ timeout: 15_000 })
    if (process.env.T265_BEFORE === '1') {
        // the old build's «before»: the plain menu, and a low row's menu (it hung past the screen's edge)
        await tap(cdp, phone, more(PIN))
        await shot(phone, 'menu-390')
        await tap(cdp, phone, more(PIN))
        const lowest = LOW[LOW.length - 1]
        await phone.locator(row(lowest)).scrollIntoViewIfNeeded()
        await tap(cdp, phone, more(lowest))
        await shot(phone, 'low-row-390')
        return
    }
    // both folders empty: no heading drawn, nothing pinned
    expect((await phoneOrder(phone)).filter((x) => x.startsWith('#') || x === '|')).toEqual([])

    // —— Pin ——
    await tap(cdp, phone, more(PIN))
    const menu = phone.locator(`[data-testid="phone-row-menu"][data-session-id="${PIN}"]`)
    await expect(menu).toBeVisible()
    await shot(phone, 'menu-390')
    await expect(menu.getByRole('menuitem')).toHaveText(['Rename', 'Pin to Top', 'Move to Folder', 'Copy Session ID', 'Memo', 'End session'])
    await tap(cdp, phone, '[data-testid="phone-row-menu-pin"]')
    await expect(menu).toHaveCount(0)
    await expect.poll(() => stored(userDataDir, PIN)?.isPinned, { timeout: 10_000 }).toBe(true)
    // the Mac's sidebar moved it with no click there: first, the pinned line under it
    await expect.poll(async () => (await macOrder(page)).slice(0, 2), { timeout: 10_000 }).toEqual([PIN, '|'])
    // the phone's row went first at once (read again after the 200, not at the next poll)
    await expect.poll(async () => (await phoneOrder(phone)).slice(0, 2), { timeout: 1_500 }).toEqual([PIN, '|'])
    await shot(phone, 'pinned-390')
    await shot(page, 'mac-pinned-1280')

    // —— Unpin ——
    await rowsStandStill(phone)
    await tap(cdp, phone, more(PIN))
    await expect(phone.getByTestId('phone-row-menu-pin')).toHaveText('Unpin')
    await tap(cdp, phone, '[data-testid="phone-row-menu-pin"]')
    await expect.poll(() => stored(userDataDir, PIN)?.isPinned, { timeout: 10_000 }).toBeUndefined()
    await expect.poll(async () => (await macOrder(page)).includes('|'), { timeout: 10_000 }).toBe(false)
    await expect.poll(async () => (await phoneOrder(phone)).includes('|'), { timeout: 1_500 }).toBe(false)
    // back among the others in the Mac's order, not first any more
    expect((await phoneOrder(phone))[0]).not.toBe(PIN)

    // —— Move to Folder ▸ Alpha (empty until now) ——
    await rowsStandStill(phone)
    await tap(cdp, phone, more(MOVE))
    await tap(cdp, phone, '[data-testid="phone-row-menu-move"]')
    const folders = phone.getByTestId('phone-row-menu-folders')
    await expect(folders).toBeVisible()
    // not in a folder: nothing to take it out of; every Mac folder, empty ones too
    await expect(folders.getByRole('menuitemradio')).toHaveText(['Alpha', 'Beta'])
    await shot(phone, 'move-390')
    await tap(cdp, phone, folderItem(ALPHA))
    await expect.poll(() => stored(userDataDir, MOVE)?.sessionFolderId, { timeout: 10_000 }).toBe(ALPHA)
    // the Mac's All sessions draws it under Alpha's row, with no click there
    await expect(page.locator(`[data-session-folder="${ALPHA}"] [data-session-item="${MOVE}"]`)).toBeVisible({ timeout: 10_000 })
    // the phone draws Alpha's heading and the row under it
    await expect.poll(async () => (await phoneOrder(phone)).slice(0, 2), { timeout: 1_500 }).toEqual([`#${ALPHA}`, MOVE])
    await shot(phone, 'moved-390')
    await shot(page, 'mac-moved-1280')

    // —— and out again: ⋯ shows where it is, and No folder ——
    await rowsStandStill(phone)
    await tap(cdp, phone, more(MOVE))
    await tap(cdp, phone, '[data-testid="phone-row-menu-move"]')
    await expect(folders.getByRole('menuitemradio')).toHaveText(['No folder', 'Alpha', 'Beta'])
    await expect(phone.locator(folderItem(ALPHA))).toHaveAttribute('aria-checked', 'true')
    await expect(phone.locator(folderItem(ALPHA))).toBeDisabled()
    await tap(cdp, phone, folderItem(''))
    await expect.poll(() => stored(userDataDir, MOVE)?.sessionFolderId, { timeout: 10_000 }).toBeUndefined()
    await expect(page.locator(`[data-session-folder="${ALPHA}"] [data-session-item="${MOVE}"]`)).toHaveCount(0, { timeout: 10_000 })
    await expect(page.locator(`[data-session-item="${MOVE}"]`).first()).toBeVisible()
    await expect.poll(async () => (await phoneOrder(phone)).some((x) => x.startsWith('#')), { timeout: 1_500 }).toBe(false)

    // —— main checks the folder by id: a folder's name, or a session the Mac has not, moves nothing ——
    const refused = await phone.evaluate(
        async ({ move }) => {
            const post = async (id: string, folderId: string) => {
                const res = await fetch(`/api/phone/folder/${id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ folderId }) })
                return [res.status, ((await res.json()) as { error?: string }).error]
            }
            return [await post(move, 'Alpha'), await post('t265-no-such-session', 'sf-t265-alpha')]
        },
        { move: MOVE }
    )
    expect(refused).toEqual([[404, 'unknown_folder'], [404, 'unknown_session']])
    expect(stored(userDataDir, MOVE)?.sessionFolderId).toBeUndefined()

    // —— a row low on the screen: its folders stay on the screen, under a finger ——
    const last = LOW[LOW.length - 1]
    await phone.locator(row(last)).scrollIntoViewIfNeeded()
    await rowsStandStill(phone)
    await tap(cdp, phone, more(last))
    await tap(cdp, phone, '[data-testid="phone-row-menu-move"]')
    await expect(phone.locator(folderItem(BETA))).toBeVisible()
    await phone.waitForTimeout(300)
    const beta = (await phone.locator(folderItem(BETA)).boundingBox())!
    expect(beta.y).toBeGreaterThanOrEqual(0)
    expect(beta.y + beta.height).toBeLessThanOrEqual(844)
    expect(beta.x + beta.width).toBeLessThanOrEqual(390)
    const onTop = await phone.evaluate((sel) => {
        const r = document.querySelector(sel)!.getBoundingClientRect()
        return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest(sel) !== null
    }, folderItem(BETA))
    expect(onTop, 'the folder item is what a finger lands on').toBe(true)
    await shot(phone, 'low-row-390')
    await tap(cdp, phone, folderItem(BETA))
    await expect.poll(() => stored(userDataDir, last)?.sessionFolderId, { timeout: 10_000 }).toBe(BETA)
})

test('T265 a view-only device: no ⋯, and the routes refuse it', async () => {
    test.setTimeout(150_000)
    const { app, page, userDataDir, base } = await launch()
    await page.locator('[title^="Settings"]').first().click()
    await page.getByTestId('settings-category-phone').click()
    await page.getByTestId('phone-pair-watch').click()
    const watchCode = (await page.getByTestId('phone-pair-code-mac').textContent())!.replace(/\D/g, '')
    const { phone } = await openPhone(app, `${base}/`, 't265-watch', false)
    await phone.getByTestId('phone-pair-code').fill(watchCode)
    await phone.getByTestId('phone-pair-submit').click()
    expect(await phone.evaluate(async () => (await (await fetch('/api/phone/me')).json()).role)).toBe('watch')
    await phone.goto(`${base}/`)
    await expect(phone.locator(row(PIN))).toBeVisible({ timeout: 15_000 })
    await expect(phone.locator('[data-testid="phone-row-more"]')).toHaveCount(0)
    const statuses = await phone.evaluate(
        async ({ pin, alpha }) => {
            const post = (route: string, body: unknown) => fetch(`/api/phone/${route}/${pin}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.status)
            return [await post('pin', { pinned: true }), await post('folder', { folderId: alpha })]
        },
        { pin: PIN, alpha: ALPHA }
    )
    expect(statuses).toEqual([403, 403])
    expect(stored(userDataDir, PIN)?.isPinned).toBeUndefined()
    expect(stored(userDataDir, PIN)?.sessionFolderId).toBeUndefined()
})
