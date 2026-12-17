import { test, expect, type CDPSession, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, REPO_ROOT, resizeMainWindow, waitForBufferText, type LaunchResult } from './helpers'

/**
 * T518 — fb-1217 (W1 no_input_line): a send refused because the agent's input line is not on screen offers
 * «Open Terminal» beside the reason, on the Mac and on the phone (CDP 390, touch, owner header), and the words
 * go back to the box. The refusal is W1's main; here the send answers it (Mac: the IPC handler · phone: the route).
 * T518_SHOTS + T518_LABEL save captures before the checks.
 */

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const FIXTURES = path.join(REPO_ROOT, 'tests/terminal/fixtures/transcripts')
const OWNER = 'owner-t518@example.com'
const PORT = 47518
const LABEL = process.env.T518_LABEL ?? 'run'
const CLAUDE_ID = '00000000-0000-4000-8000-0000000c5181'
const CODEX_ID = '00000000-0000-4000-8000-0000000c5182'

let ctx: LaunchResult | null = null
let home: string | null = null
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    if (home) fs.rmSync(home, { recursive: true, force: true })
    home = null
})

async function shot(page: Page, name: string): Promise<void> {
    const dir = process.env.T518_SHOTS
    if (!dir) return
    fs.mkdirSync(dir, { recursive: true })
    await page.waitForTimeout(300)
    await page.screenshot({ path: path.join(dir, `${name}-${LABEL}.png`) })
}

async function launch(): Promise<LaunchResult> {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 't518-'))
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
        [{ id: 'w-t518', name: 'T518', path: project, sessions: [
            { id: 't518-claude', name: 'T518 Claude', cliSessionId: CLAUDE_ID, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript} --work-ms 3000` },
            { id: 't518-codex', name: 'T518 Codex', cliSessionId: CODEX_ID, cliToolName: 'codex', cliCommand: `node ${MOCK} --agent codex --transcript ${rollout} --work-ms 3000` }
        ] }],
        {
            settings: { phone: { enabled: true, port: PORT } },
            env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: codexDir, CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile }
        }
    )
    await resizeMainWindow(ctx.app, 1280, 800)
    await waitForBufferText(ctx.page, 't518-claude', 'Claude Code (mock)', 20_000)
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
    }, { url, partition: 't518-phone', owner: OWNER })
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

const REFUSAL = {
    status: 'rejected',
    reason: 'no_input_line',
    message: "Claude Code is in front but its input line is not on screen. Open the Terminal to see what it shows; your message stays here."
}

test('T518 Mac: a refusal for a missing input line offers Open Terminal, and the words stay', async () => {
    test.setTimeout(120_000)
    const { app, page } = await launch()
    await page.getByText('T518 Claude', { exact: true }).first().click()
    await page.getByTestId('view-toggle-chat').click()
    const chat = page.locator('[data-testid="chat-view"][data-session-id="t518-claude"]').first()
    const composer = chat.getByTestId('chat-composer')
    await expect(composer).toBeVisible({ timeout: 15_000 })
    await app.evaluate(({ ipcMain }, refusal) => {
        ipcMain.removeHandler('chat-send')
        ipcMain.handle('chat-send', () => refusal)
    }, REFUSAL)
    await composer.fill('words to keep')
    await composer.press('Enter')
    const note = chat.getByTestId('chat-composer-note')
    await expect(note).toContainText('Open the Terminal', { timeout: 5000 })
    await expect(composer).toHaveValue('words to keep')
    await shot(page, 't518-mac-refused')
    const open = chat.getByTestId('chat-composer-open-terminal')
    await expect(open).toBeVisible()
    await open.click()
    await expect(page.getByTestId('view-toggle-terminal').first()).toHaveAttribute('aria-pressed', 'true', { timeout: 5000 })
    expect(ctx!.pageErrors).toEqual([])
})

test('T518 phone: the same refusal offers Open Terminal on the phone', async () => {
    test.setTimeout(120_000)
    const { app, page } = await launch()
    const state = await page.evaluate(() => window.api.getPhoneState())
    const { phone, cdp } = await openPhone(app, `http://127.0.0.1:${state.port}/?session=t518-claude&view=chat`)
    await phone.route('**/chat/t518-claude/send', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(REFUSAL) }))
    const composer = phone.getByTestId('chat-composer')
    await expect(composer).toBeVisible({ timeout: 20_000 })
    await composer.fill('words to keep')
    await tap(cdp, phone, 'chat-send')
    await expect(phone.getByTestId('chat-composer-note')).toContainText('Open the Terminal', { timeout: 5000 })
    await expect(composer).toHaveValue('words to keep')
    await shot(phone, 't518-phone-refused')
    const box = await phone.getByTestId('chat-composer-open-terminal').boundingBox()
    expect(box && box.x >= 0 && box.x + box.width <= 390).toBe(true)
    await tap(cdp, phone, 'chat-composer-open-terminal')
    await expect(phone.getByTestId('phone-lens-terminal')).toHaveAttribute('aria-pressed', 'true', { timeout: 5000 })
    await expect(phone.getByTestId('phone-terminal')).toBeVisible()
})
