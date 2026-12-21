import { test, expect, type CDPSession, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, REPO_ROOT, resizeMainWindow, termText, waitForBufferText, type LaunchResult } from './helpers'

/**
 * T517 — fb-1217 (W3): a queued message that waits because the terminal's input line has text says so in the Chat,
 * on the Mac and on the phone (CDP 390, touch, owner header); the words in the terminal stay, and clearing them
 * there lets the message go. T517_SHOTS + T517_LABEL save captures before the checks.
 */

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const FIXTURES = path.join(REPO_ROOT, 'tests/terminal/fixtures/transcripts')
const OWNER = 'owner-t517@example.com'
const PORT = 47517
const LABEL = process.env.T517_LABEL ?? 'run'
const CLAUDE_ID = '00000000-0000-4000-8000-0000000c5171'
const CODEX_ID = '00000000-0000-4000-8000-0000000c5172'

let ctx: LaunchResult | null = null
let home: string | null = null
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    if (home) fs.rmSync(home, { recursive: true, force: true })
    home = null
})

async function shot(page: Page, name: string): Promise<void> {
    const dir = process.env.T517_SHOTS
    if (!dir) return
    fs.mkdirSync(dir, { recursive: true })
    await page.waitForTimeout(300)
    await page.screenshot({ path: path.join(dir, `${name}-${LABEL}.png`) })
}

async function launch(): Promise<LaunchResult> {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 't517-'))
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
        [{ id: 'w-t517', name: 'T517', path: project, sessions: [
            { id: 't517-claude', name: 'T517 Claude', cliSessionId: CLAUDE_ID, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript} --work-ms 3000` },
            { id: 't517-codex', name: 'T517 Codex', cliSessionId: CODEX_ID, cliToolName: 'codex', cliCommand: `node ${MOCK} --agent codex --transcript ${rollout} --work-ms 3000` }
        ] }],
        {
            settings: { phone: { enabled: true, port: PORT } },
            env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: codexDir, CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile }
        }
    )
    await resizeMainWindow(ctx.app, 1280, 800)
    await waitForBufferText(ctx.page, 't517-claude', 'Claude Code (mock)', 20_000)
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
    }, { url, partition: 't517-phone', owner: OWNER })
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

const HELD = /terminal's input line has text/

async function queueBehindDraft(page: Page, chat: ReturnType<Page['locator']> | Page, send: (text: string) => Promise<void>): Promise<void> {
    await send('first turn')
    await expect(chat.getByTestId('chat-working')).toBeVisible({ timeout: 10_000 })
    await send('waits its turn')
    await expect(chat.getByTestId('chat-queued-item')).toHaveCount(1, { timeout: 5000 })
    await page.evaluate(() => window.api.writeTerminal('t517-claude', 'my own draft'))
    await waitForBufferText(page, 't517-claude', 'ANSWER[1]: first turn', 20_000)
    await expect(chat.getByTestId('chat-working')).toHaveCount(0, { timeout: 15_000 })
}

test('T517 Mac: a message held back by the terminal input says why; the draft stays; clearing it lets it go', async () => {
    test.setTimeout(150_000)
    const { page } = await launch()
    await page.getByText('T517 Claude', { exact: true }).first().click()
    await page.getByTestId('view-toggle-chat').click()
    const chat = page.locator('[data-testid="chat-view"][data-session-id="t517-claude"]').first()
    const composer = chat.getByTestId('chat-composer')
    await expect(composer).toBeVisible({ timeout: 15_000 })
    await queueBehindDraft(page, chat, async (text) => {
        await composer.fill(text)
        await composer.press('Enter')
    })
    const held = chat.getByTestId('chat-queued-held')
    await expect.soft(held).toHaveText(HELD, { timeout: 8000 })
    await expect.soft(held).toHaveAttribute('data-reason', 'input_busy')
    await expect(chat.getByTestId('chat-composer-note')).toHaveCount(0)
    await shot(page, 't517-mac-held')
    await expect(chat.getByTestId('chat-queued-item')).toHaveCount(1)
    expect(await termText(page, 't517-claude')).toContain('my own draft')
    expect(await termText(page, 't517-claude')).not.toContain('ANSWER[2]')
    await page.evaluate(() => window.api.writeTerminal('t517-claude', '\u0015'))
    await waitForBufferText(page, 't517-claude', 'ANSWER[2]: waits its turn', 20_000)
    await expect(held).toHaveCount(0, { timeout: 8000 })
    expect(ctx!.pageErrors).toEqual([])
})

test('T517 phone: the same reason shows on the phone', async () => {
    test.setTimeout(150_000)
    const { app, page } = await launch()
    const state = await page.evaluate(() => window.api.getPhoneState())
    const { phone, cdp } = await openPhone(app, `http://127.0.0.1:${state.port}/?session=t517-claude&view=chat`)
    const composer = phone.getByTestId('chat-composer')
    await expect(composer).toBeVisible({ timeout: 20_000 })
    await queueBehindDraft(page, phone, async (text) => {
        await composer.fill(text)
        await tap(cdp, phone, 'chat-send')
    })
    const held = phone.getByTestId('chat-queued-held')
    await expect.soft(held).toHaveText(HELD, { timeout: 8000 })
    await expect(phone.getByTestId('chat-composer-note')).toHaveCount(0)
    await shot(phone, 't517-phone-held')
    const box = await held.boundingBox()
    expect(box && box.x >= 0 && box.x + box.width <= 390).toBe(true)
    expect(await termText(page, 't517-claude')).toContain('my own draft')
    await page.evaluate(() => window.api.writeTerminal('t517-claude', '\u0015'))
    await waitForBufferText(page, 't517-claude', 'ANSWER[2]: waits its turn', 20_000)
    await expect(held).toHaveCount(0, { timeout: 8000 })
})
