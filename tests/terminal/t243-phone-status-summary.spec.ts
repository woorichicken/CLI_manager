import { test, expect, type CDPSession, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult, REPO_ROOT, resizeMainWindow, setMainWindowSeen, termText, writeToTerminal } from './helpers'
import { rowsStandStill } from './fixtures/phone-rows'

/**
 * T243 — the phone list's status summary (agent visualisation ②, the backlog's phone gap), in the app.
 *
 * agent-mock --box sessions (T241's way): two ask a question (one in the session folder «Alpha»), one works, one
 * finished while the Mac looked elsewhere (`done`). A 390×844 touch phone (CDP touch, scale 3) let in as the Mac's
 * owner: the line over the list says `2 waiting · 0 error · 1 done · 1 working`; the waiting pill keeps the two,
 * a second tap shows all; the filter survives the drawer closing on a tap; in Tree a waiting row whose lead is idle
 * moves to the edge; folding «Alpha» says `(n) · 1 waiting`
 * after its count; the Mac looking at the finished session empties a done filter (message + Clear); search hides
 * the line; every pill is a 44px target; three-digit counts stay inside 390.
 *
 * Fails on the code before this change: there is no summary line over the list.
 * `T243_SHOTS=<dir>` + `T243_LABEL` save 390 captures; `T243_BEFORE=1` only captures (for the old build).
 * The app spec imports nothing from the new sources, so the old build fails on the missing line, not on an import.
 */

const SHOTS = process.env.T243_SHOTS
const LABEL = process.env.T243_LABEL ?? 'after'
const BEFORE = process.env.T243_BEFORE === '1'
const OWNER = 'owner-t243@example.com'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/agent-mock.cjs')
const AGENT = `node ${MOCK} --box --work-ms 2500`
const HOME = 's-t243-home'
const ASK_A = 's-t243-ask-alpha'
const IDLE_A = 's-t243-idle-alpha'
const ASK_N = 's-t243-ask-loose'
const WORK = 's-t243-work'
const DONE = 's-t243-done'

let result: LaunchResult | null = null
const tempDirs: string[] = []
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

async function launch(): Promise<{ result: LaunchResult; port: number }> {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t243-'))
    tempDirs.push(home)
    const statusFile = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    result = await launchAppWithWorkspaces(
        [{
            id: 'w-t243',
            name: 'T243 summary',
            sessions: [
                { id: HOME, name: 'T243 home' },
                { id: ASK_A, name: 'T243 asking in Alpha', initialCommand: AGENT, cliToolName: 'claude', sessionFolderId: 'sf-alpha' },
                { id: IDLE_A, name: 'T243 idle in Alpha', sessionFolderId: 'sf-alpha' },
                { id: ASK_N, name: 'T243 asking loose', initialCommand: AGENT, cliToolName: 'claude' },
                { id: WORK, name: 'T243 working', initialCommand: `node ${MOCK} --box --work-ms 600000`, cliToolName: 'claude' },
                { id: DONE, name: 'T243 finished', initialCommand: AGENT, cliToolName: 'claude' }
            ]
        }],
        {
            settings: {
                hooks: { enabled: false, claudeCode: { enabled: true, detectRunning: true, detectReady: true, detectError: false, showInSidebar: true, autoDismissSeconds: 5 } },
                showSessionStatus: false,
                showHomeWorkspace: false,
                phone: { enabled: true, port: 0 }
            },
            config: {
                sessionFolders: [{ id: 'sf-alpha', name: 'Alpha', isExpanded: true, createdAt: 1 }],
                // home opened the loose asker and the worker: in Tree they sit under it
                sessionRelations: [
                    { from: HOME, to: ASK_N, kind: 'opened', at: 1 },
                    { from: HOME, to: WORK, kind: 'opened', at: 2 }
                ]
            },
            env: { CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile, CLIMANAGER_HOME: path.join(home, 'climanager') }
        }
    )
    const { app, page } = result
    await resizeMainWindow(app, 1280, 800)
    await setMainWindowSeen(result, true)
    await expect.poll(() => page.evaluate(() => window.api.getPhoneState().then((s) => s.running)), { timeout: 15_000 }).toBe(true)
    const port = (await page.evaluate(() => window.api.getPhoneState())).port ?? 0
    expect(port).toBeGreaterThan(0)
    return { result, port }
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
    }, { url, partition: 't243-phone', owner: OWNER })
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

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(500)
    await page.screenshot({ path: path.join(SHOTS, `${LABEL}-${name}.png`) })
}

const ROW = '[data-testid="phone-session-row"]'
const row = (id: string) => `${ROW}[data-session-id="${id}"]`
const pillSel = (state: string) => `[data-testid="phone-status-summary"] [data-status-pill="${state}"]`
const rowIds = (phone: Page) => phone.locator(ROW).evaluateAll((rows) => rows.map((r) => r.getAttribute('data-session-id')))
/** this test's listed rows, whatever order the Mac's recently-viewed list gives them (the app's own Playground sessions aside) */
const allRows = async (phone: Page) => (await rowIds(phone)).filter((id) => id?.startsWith('s-t243-')).sort()
const ALL = [ASK_A, IDLE_A, HOME, ASK_N, WORK, DONE].sort()

test('T243 app: the phone list\'s status line counts, filters, keeps its filter over the drawer, and folded Alpha says 1 waiting', async () => {
    test.setTimeout(240_000)
    const { result: ctx, port } = await launch()
    const { app, page } = ctx
    await page.locator(`[data-session-item="${HOME}"]`).first().click()
    const { phone, cdp } = await openPhone(app, `http://127.0.0.1:${port}/`)
    await expect(phone.locator(row(DONE))).toBeVisible({ timeout: 15_000 })

    for (const id of [ASK_A, ASK_N, WORK, DONE]) await expect.poll(() => termText(page, id), { timeout: 20_000 }).toContain('❯')
    await writeToTerminal(page, ASK_A, 'ASK\r')
    await writeToTerminal(page, ASK_N, 'ASK\r')
    await writeToTerminal(page, WORK, 'go\r')
    await writeToTerminal(page, DONE, 'go\r')
    await expect.poll(() => termText(page, DONE), { timeout: 20_000 }).toContain('ANSWER[1]: go')
    if (BEFORE) {
        await phone.waitForTimeout(3500)
        await shot(phone, 'list-390')
        return
    }

    // the line over the list (old code: none)
    const line = phone.getByTestId('phone-status-summary')
    await expect(line).toBeVisible({ timeout: 10_000 })
    const count = (state: string) => phone.locator(pillSel(state)).getAttribute('data-count')
    await expect.poll(() => count('waiting'), { timeout: 15_000 }).toBe('2')
    await expect.poll(() => count('done'), { timeout: 15_000 }).toBe('1')
    expect(await count('error')).toBe('0')
    await expect(line.locator('[data-status-working]')).toHaveText('1 working', { timeout: 15_000 })
    await expect(phone.locator(pillSel('error'))).toBeDisabled()
    await expect(line).toContainText('2waiting')
    await shot(phone, 'summary-390')
    // the line sits under the list head, left edges together; every pill a finger's 44px
    const head = (await phone.locator('.phone-list-head').boundingBox())!
    const lineBox = (await line.boundingBox())!
    expect(lineBox.y).toBeGreaterThanOrEqual(head.y + head.height - 1)
    expect(Math.abs(lineBox.x - (head.x + 12))).toBeLessThanOrEqual(1)
    for (const state of ['waiting', 'error', 'done']) {
        const box = (await phone.locator(pillSel(state)).boundingBox())!
        expect(box.height, state).toBeGreaterThanOrEqual(44)
    }

    // waiting: the two asking sessions, under their own headings (Alpha 1 · No folder 1)
    await tap(cdp, phone, pillSel('waiting'))
    await expect(phone.locator(pillSel('waiting'))).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(() => rowIds(phone)).toEqual([ASK_A, ASK_N])
    await expect(phone.getByTestId('phone-list-folder')).toHaveCount(2)
    await expect(phone.locator('[data-testid="phone-list-folder"][data-folder-id="sf-alpha"]')).toHaveAttribute('data-count', '1')
    await shot(phone, 'filtered-waiting-390')
    // a second tap shows all
    await tap(cdp, phone, pillSel('waiting'))
    await expect(phone.locator(pillSel('waiting'))).toHaveAttribute('aria-pressed', 'false')
    await expect.poll(() => allRows(phone)).toEqual(ALL)

    // the filter stays when a tap on a row closes the drawer and the ☰ opens it again (page memory, not stored)
    await tap(cdp, phone, pillSel('waiting'))
    await expect.poll(() => rowIds(phone)).toEqual([ASK_A, ASK_N])
    await rowsStandStill(phone)
    await tap(cdp, phone, row(ASK_N))
    await expect(phone.getByTestId('phone-session')).toHaveAttribute('data-session-id', ASK_N, { timeout: 10_000 })
    await tap(cdp, phone, '[data-testid="phone-menu-button"]')
    await expect(phone.locator(pillSel('waiting'))).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(() => rowIds(phone)).toEqual([ASK_A, ASK_N])
    await tap(cdp, phone, pillSel('waiting'))
    await expect.poll(() => allRows(phone)).toEqual(ALL)

    // Tree: the loose asker sits under home; filtered to waiting, home (idle) goes and the asker moves to the edge
    const depthOf = (id: string) => phone.locator(`.phone-row-wrap:has(> ${row(id)})`).getAttribute('data-tree-depth')
    // (phone-gap-1202 r2: the List · Tree buttons became the View ▾ chip and its menu — T248)
    await tap(cdp, phone, '[data-testid="phone-tab-tree"]')
    await expect.poll(() => depthOf(ASK_N)).toBe('1')
    await tap(cdp, phone, pillSel('waiting'))
    await expect.poll(async () => (await rowIds(phone)).sort()).toEqual([ASK_A, ASK_N].sort())
    expect(await depthOf(ASK_N)).toBe('0')
    await shot(phone, 'tree-waiting-390')
    // the filter stays across View ▾ (the chip is there while a pill filters): back to List, still the two
    await tap(cdp, phone, '[data-testid="phone-tab-list"]')
    await expect(phone.getByTestId('phone-tab-list')).toHaveAttribute('aria-current', 'page')
    await expect.poll(() => rowIds(phone)).toEqual([ASK_A, ASK_N])
    // phone-gap-1202 r2: fold-all stays while a pill filters and folds the headings the filter left (Alpha · No folder)
    const foldAll = phone.getByTestId('phone-list-collapse-all')
    await expect(foldAll).toHaveAttribute('data-state', 'expanded')
    // another session's notice sits over the head for six seconds: a tap there opens that session
    if (await phone.getByTestId('phone-droplet-close').isVisible()) await tap(cdp, phone, '[data-testid="phone-droplet-close"]')
    await tap(cdp, phone, '[data-testid="phone-list-collapse-all"]')
    await expect(phone.locator(ROW)).toHaveCount(0)
    await expect(phone.locator('[data-testid="phone-list-folder"][data-state="collapsed"]')).toHaveCount(2)
    await expect(foldAll).toHaveAttribute('data-state', 'collapsed')
    await shot(phone, 'filtered-folded-390')
    await tap(cdp, phone, '[data-testid="phone-list-collapse-all"]')
    await expect.poll(() => rowIds(phone)).toEqual([ASK_A, ASK_N])
    await tap(cdp, phone, pillSel('waiting'))
    await expect.poll(() => allRows(phone)).toEqual(ALL)

    // fold Alpha: its heading says 1 waiting, after the count, amber, in lower case
    await tap(cdp, phone, '[data-testid="phone-list-folder"][data-folder-id="sf-alpha"]')
    const alpha = phone.locator('[data-testid="phone-list-folder"][data-folder-id="sf-alpha"]')
    await expect(alpha).toHaveAttribute('data-state', 'collapsed')
    const waitingNote = alpha.locator('[data-folder-waiting]')
    await expect(waitingNote).toHaveText('· 1 waiting')
    const note = await waitingNote.evaluate((el) => {
        const heading = el.parentElement!
        const title = heading.querySelector('span:not([data-folder-waiting])') as HTMLElement
        const style = getComputedStyle(el)
        return { left: el.getBoundingClientRect().left, titleRight: title.getBoundingClientRect().right, transform: style.textTransform, color: style.color }
    })
    // after the title and its "(2)" count
    expect(note.left).toBeGreaterThan(note.titleRight + 10)
    expect(note.transform).toBe('none')
    expect(note.color).toBe('rgb(161, 92, 7)')
    await shot(phone, 'folded-alpha-390')
    // unfolded: no note (the rows show it)
    await tap(cdp, phone, '[data-testid="phone-list-folder"][data-folder-id="sf-alpha"]')
    await expect(alpha.locator('[data-folder-waiting]')).toHaveCount(0)

    // search hides the line; closing search brings it back
    await tap(cdp, phone, '[data-testid="phone-list-search-toggle"]')
    await expect(line).toHaveCount(0)
    await tap(cdp, phone, '[data-testid="phone-list-search-toggle"]')
    await expect(phone.getByTestId('phone-status-summary')).toBeVisible()

    // done filter, then the Mac looks at the finished session: nothing left — a message and Clear; the pressed pill stays tappable
    await tap(cdp, phone, pillSel('done'))
    await expect.poll(() => rowIds(phone)).toEqual([DONE])
    await page.locator(`[data-session-item="${DONE}"]`).first().click()
    await expect.poll(() => count('done'), { timeout: 15_000 }).toBe('0')
    await expect(phone.getByTestId('phone-list-filter-empty')).toBeVisible()
    await expect(phone.locator(pillSel('done'))).toBeEnabled()
    await expect(phone.locator(ROW)).toHaveCount(0)
    await shot(phone, 'filter-empty-390')
    await tap(cdp, phone, '[data-testid="phone-list-filter-clear"]')
    await expect.poll(() => allRows(phone)).toEqual(ALL)
    await expect(phone.locator(pillSel('done'))).toBeDisabled()

    // three-digit counts written into the line itself: it stays inside 390, the numbers whole
    const fit = await phone.getByTestId('phone-status-summary').evaluate((el) => {
        el.querySelectorAll('[data-status-pill] b').forEach((b) => { b.textContent = '120' })
        const working = el.querySelector('[data-status-working]') as HTMLElement
        working.textContent = '120 working'
        const range = document.createRange()
        range.selectNodeContents(working)
        const rects = range.getClientRects()
        const box = el.getBoundingClientRect()
        const numbersWhole = Array.from(el.querySelectorAll('[data-status-pill]')).every((pill) => {
            const b = pill.querySelector('b') as HTMLElement
            return b.scrollWidth <= b.clientWidth && b.getBoundingClientRect().right <= pill.getBoundingClientRect().right + 0.5
        })
        return { scroll: el.scrollWidth, client: el.clientWidth, lastRight: rects[rects.length - 1].right, innerRight: box.right - 1, viewport: window.innerWidth, right: box.right, numbersWhole }
    })
    await shot(phone, 'three-digit-390')
    expect(fit.scroll).toBeLessThanOrEqual(fit.client)
    expect(fit.lastRight).toBeLessThanOrEqual(fit.innerRight + 0.5)
    expect(fit.right).toBeLessThanOrEqual(fit.viewport)
    expect(fit.numbersWhole).toBe(true)
})
