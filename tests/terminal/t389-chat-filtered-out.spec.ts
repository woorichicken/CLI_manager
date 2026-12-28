import { test, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, resizeMainWindow, waitForBufferText } from './helpers'

/**
 * T389 — fb-1206 7eb79e75 «화면이 렌더링 안 되는 듯»: Chat with «Agents hidden» on a conversation another session wrote
 * alone was a blank pane. Now the pane says what hides the turns and turns it off.
 *
 * A chat-mock session the lead wrote into through the Control API (no word of the person's), judged in the DOM:
 *  - Agents on → «2 turns hidden» + Show → the turns, the chip off, the last turn in view;
 *  - Mine on → «Only your messages are shown — none of these 2 turns is yours.» + Show all;
 *  - Mine and Agents on (neither alone brings a turn back) → Show all turns both off;
 *  - Settings › Chat «Messages from other sessions: Hide», with Agents left on from before → named, no Show (Agents off
 *    would show nothing), Open Settings opens Settings on Chat; Dim there → Agents' notice and Show;
 * On origin/main the pane is blank (no `chat-filtered-out`): the soft checks fail and the run goes on, the chips taking
 * the notice's place, so `T389_LABEL=before` keeps the before shots. T389_SHOTS=<folder> keeps `r2-<label>-<case>.png`.
 */

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const LABEL = process.env.T389_LABEL ?? 'after'
const slug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')
const CONV = '00000000-0000-4000-8000-000000d38901'
const A = 't389-a'
const LEAD = 't389-lead'
const OWNER = 'owner-t389@example.com'
const PHONE_PORT = 47389

let result: LaunchResult | null = null
const dirs: string[] = []
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

async function shot(page: Page, name: string): Promise<void> {
    const dir = process.env.T389_SHOTS
    if (!dir) return
    fs.mkdirSync(dir, { recursive: true })
    await page.waitForTimeout(500)
    await page.screenshot({ path: path.join(dir, `r2-${LABEL}-${name}.png`) })
}

const chatOf = (page: Page): Locator => page.locator(`[data-testid="chat-view"][data-session-id="${A}"]:not([data-thread-embedded])`).first()
const leadBubble = (chat: Locator): Locator => chat.locator('[data-testid="chat-turn"][data-role="user"]').filter({ hasText: '[Lead] status please' })

async function setUp(phone: boolean): Promise<{ app: ElectronApplication; page: Page; home: string }> {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t389-'))
    dirs.push(home)
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const transcript = path.join(claudeDir, 'projects', slug(project), `${CONV}.jsonl`)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.writeFileSync(transcript, '')
    const statusFile = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    result = await launchAppWithWorkspaces(
        [{ id: 'w-t389', name: 'T389 project', path: project, sessions: [
            { id: A, name: 'T389 A', cliSessionId: CONV, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript} --work-ms 200` },
            { id: LEAD, name: 'T389 Lead' }
        ] }],
        {
            settings: { controlApi: { enabled: true, port: 0 }, ...(phone ? { phone: { enabled: true, port: PHONE_PORT } } : {}) },
            env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim'), ...(phone ? { CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile } : {}) }
        }
    )
    const { app, page } = result
    await resizeMainWindow(app, 1200, 800)
    await waitForBufferText(page, A, 'Claude Code (mock)', 20_000)
    const discoveryPath = path.join(home, 'clim', 'control-api.json')
    await expect.poll(() => fs.existsSync(discoveryPath), { timeout: 15_000 }).toBe(true)
    const discovery = JSON.parse(fs.readFileSync(discoveryPath, 'utf8')) as { url: string; token: string }
    const res = await fetch(`${discovery.url}/v1/sessions/${A}/input`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't389', 'X-Caller-Session': LEAD },
        body: JSON.stringify({ text: '[Lead] status please' })
    })
    expect(res.status).toBe(200)
    await waitForBufferText(page, A, 'Echo: [Lead] status please', 15_000)
    return { app, page, home }
}

/**
 * The notice says `words` and its first button is `button`. When the build has no notice (origin/main) the soft checks
 * fail and `fallback` turns the filter off the old way, so the run reaches its later cases.
 */
async function pressNotice(chat: Locator, words: RegExp, button: 'Show' | 'Show all', fallback: () => Promise<void>): Promise<void> {
    const notice = chat.getByTestId('chat-filtered-out')
    await expect.soft(notice).toBeVisible({ timeout: 5000 })
    if ((await notice.count()) === 0) return fallback()
    await expect.soft(notice).toContainText(words)
    const show = notice.getByTestId('chat-filtered-out-show')
    await expect.soft(show).toHaveText(button)
    await show.click()
    await expect(notice).toHaveCount(0)
}

test('T389 7eb79e75: a chat whose filters hide every turn says so, and turns them off', async () => {
    test.setTimeout(240_000)
    const { page } = await setUp(false)
    await page.getByText('T389 A', { exact: true }).first().click()
    if ((await page.getByTestId('view-toggle').getAttribute('data-mode')) !== 'chat') await page.getByTestId('view-toggle-chat').click()
    const chat = chatOf(page)
    await expect(chat.getByTestId('chat-composer')).toBeVisible({ timeout: 15_000 })
    await expect(leadBubble(chat)).toHaveCount(1, { timeout: 15_000 })
    const agents = chat.getByTestId('chat-hide-agents')
    const mine = chat.getByTestId('chat-only-mine')
    const lastTurn = chat.locator('[data-testid="chat-turn"]').last()

    // Agents hidden: the pane is not blank
    await agents.click()
    await expect(agents).toHaveAttribute('aria-pressed', 'true')
    await expect(leadBubble(chat)).toHaveCount(0)
    await shot(page, 'agents')
    await expect.soft(chat.getByTestId('chat-filtered-out')).toHaveAttribute('data-on', 'agents')
    await pressNotice(chat, /^2 turns hidden — what other sessions sent/, 'Show', () => agents.click())
    await expect(agents).toHaveAttribute('aria-pressed', 'false')
    await expect(leadBubble(chat)).toHaveCount(1)
    await expect(lastTurn).toBeInViewport()
    expect(await page.evaluate(() => localStorage.getItem('chat-hide-agents-all'))).toBe('false')

    // Mine, and nothing here is the person's
    await mine.click()
    await expect(mine).toHaveAttribute('aria-pressed', 'true')
    await shot(page, 'mine')
    await pressNotice(chat, /Only your messages are shown — none of these 2 turns is yours\./, 'Show all', () => mine.click())
    await expect(mine).toHaveAttribute('aria-pressed', 'false')
    await expect(leadBubble(chat)).toHaveCount(1)

    // Mine and Agents: neither alone brings a turn back — Show all turns both off
    await mine.click()
    await agents.click()
    await expect.soft(chat.getByTestId('chat-filtered-out')).toHaveAttribute('data-on', 'mine agents')
    await shot(page, 'mine-agents')
    await pressNotice(chat, /Only your messages are shown, and what other sessions sent is hidden/, 'Show all', async () => { await mine.click(); await agents.click() })
    await expect(mine).toHaveAttribute('aria-pressed', 'false')
    await expect(agents).toHaveAttribute('aria-pressed', 'false')
    await expect(leadBubble(chat)).toHaveCount(1)

    // Settings › Chat «Messages from other sessions: Hide», with Agents still on from before: no chip to press here
    await agents.click()
    await expect(agents).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.press('Meta+Comma')
    await page.getByTestId('settings-category-chat').click()
    await page.getByTestId('chat-setting-other-sessions').scrollIntoViewIfNeeded()
    await page.getByTestId('chat-setting-other-sessions-hide').click()
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(chat.getByTestId('chat-composer')).toBeVisible()
    await expect(agents).toHaveCount(0)
    const notice = chat.getByTestId('chat-filtered-out')
    await expect.soft(notice).toHaveAttribute('data-on', 'agents settings', { timeout: 5000 })
    await expect.soft(notice.getByTestId('chat-filtered-out-settings')).toHaveText('Settings › Chat › Other sessions & API is set to Hide.')
    // Agents off would show nothing while the Settings choice hides the same turns: no Show, only Open Settings
    await expect(notice.getByTestId('chat-filtered-out-show')).toHaveCount(0)
    await shot(page, 'settings-agents')
    if ((await notice.count()) > 0) {
        await notice.getByTestId('chat-filtered-out-settings-open').click()
    } else {
        await page.keyboard.press('Meta+Comma')
        await page.getByTestId('settings-category-chat').click()
    }
    // Open Settings: Settings, on Chat — Dim there; Agents, still on from before, is what hides them now
    const dim = page.getByTestId('chat-setting-other-sessions-dim')
    await expect(dim).toBeVisible({ timeout: 5000 })
    await expect(page.getByTestId('chat-setting-other-sessions-hide')).toHaveAttribute('aria-checked', 'true')
    await dim.click()
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(agents).toHaveAttribute('aria-pressed', 'true', { timeout: 5000 })
    await expect.soft(notice).toHaveAttribute('data-on', 'agents', { timeout: 5000 })
    await shot(page, 'settings-then-agents')
    await pressNotice(chat, /^2 turns hidden/, 'Show', () => agents.click())
    await expect(agents).toHaveAttribute('aria-pressed', 'false')
    await expect(leadBubble(chat)).toHaveCount(1, { timeout: 5000 })
    await expect(chat.getByTestId('chat-filtered-out')).toHaveCount(0)
})

async function openPhone(app: ElectronApplication, url: string): Promise<Page> {
    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow, session }, o) => {
        const jar = session.fromPartition(o.partition)
        jar.webRequest.onBeforeSendHeaders((details, callback) => {
            callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } })
        })
        const win = new BrowserWindow({ width: 390, height: 844, useContentSize: true, show: false, webPreferences: { partition: o.partition, backgroundThrottling: false } })
        void win.loadURL(o.url)
    }, { url, partition: 't389-owner', owner: OWNER })
    const phone = await opened
    await phone.waitForLoadState('domcontentloaded')
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await phone.reload()
    await phone.waitForLoadState('domcontentloaded')
    return phone
}

test('T389 7eb79e75 on the phone (390): the notice and Show, with a local reveal for Settings', async () => {
    test.setTimeout(240_000)
    const { app, page } = await setUp(true)
    const state = await page.evaluate(() => window.api.getPhoneState())
    const url = `http://127.0.0.1:${state.port}/?session=${A}&view=chat`
    const phone = await openPhone(app, url)
    const chat = phone.locator(`[data-testid="chat-view"][data-session-id="${A}"]`)
    await expect(leadBubble(chat)).toHaveCount(1, { timeout: 20_000 })
    const icon = chat.getByTestId('chat-hide-agents')
    await icon.click()
    await expect(icon).toHaveAttribute('aria-pressed', 'true')
    await expect(leadBubble(chat)).toHaveCount(0)
    await shot(phone, 'phone-agents')
    const notice = chat.getByTestId('chat-filtered-out')
    if ((await notice.count()) > 0) {
        const box = (await notice.boundingBox())!
        expect(box.x + box.width).toBeLessThanOrEqual(390)
    }
    // the old build's fallback: the icon may sit past the scrolled status row's edge on the phone, so a DOM click
    await pressNotice(chat, /^2 turns hidden/, 'Show', () => icon.evaluate((el) => (el as HTMLElement).click()))
    await expect(icon).toHaveAttribute('aria-pressed', 'false')
    await expect(leadBubble(chat)).toHaveCount(1)

    await page.keyboard.press('Meta+Comma')
    await page.getByTestId('settings-category-chat').click()
    await page.getByTestId('chat-setting-other-sessions').scrollIntoViewIfNeeded()
    await page.getByTestId('chat-setting-other-sessions-hide').click()
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await phone.reload()
    await expect(chat.getByTestId('chat-composer')).toBeVisible({ timeout: 20_000 })
    await expect(leadBubble(chat)).toHaveCount(0, { timeout: 10_000 })
    const line = chat.getByTestId('chat-hidden')
    await expect(line).toContainText('2 hidden', { timeout: 10_000 })
    await expect(notice).toHaveCount(0)
    await line.getByRole('button', { name: 'Show' }).click()
    await expect(leadBubble(chat)).toHaveCount(1)
    await line.getByRole('button', { name: 'Collapse' }).click()
    await expect(leadBubble(chat)).toHaveCount(0)
    await shot(phone, 'phone-settings')
})

test('T1899 a scripted rule updates an open Settings window, Chat and phone without reloading', async () => {
    test.setTimeout(55_000)
    const { page, app, home } = await setUp(true)
    const state = await page.evaluate(() => window.api.getPhoneState())
    const phone = await openPhone(app, `http://127.0.0.1:${state.port}/?session=${A}&view=chat`)
    await page.getByText('T389 A', { exact: true }).first().click()
    if ((await page.getByTestId('view-toggle').getAttribute('data-mode')) !== 'chat') await page.getByTestId('view-toggle-chat').click()
    const desktop = chatOf(page)
    const mobile = chatOf(phone)
    for (const chat of [desktop, mobile]) await expect(leadBubble(chat)).toBeVisible({ timeout: 15_000 })
    const { url, token } = JSON.parse(fs.readFileSync(path.join(home, 'clim', 'control-api.json'), 'utf8'))
    await page.keyboard.press('Meta+Comma')
    await page.getByTestId('settings-category-chat').click()
    await page.getByTestId('chat-setting-hook-hide').click()
    const add = await fetch(url + '/v1/hide-rules', {
        method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Status checks', match: 'contains', text: 'status please' })
    })
    expect(add.status).toBe(201)
    await expect(page.getByText('Status checks', { exact: true })).toBeVisible()
    await expect(page.getByTestId('chat-setting-hook-hide')).toHaveAttribute('aria-checked', 'true')
    for (const chat of [mobile, desktop]) {
        await expect(chat.getByTestId('chat-hidden')).toContainText('2 hidden', { timeout: 10_000 })
        await expect(leadBubble(chat)).toHaveCount(0)
    }
    await mobile.getByTestId('chat-hidden').getByRole('button', { name: 'Show' }).click()
    await expect(leadBubble(mobile)).toBeVisible()
    await expect(leadBubble(desktop)).toHaveCount(0)
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    const saved = await page.evaluate(() => window.api.getSettings())
    expect(saved.chat?.hideRules?.[0]).toMatchObject({ name: 'Status checks', match: 'contains', action: 'hide' })
    expect(saved.chat?.messageVisibility?.hook).toBe('hide')
})
