import { test, expect, type CDPSession, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult, resizeMainWindow } from './helpers'

/**
 * T256 — the phone writes the memo (decision 0009 amendment 2026-12-02), in the app: a 390×844 touch phone
 * (CDP, scale 3) let in as the Mac's owner, and the Mac's own memo pad open beside it.
 *
 *  - typed on the phone → «Saved» → the Mac's open pad shows it without a click, and config.json holds it;
 *    also when the Mac's window copy was older than its pad (the pad saves without telling App)
 *  - the Mac typed meanwhile → the phone's save is refused: «Changed on the Mac» · Load Mac's / Keep mine
 *  - a session without a memo still has 📝 on a drive device, and ⋯ → Memo; the first memo is written there
 *  - a page hiding a secret is read-only; another page saved → the secret in config.json is untouched
 *  - the head names the session; with the keyboard up (416 high) the pad and its buttons stay on screen
 *  - a view-only device reads only, and gets no 📝 where there is no memo
 *  - r2: the open pad follows the Mac — typed on the Mac, the phone shows it without reopening; reads stop once
 *    the pad closes; the Mac's pad mid-typing saves over the phone's write → «The Mac saved over your last
 *    change» band, Keep mine puts it back
 *  - a memo of 25,000 Korean letters (75 KB) is saved
 *
 * T256_SHOTS=<dir> + T256_LABEL save captures; T256_BEFORE=1 only takes the «before» captures (the old build).
 */

const BEFORE = process.env.T256_BEFORE === '1'
const LABEL = process.env.T256_LABEL ?? 'run'
const OWNER = 'owner-t256@example.com'
const PORT = 47937
const WS = 'w-t256'
const NOTES = 't256-notes-4000-8000-000000000001'
const EMPTY = 't256-empty-4000-8000-000000000002'
const KEYPAGE = 't256-secret-4000-8000-000000000003'
const BARE = 't256-bare-00-4000-8000-000000000004'
// built at run time: the secret scan reads test files too
const KEY = ['sk', 'ant', 'api03', 'T256memoKEYabcdefghijklmnopqrstuvwxyz0123456789'].join('-')
const SECRET_LINE = `ANTHROPIC_API_KEY=${KEY}`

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
    const dir = process.env.T256_SHOTS
    if (!dir) return
    fs.mkdirSync(dir, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(dir, `${name}-${LABEL}.png`) })
}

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
    await metrics(cdp, 844)
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await phone.reload()
    await phone.waitForLoadState('domcontentloaded')
    return { phone, cdp }
}

const metrics = (cdp: CDPSession, height: number) =>
    cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height, deviceScaleFactor: 3, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } })

async function tap(cdp: CDPSession, page: Page, selector: string): Promise<void> {
    const box = await page.locator(selector).first().boundingBox()
    expect(box, selector).not.toBeNull()
    const at = { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
    await page.waitForTimeout(60)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

async function launch(): Promise<{ app: ElectronApplication; page: Page; base: string; userDataDir: string }> {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t256-'))
    tempDirs.push(home)
    const project = path.join(home, 'project')
    fs.mkdirSync(project, { recursive: true })
    const statusFile = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    result = await launchAppWithWorkspaces(
        [{
            id: WS,
            name: 'T256 project',
            path: project,
            sessions: [
                { id: NOTES, name: 'T256 메모 세션', memo: 'Plan for today\nhttps://example.com/docs/guide' },
                { id: EMPTY, name: 'T256 empty' },
                { id: KEYPAGE, name: 'T256 secret', memo: 'Page one notes', memoPages: [`Keys\n${SECRET_LINE}`] },
                { id: BARE, name: 'T256 bare' }
            ]
        }],
        {
            settings: { phone: { enabled: true, port: PORT }, showHomeWorkspace: false },
            env: { CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile, CLIMANAGER_HOME: path.join(home, 'climanager') }
        }
    )
    const { app, page, userDataDir } = result
    await resizeMainWindow(app, 1280, 800)
    const state = await page.evaluate(() => window.api.getPhoneState())
    expect(state.running).toBe(true)
    return { app, page, base: `http://127.0.0.1:${state.port}`, userDataDir }
}

/** a session's pages as config.json holds them */
function storedPages(userDataDir: string, id: string): string[] {
    const config = JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8')) as { workspaces: Array<{ sessions: Array<{ id: string; memo?: string; memoPages?: string[] }> }> }
    const session = config.workspaces.flatMap((w) => w.sessions).find((s) => s.id === id)
    return [session?.memo ?? '', ...(session?.memoPages ?? [])]
}

/** the Mac's memo pad of the session on screen, opened */
async function openMacPad(page: Page, id: string) {
    await page.locator(`[data-session-item="${id}"]`).first().click()
    const toggle = page.locator(`[data-session-memo-toggle="${id}"]`)
    await expect(toggle).toBeVisible({ timeout: 10_000 })
    await toggle.click()
    const pad = page.locator('textarea[placeholder="Quick notes..."]')
    await expect(pad).toBeVisible()
    return pad
}

/** typed on the Mac's open pad, at the end of its text: saved over IPC (500ms), which App does not hear */
async function macType(page: Page, text: string): Promise<void> {
    const pad = page.locator('textarea[placeholder="Quick notes..."]')
    if (!(await pad.isVisible())) await page.locator('[data-testid="session-memo-read"]').click()
    await expect(pad).toBeVisible()
    await pad.focus()
    await pad.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(el.value.length, el.value.length))
    await page.keyboard.type(text)
}

/** typed on the phone: the textarea's value set as a keyboard would (input events) */
async function phoneType(phone: Page, text: string): Promise<void> {
    const input = phone.getByTestId('phone-memo-input')
    await expect(input).toBeVisible()
    // tapping the page puts the caret at the end on the next tick; filling before it lands, the caret move
    // falls between fill's select-all and its insert and the text is appended (seen once in five runs)
    await phone.evaluate(() => new Promise((resolve) => setTimeout(resolve, 30)))
    await input.fill(text)
}

test('T256 phone memo: written on the phone, the Mac follows; a Mac edit meanwhile asks first', async () => {
    test.setTimeout(180_000)
    const { app, page, base, userDataDir } = await launch()
    const macPad = await openMacPad(page, NOTES)
    await expect(macPad).toHaveValue('Plan for today\nhttps://example.com/docs/guide')
    // the Mac's pad blurred so it shows the reading view, as a person leaves it
    await page.locator(`[data-session-item="${NOTES}"]`).first().click()

    const { phone, cdp } = await openPhone(app, `${base}/?session=${NOTES}`, 't256-drive')
    await expect(phone.getByTestId('phone-session-more')).toBeVisible({ timeout: 15_000 })
    await tap(cdp, phone, '[data-testid="phone-session-more"]')
    await tap(cdp, phone, '[data-testid="phone-memo-button"]')
    const panel = phone.getByTestId('phone-memo-panel')
    await expect(panel).toBeVisible()
    await expect(phone.getByTestId('phone-memo-text')).toContainText('Plan for today')
    await shot(phone, 'A-memo-open-390')
    if (BEFORE) return

    // the head names the session
    await expect(phone.getByTestId('phone-memo-session')).toContainText('T256 메모 세션')
    // a link is short in the reading view, as before
    await expect(phone.getByTestId('phone-memo-link')).toHaveAttribute('href', 'https://example.com/docs/guide')
    // every control is a finger's size
    for (const id of ['phone-memo-close', 'phone-memo-new-page']) {
        const box = (await phone.getByTestId(id).boundingBox())!
        expect(box.width, id).toBeGreaterThanOrEqual(44)
        expect(box.height, id).toBeGreaterThanOrEqual(44)
    }

    // tap the page → it types; typing pauses → Saved
    await tap(cdp, phone, '[data-testid="phone-memo-text"]')
    await expect(phone.getByTestId('phone-memo-input')).toBeVisible()
    await phoneType(phone, 'Plan for today\nwritten on the phone')
    await expect(phone.getByTestId('phone-memo-status')).toHaveText('Saved', { timeout: 10_000 })
    await shot(phone, 'B-memo-saved-390')
    expect(storedPages(userDataDir, NOTES)).toEqual(['Plan for today\nwritten on the phone'])
    // the Mac's open pad follows without a click
    await expect(page.locator('[data-testid="session-memo-read"]')).toHaveText('Plan for today\nwritten on the phone', { timeout: 10_000 })

    // the keyboard up: Chrome shrinks the page to 416 high — the pad and its buttons stay on screen
    await phone.getByTestId('phone-memo-input').focus()
    await metrics(cdp, 416)
    await expect.poll(() => phone.evaluate(() => window.innerHeight)).toBe(416)
    for (const id of ['phone-memo-input', 'phone-memo-close', 'phone-memo-new-page', 'phone-memo-status']) {
        const box = (await phone.getByTestId(id).boundingBox())!
        expect(box.y + Math.min(box.height, 44), id).toBeLessThanOrEqual(416)
        expect(box.y, id).toBeGreaterThanOrEqual(0)
    }
    await shot(phone, 'C-memo-keyboard-390x416')
    await metrics(cdp, 844)

    // the Mac types in its pad meanwhile (saved over IPC, which the phone does not hear)
    await macType(page, ' — from the Mac')
    await expect.poll(() => storedPages(userDataDir, NOTES)[0]).toBe('Plan for today\nwritten on the phone — from the Mac')

    // the phone's next save is refused: the band, nothing overwritten
    await phoneType(phone, 'Plan for today\nwritten on the phone, twice')
    await expect(phone.getByTestId('phone-memo-conflict')).toBeVisible({ timeout: 10_000 })
    await shot(phone, 'D-memo-conflict-390')
    expect(storedPages(userDataDir, NOTES)).toEqual(['Plan for today\nwritten on the phone — from the Mac'])
    // Load Mac's: the Mac's text on the phone, still nothing written
    await tap(cdp, phone, '[data-testid="phone-memo-load-mac"]')
    await expect(phone.getByTestId('phone-memo-conflict')).toHaveCount(0)
    await expect(phone.getByTestId('phone-memo-text')).toContainText('from the Mac')
    expect(storedPages(userDataDir, NOTES)).toEqual(['Plan for today\nwritten on the phone — from the Mac'])

    // again: the phone types, the Mac writes before the phone's save goes, Keep mine → the phone's text over it,
    // and the Mac follows. (The open pad follows the Mac now, so the phone has to hold unsent text for the band.)
    await page.locator(`[data-session-item="${NOTES}"]`).first().click()
    await tap(cdp, phone, '[data-testid="phone-memo-text"]')
    await phoneType(phone, 'Kept from the phone')
    await page.evaluate(([ws, id]) => window.api.updateSessionMemo(ws, id, 'Plan for today\nwritten on the phone — from the Mac!', []), [WS, NOTES])
    await expect(phone.getByTestId('phone-memo-conflict')).toBeVisible({ timeout: 10_000 })
    await expect(phone.getByTestId('phone-memo-conflict')).toHaveAttribute('data-reason', 'changed')
    await tap(cdp, phone, '[data-testid="phone-memo-keep-mine"]')
    await expect(phone.getByTestId('phone-memo-status')).toHaveText('Saved', { timeout: 10_000 })
    expect(storedPages(userDataDir, NOTES)).toEqual(['Kept from the phone'])
    await expect(page.getByText('Kept from the phone')).toBeVisible({ timeout: 10_000 })

    // the window's copy older than its pad: the Mac types (App does not hear), then the phone writes back
    // exactly what App last heard — the pad still follows, because the event says the memo was written
    await macType(page, ' + Mac')
    await expect.poll(() => storedPages(userDataDir, NOTES)[0]).toBe('Kept from the phone + Mac')
    await page.locator(`[data-session-item="${NOTES}"]`).first().click()
    await tap(cdp, phone, '[data-testid="phone-memo-close"]')
    await tap(cdp, phone, '[data-testid="phone-session-more"]')
    await tap(cdp, phone, '[data-testid="phone-memo-button"]')
    await expect(phone.getByTestId('phone-memo-text')).toContainText('Kept from the phone + Mac')
    await tap(cdp, phone, '[data-testid="phone-memo-text"]')
    await phoneType(phone, 'Kept from the phone')
    await expect(phone.getByTestId('phone-memo-status')).toHaveText('Saved', { timeout: 10_000 })
    expect(storedPages(userDataDir, NOTES)).toEqual(['Kept from the phone'])
    await expect(page.locator('[data-testid="session-memo-read"]')).toHaveText('Kept from the phone', { timeout: 10_000 })

})

test('T256 phone memo: a first memo on an empty session, a secret page read-only, a watcher reads only', async () => {
    test.setTimeout(180_000)
    const { app, page, base, userDataDir } = await launch()
    const { phone, cdp } = await openPhone(app, `${base}/?session=${EMPTY}`, 't256-drive2')
    await expect(phone.getByTestId('phone-session')).toBeVisible({ timeout: 15_000 })
    await shot(phone, 'E-empty-session-390')
    if (BEFORE) {
        // the old build: no 📝 for a session without a memo, and the secret page read-only for everyone
        await phone.goto(`${base}/?session=${KEYPAGE}`)
        await expect(phone.getByTestId('phone-session-more')).toBeVisible({ timeout: 15_000 })
        await tap(cdp, phone, '[data-testid="phone-session-more"]')
        await tap(cdp, phone, '[data-testid="phone-memo-button"]')
        await tap(cdp, phone, '[data-testid="phone-memo-next"]')
        await shot(phone, 'G-secret-page-390')
        return
    }

    // a session without a memo: 📝 is there for a drive device, and the first memo is written in it
    await expect(phone.getByTestId('phone-session-more')).toBeVisible()
    await tap(cdp, phone, '[data-testid="phone-session-more"]')
    await tap(cdp, phone, '[data-testid="phone-memo-button"]')
    await expect(phone.getByTestId('phone-memo-input')).toBeVisible()
    await expect(phone.getByTestId('phone-memo-session')).toContainText('T256 empty')
    await phoneType(phone, 'first memo, from the phone')
    await expect(phone.getByTestId('phone-memo-status')).toHaveText('Saved', { timeout: 10_000 })
    // a new page, typed, then deleted (a page with text asks twice)
    await tap(cdp, phone, '[data-testid="phone-memo-new-page"]')
    await expect(phone.getByTestId('phone-memo-page')).toHaveText('2 / 2')
    await phoneType(phone, 'second page')
    await expect(phone.getByTestId('phone-memo-status')).toHaveText('Saved', { timeout: 10_000 })
    expect(storedPages(userDataDir, EMPTY)).toEqual(['first memo, from the phone', 'second page'])
    await shot(phone, 'F-first-memo-390')
    await tap(cdp, phone, '[data-testid="phone-memo-delete-page"]')
    await expect(phone.getByTestId('phone-memo-delete-page')).toHaveAttribute('data-state', 'confirm')
    expect(storedPages(userDataDir, EMPTY)).toHaveLength(2)
    await tap(cdp, phone, '[data-testid="phone-memo-delete-page"]')
    await expect(phone.getByTestId('phone-memo-page')).toHaveCount(0)
    await expect.poll(() => storedPages(userDataDir, EMPTY)).toEqual(['first memo, from the phone'])
    // typed and closed at once, before the save's pause: the pad closes only once the Mac has the text
    await tap(cdp, phone, '[data-testid="phone-memo-text"]')
    await phoneType(phone, 'first memo, closed at once')
    await tap(cdp, phone, '[data-testid="phone-memo-close"]')
    await expect(phone.getByTestId('phone-memo-panel')).toHaveCount(0, { timeout: 10_000 })
    expect(storedPages(userDataDir, EMPTY)).toEqual(['first memo, closed at once'])

    // the list's ⋯ → Memo, also for a session that has none; over the drawer, named
    await phone.goto(`${base}/`)
    const more = `[data-testid="phone-row-more"][data-session-id="${BARE}"]`
    await expect(phone.locator(more)).toBeVisible({ timeout: 15_000 })
    await tap(cdp, phone, more)
    await tap(cdp, phone, '[data-testid="phone-row-menu-memo"]')
    await expect(phone.getByTestId('phone-memo-session')).toContainText('T256 bare')
    await expect(phone.getByTestId('phone-memo-input')).toBeVisible()
    await shot(phone, 'F2-list-memo-390')
    await tap(cdp, phone, '[data-testid="phone-memo-close"]')
    expect(storedPages(userDataDir, BARE)).toEqual([''])

    // a page hiding a secret: read-only, delete off; another page saved — the secret stays in config.json
    await phone.goto(`${base}/?session=${KEYPAGE}`)
    await expect(phone.getByTestId('phone-session-more')).toBeVisible({ timeout: 15_000 })
    await tap(cdp, phone, '[data-testid="phone-session-more"]')
    await tap(cdp, phone, '[data-testid="phone-memo-button"]')
    await tap(cdp, phone, '[data-testid="phone-memo-next"]')
    await expect(phone.getByTestId('phone-memo-hidden')).toBeVisible()
    await expect(phone.getByTestId('phone-memo-text')).not.toContainText(KEY)
    await expect(phone.getByTestId('phone-memo-delete-page')).toBeDisabled()
    await tap(cdp, phone, '[data-testid="phone-memo-text"]')
    await expect(phone.getByTestId('phone-memo-input')).toHaveCount(0)
    await shot(phone, 'G-secret-page-390')
    await tap(cdp, phone, '[data-testid="phone-memo-prev"]')
    await tap(cdp, phone, '[data-testid="phone-memo-text"]')
    await phoneType(phone, 'Page one notes, edited on the phone')
    await expect(phone.getByTestId('phone-memo-status')).toHaveText('Saved', { timeout: 10_000 })
    expect(storedPages(userDataDir, KEYPAGE)).toEqual(['Page one notes, edited on the phone', `Keys\n${SECRET_LINE}`])

    // a view-only device: reads only; no 📝 where there is no memo
    await page.locator('[title^="Settings"]').first().click()
    await page.getByTestId('settings-category-phone').click()
    await page.getByTestId('phone-pair-watch').click()
    const watchCode = (await page.getByTestId('phone-pair-code-mac').textContent())!.replace(/\D/g, '')
    const watcher = await openPhone(app, `${base}/`, 't256-watch', false)
    await watcher.phone.getByTestId('phone-pair-code').fill(watchCode)
    await watcher.phone.getByTestId('phone-pair-submit').click()
    await expect(watcher.phone.locator('[data-testid="phone-session-row"]').first()).toBeVisible({ timeout: 15_000 })
    await watcher.phone.goto(`${base}/?session=${NOTES}`)
    await expect(watcher.phone.getByTestId('phone-session-more')).toBeVisible({ timeout: 15_000 })
    await tap(watcher.cdp, watcher.phone, '[data-testid="phone-session-more"]')
    await tap(watcher.cdp, watcher.phone, '[data-testid="phone-memo-button"]')
    await expect(watcher.phone.getByTestId('phone-memo-panel')).toHaveAttribute('data-writable', 'false')
    await expect(watcher.phone.getByTestId('phone-memo-new-page')).toHaveCount(0)
    await tap(watcher.cdp, watcher.phone, '[data-testid="phone-memo-text"]')
    await expect(watcher.phone.getByTestId('phone-memo-input')).toHaveCount(0)
    // its write is refused by the Mac too
    const refused = await watcher.phone.evaluate(async (id) => (await fetch(`/api/phone/memo/${id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pages: ['x'], revision: 'r' }) })).status, NOTES)
    expect(refused).toBe(403)
    await watcher.phone.goto(`${base}/?session=${BARE}`)
    await expect(watcher.phone.getByTestId('phone-session')).toBeVisible({ timeout: 15_000 })
    await expect(watcher.phone.getByTestId('phone-memo-button')).toHaveCount(0)
})

test('T256 r2 phone memo: the open pad follows the Mac, stops reading when closed, and a Mac save over the phone\'s brings the band', async () => {
    test.setTimeout(180_000)
    const { app, page, base, userDataDir } = await launch()
    await openMacPad(page, NOTES)
    await page.locator(`[data-session-item="${NOTES}"]`).first().click()

    const { phone, cdp } = await openPhone(app, `${base}/?session=${NOTES}`, 't256-follow')
    // every read of the pad the phone makes
    let reads = 0
    phone.on('request', (request) => {
        if (request.method() === 'GET' && request.url().includes(`/api/phone/memo/${NOTES}`)) reads++
    })
    // the gate the pad reads behind: the test window is hidden, but its page must count as in front
    expect(await phone.evaluate(() => document.visibilityState)).toBe('visible')
    await expect(phone.getByTestId('phone-session-more')).toBeVisible({ timeout: 15_000 })
    await tap(cdp, phone, '[data-testid="phone-session-more"]')
    await tap(cdp, phone, '[data-testid="phone-memo-button"]')
    await expect(phone.getByTestId('phone-memo-text')).toContainText('Plan for today')

    // (a) typed on the Mac, the open phone pad shows it without being reopened
    await macType(page, ' — edited on the Mac')
    await page.locator(`[data-session-item="${NOTES}"]`).first().click()
    await expect.poll(() => storedPages(userDataDir, NOTES)[0]).toBe('Plan for today\nhttps://example.com/docs/guide — edited on the Mac')
    await phone.waitForTimeout(3000)
    await shot(phone, 'M9-mac-edit-open-pad-390')
    await expect(phone.getByTestId('phone-memo-text')).toContainText('edited on the Mac', { timeout: 6000 })
    if (BEFORE) return
    expect(reads, 'the pad reads again while it is open').toBeGreaterThanOrEqual(2)

    // (e) the Mac's pad mid-typing when the phone's write comes: the Mac's own save goes over it a moment later
    await tap(cdp, phone, '[data-testid="phone-memo-text"]')
    await phoneType(phone, 'Plan for today\nfrom the phone, then the Mac typed')
    const macPad = page.locator('textarea[placeholder="Quick notes..."]')
    await page.locator('[data-testid="session-memo-read"]').click()
    await expect(macPad).toBeVisible()
    await macPad.focus()
    await macPad.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(el.value.length, el.value.length))
    const macTyping = page.keyboard.type(' ZZZZZZ', { delay: 120 })
    await phone.waitForTimeout(150)
    await phone.getByTestId('phone-memo-input').evaluate((el: HTMLTextAreaElement) => el.blur())
    await expect(phone.getByTestId('phone-memo-status')).toHaveText('Saved', { timeout: 10_000 })
    await macTyping
    // measured: the Mac's save lands after the phone's and keeps none of it
    await expect.poll(() => storedPages(userDataDir, NOTES)[0], { timeout: 10_000 }).toBe('Plan for today\nhttps://example.com/docs/guide — edited on the Mac ZZZZZZ')
    await page.locator(`[data-session-item="${NOTES}"]`).first().click()
    const band = phone.getByTestId('phone-memo-conflict')
    await expect(band).toBeVisible({ timeout: 10_000 })
    await expect(band).toHaveAttribute('data-reason', 'overwritten')
    await expect(band).toContainText('The Mac saved over your last change.')
    // the phone's text is still on screen, not swapped for the Mac's
    await expect(phone.getByTestId('phone-memo-text')).toContainText('from the phone, then the Mac typed')
    await shot(phone, 'M9-overwritten-band-390')
    // Keep mine while the Mac's pad is mid-typing again: its save goes over it again, and the band says so again
    await page.locator('[data-testid="session-memo-read"]').click()
    await expect(macPad).toBeVisible()
    await macPad.focus()
    await macPad.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(el.value.length, el.value.length))
    const macTypingAgain = page.keyboard.type(' YYYYYY', { delay: 120 })
    await phone.waitForTimeout(150)
    await tap(cdp, phone, '[data-testid="phone-memo-keep-mine"]')
    await macTypingAgain
    await expect.poll(() => storedPages(userDataDir, NOTES)[0], { timeout: 10_000 }).toBe('Plan for today\nhttps://example.com/docs/guide — edited on the Mac ZZZZZZ YYYYYY')
    await page.locator(`[data-session-item="${NOTES}"]`).first().click()
    await expect(band).toBeVisible({ timeout: 10_000 })
    await expect(band).toHaveAttribute('data-reason', 'overwritten')
    // now Keep mine with the Mac left alone: it stays
    await tap(cdp, phone, '[data-testid="phone-memo-keep-mine"]')
    await expect(phone.getByTestId('phone-memo-status')).toHaveText('Saved', { timeout: 10_000 })
    expect(storedPages(userDataDir, NOTES)).toEqual(['Plan for today\nfrom the phone, then the Mac typed'])
    await expect(page.locator('[data-testid="session-memo-read"]')).toHaveText('Plan for today\nfrom the phone, then the Mac typed', { timeout: 10_000 })
    // a read every 2 seconds: what one costs the Mac, end to end from the phone
    const readMs = await phone.evaluate(async (id) => {
        const times: number[] = []
        for (let i = 0; i < 10; i++) {
            const t0 = performance.now()
            await (await fetch(`/api/phone/memo/${id}`)).json()
            times.push(performance.now() - t0)
        }
        return times.sort((a, b) => a - b)[5]
    }, NOTES)
    console.log(`[T256] memo read median ${readMs.toFixed(1)}ms`)

    // (c) closed: no read goes any more (the count rose while it was open)
    await tap(cdp, phone, '[data-testid="phone-memo-close"]')
    await expect(phone.getByTestId('phone-memo-panel')).toHaveCount(0)
    await phone.waitForTimeout(500)
    const closedAt = reads
    await phone.waitForTimeout(5000)
    expect(reads, 'no memo read after the pad closed').toBe(closedAt)
})

test('T256 phone memo: a long Korean memo is saved', async () => {
    test.setTimeout(120_000)
    if (BEFORE) return
    const { app, base, userDataDir } = await launch()
    const { phone, cdp } = await openPhone(app, `${base}/?session=${BARE}`, 't256-long')
    await expect(phone.getByTestId('phone-session-more')).toBeVisible({ timeout: 15_000 })
    await tap(cdp, phone, '[data-testid="phone-session-more"]')
    await tap(cdp, phone, '[data-testid="phone-memo-button"]')
    await expect(phone.getByTestId('phone-memo-input')).toBeVisible({ timeout: 10_000 })
    const long = '가나다라마'.repeat(5_000)
    await phoneType(phone, long)
    await expect(phone.getByTestId('phone-memo-status')).toHaveText('Saved', { timeout: 15_000 })
    expect(storedPages(userDataDir, BARE)[0] === long, 'config.json holds all of it').toBe(true)
})
