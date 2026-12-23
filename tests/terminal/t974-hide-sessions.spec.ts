import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { chooseSidebarView, closeApp, launchAppWithWorkspaces, openMapAround, resizeMainWindow, writeToTerminal, type LaunchResult, REPO_ROOT } from './helpers'

/**
 * T974 — fb-1222 6781dcc3 «잠깐, 비활성화하는 기능 필요함, 아래 관련 세션까지»: hide a session with every session under it,
 * without ending anything.
 *
 * chief → lead → w1 · w2(asks a question) in another project, chief → other. Right-click lead › «Hide with 2 below»:
 * all three leave Tree, List and Folders, the Board, the Map and the phone's list; their shells keep running; config.json
 * has `putAway` and no `hidden`. «Hidden (3) · 1 waiting» under the list unfolds to them; a click shows one (its row is
 * back while it is on screen, and it stays hidden); a session opened under lead later is listed. After a restart they are
 * still hidden. «Show» on lead brings the three back. A single session says «Hide», and a tab's menu has it too.
 *
 * Fails on origin/main: the session menu has no Hide. `T974_SHOTS=<dir>` + `T974_LABEL` leave 1200×800 and 390 screens;
 * `T974_BEFORE=1` only captures (the build before this change).
 */

const AGENT = `node ${path.join(REPO_ROOT, 'scripts/mock-cli/agent-mock.cjs')} --box`
const SHOTS = process.env.T974_SHOTS
const LABEL = process.env.T974_LABEL ?? 'after'
const BEFORE_ONLY = process.env.T974_BEFORE === '1'
const OWNER = 'owner-t974@example.com'
const PORT = 47957
const CHIEF = 't974-chief'
const LEAD = 't974-lead'
const W1 = 't974-w1'
const W2 = 't974-w2'
const OTHER = 't974-other'
const GROUP = [LEAD, W1, W2]

let ctx: LaunchResult | null = null
const temps: string[] = []
/** An app that reads nothing of this Mac's own: its bots, conversations, usage or shell profile. */
const isolated = (home: string): Record<string, string> => {
    fs.writeFileSync(path.join(home, '.zshrc'), '')
    return { HOME: home, CLIMANAGER_HOME: path.join(home, '.climanager'), CLAUDE_CONFIG_DIR: path.join(home, '.claude'), CODEX_HOME: path.join(home, '.codex') }
}

test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(SHOTS, `6781dcc3-${name}-${LABEL}.png`) })
}

const row = (page: Page, id: string) => page.locator(`[data-session-item="${id}"]`)
const menu = (page: Page) => page.locator('[data-sidebar-menu="session"]')
const hidden = (page: Page) => page.getByTestId('sidebar-hidden-sessions')
const stored = (c: LaunchResult): Record<string, { putAway?: string; hidden?: boolean }> => Object.fromEntries(
    (JSON.parse(fs.readFileSync(path.join(c.userDataDir, 'config.json'), 'utf8')) as { workspaces: { sessions: { id: string; putAway?: string; hidden?: boolean }[] }[] })
        .workspaces.flatMap((w) => w.sessions).map((s) => [s.id, { putAway: s.putAway, hidden: s.hidden }]))

async function openPhone(app: ElectronApplication, url: string): Promise<Page> {
    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow, session }, o) => {
        const jar = session.fromPartition('t974')
        jar.webRequest.onBeforeSendHeaders((details, callback) => {
            callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } })
        })
        const win = new BrowserWindow({ width: 390, height: 844, useContentSize: true, show: false, webPreferences: { partition: 't974', backgroundThrottling: false } })
        void win.loadURL(o.url)
    }, { url, owner: OWNER })
    const phone = await opened
    await phone.waitForLoadState('domcontentloaded')
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await phone.reload()
    await phone.waitForLoadState('domcontentloaded')
    return phone
}

test('hide a lead with its workers, bring them back', async () => {
    test.setTimeout(240_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t974-'))
    temps.push(home)
    const dirs = ['a', 'b'].map((name) => {
        fs.mkdirSync(path.join(home, name))
        return path.join(home, name)
    })
    const statusFile = path.join(home, 'tailscale.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    const env = { CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile, ...isolated(home) }
    ctx = await launchAppWithWorkspaces([
        { id: 'ws-a', name: 'Company', path: dirs[0], sessions: [{ id: CHIEF, name: '총괄' }, { id: LEAD, name: '결제 팀장', role: 'lead' }, { id: OTHER, name: '배포 작업' }] },
        { id: 'ws-b', name: 'Payments', path: dirs[1], sessions: [{ id: W1, name: '결제 작업' }, { id: W2, name: '결제 검수', initialCommand: AGENT }] }
    ], {
        settings: { showSessionStatus: true, showHomeWorkspace: false, showBots: false, phone: { enabled: true, port: PORT } },
        config: {
            sessionRelations: [
                { from: CHIEF, to: LEAD, kind: 'opened', at: 1 },
                { from: LEAD, to: W1, kind: 'opened', at: 2 },
                { from: LEAD, to: W2, kind: 'opened', at: 3 },
                { from: CHIEF, to: OTHER, kind: 'opened', at: 4 }
            ]
        },
        env
    })
    const { page, app } = ctx
    await resizeMainWindow(app, 1200, 800)
    await chooseSidebarView(page, 'tree')
    await row(page, CHIEF).click()
    await expect.poll(() => page.evaluate((id) => (window as unknown as { __termDebug: { text: (id: string) => string } }).__termDebug.text(id), W2), { timeout: 20_000 }).toContain('❯')
    await writeToTerminal(page, W2, 'ASK\r')
    await expect(row(page, W2).locator('[data-session-status="waiting"]')).toHaveCount(1, { timeout: 15_000 })
    const pids = () => Promise.all(GROUP.map((id) => page.evaluate((sid) => window.api.hasRunningProcess(sid), id)))
    const before = await pids()

    await row(page, LEAD).click({ button: 'right' })
    await expect(menu(page)).toBeVisible()
    await shot(page, 'menu')
    if (BEFORE_ONLY) {
        await page.keyboard.press('Escape')
        await shot(page, 'sidebar')
        const state = await page.evaluate(() => window.api.getPhoneState())
        const phone = await openPhone(app, `http://127.0.0.1:${state.port}/`)
        await expect(phone.locator('[data-testid="phone-session-row"]').first()).toBeVisible({ timeout: 20_000 })
        await shot(phone, 'phone-390')
        return
    }
    await expect(menu(page).locator('[data-session-hide="hide"]')).toHaveText('Hide with 2 below')
    await menu(page).locator('[data-session-hide="hide"]').click()

    for (const id of GROUP) await expect(row(page, id)).toHaveCount(0)
    await expect(row(page, OTHER)).toHaveCount(1)
    await expect(page.getByTestId('sidebar-hidden-toggle')).toContainText('Hidden (3)')
    await expect(page.getByTestId('sidebar-hidden-waiting')).toHaveText('· 1 waiting')
    await expect.poll(() => GROUP.map((id) => stored(ctx!)[id])).toEqual(GROUP.map(() => ({ putAway: LEAD, hidden: undefined })))
    expect(await pids()).toEqual(before)
    for (const view of ['list', 'folders'] as const) {
        await chooseSidebarView(page, view)
        for (const id of GROUP) await expect(row(page, id)).toHaveCount(0)
        await expect(hidden(page)).toBeVisible()
    }
    await chooseSidebarView(page, 'tree')

    await page.getByTestId('sidebar-hidden-toggle').click()
    const listed = hidden(page).locator('[data-hidden-session]')
    expect(await listed.evaluateAll((rows) => rows.map((el) => (el as HTMLElement).dataset.hiddenSession))).toEqual([LEAD, W1, W2])
    await shot(page, 'sidebar')

    const state = await page.evaluate(() => window.api.getPhoneState())
    const phone = await openPhone(app, `http://127.0.0.1:${state.port}/`)
    const phoneRows = phone.locator('[data-testid="phone-session-row"]')
    await expect(phoneRows).toHaveCount(2, { timeout: 20_000 })
    await expect(phoneRows.filter({ hasText: '결제' })).toHaveCount(0)
    await expect(phone.locator('.phone-tab-badge')).toHaveCount(0)
    await shot(phone, 'phone-390')

    await hidden(page).locator(`[data-hidden-session="${W1}"] button`).first().click()
    await expect(row(page, W1)).toHaveCount(1)
    await row(page, CHIEF).click()
    await expect(row(page, W1)).toHaveCount(0)
    expect(stored(ctx)[W1].putAway).toBe(LEAD)

    await openMapAround(page, CHIEF)
    await page.locator('[data-map-page][data-active="true"] [data-map-scope-all]').click()
    await expect(page.locator(`[data-map-node="${CHIEF}"]`)).toBeVisible()
    for (const id of GROUP) await expect(page.locator(`[data-map-node="${id}"]`)).toHaveCount(0)
    await page.locator(`[data-map-node="${OTHER}"]`).click({ button: 'right' })
    await expect(menu(page).locator('[data-session-hide="hide"]')).toHaveText('Hide')
    await page.keyboard.press('Escape')
    await row(page, CHIEF).click()

    await page.locator(`[data-session-tab="${CHIEF}"]`).click({ button: 'right' })
    await expect(page.locator('[data-tab-menu-item="hide"]')).toHaveText('Hide with 1 below')
    await page.keyboard.press('Escape')

    await hidden(page).getByTestId('sidebar-hidden-show-again').click()
    for (const id of GROUP) await expect(row(page, id)).toHaveCount(1)
    await expect(hidden(page)).toHaveCount(0)
    await expect.poll(() => GROUP.map((id) => stored(ctx!)[id].putAway)).toEqual([undefined, undefined, undefined])
    await expect(phoneRows).toHaveCount(5, { timeout: 20_000 })
})

test('hidden at launch (a restart): still hidden, search finds it, a later child is listed, Show all', async () => {
    test.setTimeout(120_000)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t974-'))
    temps.push(dir)
    ctx = await launchAppWithWorkspaces([
        { id: 'ws-a', name: 'Company', path: dir, sessions: [
            { id: CHIEF, name: 'chief' }, { id: LEAD, name: 'pay lead', putAway: LEAD }, { id: W1, name: 'pay worker', putAway: LEAD },
            { id: W2, name: 'late child' }, { id: OTHER, name: 'solo', putAway: OTHER }
        ] }
    ], { settings: { showHomeWorkspace: false, showBots: false }, env: isolated(dir), config: { sessionRelations: [
        { from: CHIEF, to: LEAD, kind: 'opened', at: 1 }, { from: LEAD, to: W1, kind: 'opened', at: 2 }, { from: LEAD, to: W2, kind: 'opened', at: 3 }
    ] } })
    const { page } = ctx
    await chooseSidebarView(page, 'tree')
    await expect(row(page, CHIEF)).toHaveCount(1)
    await expect(row(page, W2)).toHaveCount(1)
    for (const id of [LEAD, W1, OTHER]) await expect(row(page, id)).toHaveCount(0)
    await expect(page.getByTestId('sidebar-hidden-toggle')).toContainText('Hidden (3)')
    await page.getByTestId('sidebar-search-toggle').click()
    await page.keyboard.type('pay')
    await expect(page.getByTestId('sidebar-search-session-results').locator('[data-session-item]')).toHaveCount(2)
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await page.getByTestId('sidebar-hidden-toggle').click()
    await hidden(page).locator(`[data-hidden-session="${W1}"]`).click({ button: 'right' })
    await expect(menu(page).locator('[data-session-hide="show"]')).toHaveText('Show again with 1 more')
    await page.keyboard.press('Escape')
    await page.getByTestId('sidebar-hidden-show-all').click()
    for (const id of [LEAD, W1, OTHER]) await expect(row(page, id)).toHaveCount(1)
})
