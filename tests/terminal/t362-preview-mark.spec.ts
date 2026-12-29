import { test, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult, resizeMainWindow } from './helpers'

/**
 * T362 — decision 0022: a small «PREVIEW» above the name of each little-used feature. Marks only, no switch.
 *
 * Mac: View ▾ › Board · Map · Bots; the folder + menu › Antigravity · OpenCode; Settings list › Remote hosts · Plugins · Bots;
 * Settings › Plugins › Browse. Their neighbours (Folders · List · Tree, Claude Code · Codex, Phone · Agents ·
 * Sidebar) carry none. For each mark: the word is drawn (`::before` content PREVIEW, violet 7.5px) above the name and
 * starts on the name's left edge, the row's text is still the name alone, and the name is not cut.
 * Phone: the row ⋯ › Pin to Top · Move to Folder · Memo carry it; Rename · Copy Session ID · End session do not.
 * On origin/main no `[data-preview-mark]` exists, so every count fails.
 * T362_SHOTS=<dir> keeps captures there before the checks.
 */

const OWNER = 'owner-t362@example.com'
const SESSION = 't362-sess-0-4000-8000-000000000001'

let result: LaunchResult | null = null
const tempDirs: string[] = []
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})
const tempDir = (prefix: string): string => {
    const made = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
    tempDirs.push(made)
    return made
}

async function shot(page: Page, name: string): Promise<void> {
    const dir = process.env.T362_SHOTS
    if (!dir) return
    fs.mkdirSync(dir, { recursive: true })
    await page.waitForTimeout(300)
    await page.screenshot({ path: path.join(dir, `${name}.png`) })
}

interface MarkFacts {
    word: string
    colour: string
    size: string
    text: string
    nameLeft: number
    markLeft: number
    nameTop: number
    markTop: number
    cut: boolean
}

/** what the mark draws and where its name sits — read in the page */
const facts = (mark: Locator): Promise<MarkFacts> =>
    mark.evaluate((el) => {
        const before = getComputedStyle(el, '::before')
        const range = document.createRange()
        range.selectNodeContents(el)
        const name = range.getBoundingClientRect()
        const box = el.getBoundingClientRect()
        const inner = el.querySelector('.truncate') as HTMLElement | null
        return {
            word: before.content,
            colour: before.color,
            size: before.fontSize,
            text: el.textContent ?? '',
            nameLeft: Math.round(name.left),
            markLeft: Math.round(box.left),
            nameTop: Math.round(name.top),
            markTop: Math.round(box.top),
            cut: inner ? inner.scrollWidth > inner.clientWidth : el.scrollWidth > el.clientWidth + 1
        }
    })

async function expectMark(row: Locator, name: string): Promise<void> {
    const mark = row.locator('[data-preview-mark]')
    await expect(mark, name).toHaveCount(1)
    const f = await facts(mark)
    // the word: PREVIEW, violet, 7.5px; screen readers skip it (`/ ''`), so the text stays the name
    expect(f.word, name).toContain('PREVIEW')
    expect(f.colour, name).toBe('rgb(167, 139, 250)')
    expect(f.size, name).toBe('7.5px')
    expect(f.text.trim(), name).toBe(name)
    // left-aligned (review round 4): the word and the name start on the same edge
    expect(Math.abs(f.nameLeft - f.markLeft), name).toBeLessThanOrEqual(1)
    // above, not beside: the name's line starts below the mark's top by the word's line
    expect(f.nameTop - f.markTop, name).toBeGreaterThanOrEqual(8)
    expect(f.cut, `${name} is cut`).toBe(false)
}

test('T362 Mac: PREVIEW above Board · Map, Antigravity · OpenCode, Remote hosts · Plugins · Bots, Browse — and nowhere else there', async () => {
    test.setTimeout(150_000)
    result = await launchAppWithWorkspaces(
        [{ id: 'ws-t362', name: 'T362 project', path: tempDir('climanger-t362-ws-'), sessions: [{ id: SESSION, name: 'T362 one' }] }],
        { settings: { showHomeWorkspace: false }, env: { CLIMANAGER_HOME: tempDir('climanger-t362-home-') } }
    )
    const { app, page } = result
    await resizeMainWindow(app, 1280, 800)
    await expect(page.getByText('T362 one', { exact: true }).first()).toBeVisible({ timeout: 30_000 })

    // —— View ▾ ——
    await page.getByTestId('sidebar-view-menu').click()
    const viewList = page.getByTestId('sidebar-view-menu-list')
    await expect(viewList).toBeVisible()
    await shot(page, 'mac-view-menu')
    await expectMark(viewList.locator('[data-view-tab="board"]'), 'Work')
    await expectMark(viewList.locator('[data-view-tab="map"]'), 'Map')
    await expectMark(viewList.locator('[data-view-tab="bots"]'), 'Bots')
    await expectMark(viewList.locator('[data-view-tab="memos"]'), 'Memos')
    await expect(viewList.locator('[data-view-option] [data-preview-mark]')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(viewList).toHaveCount(0)

    const heading = page.locator('[data-sidebar-bots-heading]')
    await expect(heading.locator('[data-bots-view]')).toHaveCount(2)
    await expect(heading.locator('[data-preview-mark]')).toHaveCount(0)

    // —— the folder + menu ——
    await page.getByText('T362 project').first().click({ button: 'right' })
    await expect(page.locator('[data-builtin-template="claude"]')).toBeVisible({ timeout: 10_000 })
    await shot(page, 'mac-plus-menu')
    await expectMark(page.locator('[data-builtin-template="agy"]'), 'Antigravity')
    await expectMark(page.locator('[data-builtin-template="opencode"]'), 'OpenCode')
    for (const agent of ['claude', 'codex']) await expect(page.locator(`[data-builtin-template="${agent}"] [data-preview-mark]`)).toHaveCount(0)
    // the command at the right is still there, beside a whole name
    await expect(page.locator('[data-builtin-template="opencode"]')).toContainText('opencode')
    await page.keyboard.press('Escape')

    // —— Settings list and Plugins › Browse ——
    await page.locator('button[title^="Settings"]').first().click()
    await expect(page.getByTestId('settings-category-general')).toBeVisible()
    await expectMark(page.getByTestId('settings-category-remote-hosts'), 'Remote hosts')
    await expectMark(page.getByTestId('settings-category-plugins'), 'Plugins')
    await expectMark(page.getByTestId('settings-category-bots'), 'Bots')
    await expectMark(page.getByTestId('settings-category-hooks'), 'Hooks')
    for (const id of ['phone', 'agents', 'sidebar', 'general']) await expect(page.locator(`[data-testid="settings-category-${id}"] [data-preview-mark]`)).toHaveCount(0)
    await expect(page.locator('[data-testid^="settings-category-"] [data-preview-mark]')).toHaveCount(4)
    await page.getByTestId('settings-category-sidebar').click()
    await expectMark(page.getByTestId('settings-sidebar-bots'), 'Show Bots')
    await page.getByTestId('settings-category-plugins').click()
    const browse = page.getByTestId('plugin-browse')
    await expect(browse).toBeVisible()
    await shot(page, 'mac-settings-plugins')
    await expectMark(browse.locator('h3'), 'Browse')
    await expect(browse.getByTestId('plugin-browse-open')).toHaveText('Find plugins')
})

/** a 390×844 touch phone let in as the Mac's owner (as `tailscale serve` does) */
async function openPhone(app: ElectronApplication, url: string): Promise<Page> {
    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow, session }, o) => {
        const jar = session.fromPartition(o.partition)
        jar.webRequest.onBeforeSendHeaders((details, callback) => {
            callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } })
        })
        const win = new BrowserWindow({ width: 390, height: 844, useContentSize: true, show: false, webPreferences: { partition: o.partition, backgroundThrottling: false } })
        void win.loadURL(o.url)
    }, { url, partition: 't362-phone', owner: OWNER })
    const phone = await opened
    await phone.waitForLoadState('domcontentloaded')
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } })
    await phone.reload()
    await phone.waitForLoadState('domcontentloaded')
    return phone
}

test('T362 phone: PREVIEW above Pin to Top · Move to Folder · Memo in the row ⋯', async () => {
    test.setTimeout(150_000)
    const home = tempDir('climanager-t362-phone-')
    const statusFile = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    result = await launchAppWithWorkspaces(
        [{ id: 'ws-t362p', name: 'T362 phone project', path: tempDir('climanger-t362-pws-'), sessions: [{ id: SESSION, name: 'T362 one' }] }],
        {
            settings: { phone: { enabled: true, port: 0 }, showHomeWorkspace: false },
            config: { sessionFolders: [{ id: 'sf-t362', name: 'Alpha', isExpanded: true, createdAt: 1 }] },
            env: { CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile, CLIMANAGER_HOME: path.join(home, 'climanager') }
        }
    )
    const { app, page } = result
    await expect.poll(() => page.evaluate(() => window.api.getPhoneState().then((s) => s.running)), { timeout: 15_000 }).toBe(true)
    const port = (await page.evaluate(() => window.api.getPhoneState())).port
    const phone = await openPhone(app, `http://127.0.0.1:${port}/`)
    const more = phone.locator(`[data-testid="phone-row-more"][data-session-id="${SESSION}"]`)
    await expect(more).toBeVisible({ timeout: 15_000 })
    await more.click()
    const menu = phone.getByTestId('phone-row-menu')
    await expect(menu).toBeVisible()
    await shot(phone, 'phone-row-menu')
    // the items' text is unchanged (T265 reads it), the word is drawn above three of them
    await expect(menu.getByRole('menuitem')).toHaveText(['Rename', 'Pin to Top', 'Move to Folder', 'Copy Session ID', 'Memo', 'End session'])
    await expectMark(phone.getByTestId('phone-row-menu-pin'), 'Pin to Top')
    await expectMark(phone.getByTestId('phone-row-menu-move'), 'Move to Folder')
    await expectMark(phone.getByTestId('phone-row-menu-memo'), 'Memo')
    for (const id of ['rename', 'copy-id', 'end']) await expect(phone.locator(`[data-testid="phone-row-menu-${id}"] [data-preview-mark]`)).toHaveCount(0)
    // still inside the 390 screen
    const box = await menu.boundingBox()
    expect(box!.x + box!.width).toBeLessThanOrEqual(390)
})
