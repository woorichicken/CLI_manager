import { test, expect, type CDPSession, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, REPO_ROOT, resizeMainWindow, waitForBufferText, type LaunchResult } from './helpers'

/**
 * T516 — fb-1217 41a072b9 (W3): the note «<Agent> is working — it gets this when the turn ends.» over the box goes
 * once the queued message has gone and the agent rests; a note that says something went wrong stays. Claude on the
 * Mac, Codex on the phone (CDP 390, touch, owner header) — the same Composer draws both.
 * T516_SHOTS + T516_LABEL save captures before the checks.
 */

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const FIXTURES = path.join(REPO_ROOT, 'tests/terminal/fixtures/transcripts')
const OWNER = 'owner-t516@example.com'
const PORT = 47516
const LABEL = process.env.T516_LABEL ?? 'run'
const CLAUDE_ID = '00000000-0000-4000-8000-0000000c5161'
const CODEX_ID = '00000000-0000-4000-8000-0000000c5162'
const QUEUED = /is working — it gets this when the turn ends/

let ctx: LaunchResult | null = null
let home: string | null = null
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    if (home) fs.rmSync(home, { recursive: true, force: true })
    home = null
})

async function shot(page: Page, name: string): Promise<void> {
    const dir = process.env.T516_SHOTS
    if (!dir) return
    fs.mkdirSync(dir, { recursive: true })
    await page.waitForTimeout(300)
    await page.screenshot({ path: path.join(dir, `${name}-${LABEL}.png`) })
}

async function launch(): Promise<LaunchResult> {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 't516-'))
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const codexDir = path.join(home, 'codex')
    const transcript = path.join(claudeDir, 'projects', project.replace(/[^A-Za-z0-9]/g, '-'), `${CLAUDE_ID}.jsonl`)
    const rollout = path.join(codexDir, 'sessions', '2026', '12', '17', `rollout-2026-12-17T10-00-00-${CODEX_ID}.jsonl`)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.mkdirSync(path.dirname(rollout), { recursive: true })
    fs.copyFileSync(path.join(FIXTURES, 'claude/tools.jsonl'), transcript)
    fs.copyFileSync(path.join(FIXTURES, 'codex/rollout-2026-11-03T10-00-00-00000000-0000-4000-8000-0000000000c1.jsonl'), rollout)
    const statusFile = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w-t516', name: 'T516', path: project, sessions: [
            { id: 't516-claude', name: 'T516 Claude', cliSessionId: CLAUDE_ID, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript} --work-ms 3000` },
            { id: 't516-codex', name: 'T516 Codex', cliSessionId: CODEX_ID, cliToolName: 'codex', cliCommand: `node ${MOCK} --agent codex --transcript ${rollout} --work-ms 3000` }
        ] }],
        {
            settings: { phone: { enabled: true, port: PORT } },
            env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: codexDir, CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile }
        }
    )
    await resizeMainWindow(ctx.app, 1280, 800)
    await waitForBufferText(ctx.page, 't516-claude', 'Claude Code (mock)', 20_000)
    return ctx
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
    }, { url, partition: 't516-phone', owner: OWNER })
    const phone = await opened
    await phone.waitForLoadState('domcontentloaded')
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await phone.reload()
    await phone.waitForLoadState('domcontentloaded')
    return { phone, cdp }
}

async function tap(cdp: CDPSession, page: Page, testId: string): Promise<void> {
    const box = await page.getByTestId(testId).boundingBox()
    expect(box, testId).not.toBeNull()
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 }] })
    await page.waitForTimeout(60)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

test('T516 Mac (Claude): the queued note goes once the queued message went and the agent rests; an error note stays', async () => {
    test.setTimeout(150_000)
    const { app, page } = await launch()
    await page.getByText('T516 Claude', { exact: true }).first().click()
    await page.getByTestId('view-toggle-chat').click()
    const chat = page.locator('[data-testid="chat-view"][data-session-id="t516-claude"]').first()
    const composer = chat.getByTestId('chat-composer')
    await expect(composer).toBeVisible({ timeout: 15_000 })
    await composer.fill('first turn')
    await composer.press('Enter')
    await expect(chat.getByTestId('chat-working')).toBeVisible({ timeout: 10_000 })
    await composer.fill('waits its turn')
    await composer.press('Enter')
    const note = chat.getByTestId('chat-composer-note')
    await expect(note).toHaveText(QUEUED, { timeout: 5000 })
    await waitForBufferText(page, 't516-claude', 'ANSWER[2]: waits its turn', 20_000)
    await expect(chat.getByTestId('chat-working')).toHaveCount(0, { timeout: 15_000 })
    await page.waitForTimeout(1500)
    await shot(page, 't516-mac-after-queue')
    await expect(note).toHaveCount(0)

    await app.evaluate(({ ipcMain }) => {
        ipcMain.removeHandler('chat-send')
        ipcMain.handle('chat-send', () => ({ status: 'rejected', reason: 'not_running', message: 'T516 the agent is not running.' }))
    })
    await composer.fill('refused')
    await composer.press('Enter')
    await expect(note).toContainText('T516 the agent is not running.', { timeout: 5000 })
    await page.waitForTimeout(3000)
    await expect(note).toContainText('T516 the agent is not running.')
    expect(ctx!.pageErrors).toEqual([])
})

test('T516 phone (Codex): the queued note goes once the queued message went and the agent rests', async () => {
    test.setTimeout(150_000)
    const { app, page } = await launch()
    await waitForBufferText(page, 't516-codex', 'Codex', 20_000)
    const state = await page.evaluate(() => window.api.getPhoneState())
    const { phone, cdp } = await openPhone(app, `http://127.0.0.1:${state.port}/?session=t516-codex&view=chat`)
    const composer = phone.getByTestId('chat-composer')
    await expect(composer).toBeVisible({ timeout: 20_000 })
    await composer.fill('first turn')
    await tap(cdp, phone, 'chat-send')
    await expect(phone.getByTestId('chat-working')).toBeVisible({ timeout: 10_000 })
    await composer.fill('waits its turn')
    await tap(cdp, phone, 'chat-send')
    const note = phone.getByTestId('chat-composer-note')
    await expect(note).toHaveText(QUEUED, { timeout: 5000 })
    await waitForBufferText(page, 't516-codex', 'ANSWER[2]: waits its turn', 20_000)
    await expect(phone.getByTestId('chat-working')).toHaveCount(0, { timeout: 15_000 })
    await phone.waitForTimeout(2000)
    await shot(phone, 't516-phone-after-queue')
    await expect(note).toHaveCount(0)
})
