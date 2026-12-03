import { test, expect, type CDPSession, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult, REPO_ROOT, resizeMainWindow, termText, writeToTerminal } from './helpers'
import { dropletFor, nextSeen } from '../../src/renderer/src/phone/droplets'
import type { PhoneSession } from '../../src/shared/phone'

/**
 * T210 — phone ↔ Mac parity, round 2 (phone-parity-1128, 61f92f7c 「맥북 데스크톱에서 되는거 웹에서도 다 되었으면」).
 * Four things the Mac did and the phone page did not:
 *
 *  - the red dot (3239a243): a Claude session whose last turn ended on an API error is `error` in the phone's list —
 *    a red dot and the agent's words (masked), from the phone's own status poller (the sidebar's setting stays off);
 *  - «Back to Chat»: a command only the terminal shows (`/config`) sent from the phone's Chat opens its Terminal with
 *    the Mac's bar on top, and Back to Chat returns;
 *  - Copy Session ID in the row's ⋯ menu (the Mac row's own Copy item) — the full id on the clipboard;
 *  - Settings › Chat «Collapse work» off on the Mac reaches the phone (`/me` `foldWork: false`).
 *
 * T210_SHOTS=<dir> + T210_LABEL save captures before the checks (the old build's «before»).
 */

const LABEL = process.env.T210_LABEL ?? 'after'
const OWNER = 'owner-t210@example.com'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const DROPPED_ID = 't210-dropped-4000-8000-000000000001'
const PEEK_ID = 't210-peek-000-4000-8000-000000000002'
const DROPPED = 'API Error: Connection dropped (ECONNRESET). A VPN, firewall, or security software can cause this. Check those or switch networks, then try again.'
const slug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')
const conversation = (n: number): string => `00000000-0000-4000-8000-0000000c210${n}`

test('T210 unit: a long turn that ended on an API error is a finished turn for the in-page droplet, as for the push', () => {
    const row = (state: PhoneSession['state']): PhoneSession => ({ id: 's1', name: 'Agent', workspaceId: 'w', workspaceName: 'W', agent: 'claude', state })
    // seen starting to work at 100 s (a first sight would have no start: -Infinity)
    const seen = nextSeen(new Map(), [row('working')], 100_000)
    expect(dropletFor(seen, [row('error')], null, 200_000)).toEqual({ sessionId: 's1', name: 'Agent', kind: 'finished' })
    expect(dropletFor(seen, [row('idle')], null, 200_000)).toEqual({ sessionId: 's1', name: 'Agent', kind: 'finished' })
    // a short turn is not news, whatever it ended on
    expect(dropletFor(seen, [row('error')], null, 130_000)).toBeNull()
})

let result: LaunchResult | null = null
const tempDirs: string[] = []
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

async function shot(page: Page, name: string): Promise<void> {
    const dir = process.env.T210_SHOTS
    if (!dir) return
    fs.mkdirSync(dir, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(dir, `${LABEL}-${name}.png`) })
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
    }, { url, partition: 't210-phone', owner: OWNER })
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

test('T210 app: the red dot, Back to Chat, Copy Session ID and «Collapse work» reach the phone', async () => {
    test.setTimeout(180_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t210-'))
    tempDirs.push(home)
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const transcripts = path.join(claudeDir, 'projects', slug(project))
    fs.mkdirSync(transcripts, { recursive: true })
    // what Claude Code 2.1.330 writes when the connection drops (the shape T164 uses; words synthetic)
    const record = (uuid: string, parentUuid: string | null, type: 'user' | 'assistant', text: string, at: string, extra: Record<string, unknown> = {}): string =>
        JSON.stringify({ type, uuid, parentUuid, timestamp: at, message: { role: type, model: type === 'assistant' ? '<synthetic>' : undefined, content: [{ type: 'text', text }] }, ...extra })
    const droppedFile = path.join(transcripts, `${conversation(1)}.jsonl`)
    fs.writeFileSync(droppedFile, [
        record('u1', null, 'user', 'Plan the review', '2026-11-28T09:14:00.000Z'),
        record('e1', 'u1', 'assistant', DROPPED, '2026-11-28T09:14:05.000Z', { apiError: 'connection_failed', error: 'server_error', isApiErrorMessage: true })
    ].join('\n') + '\n')
    const peekFile = path.join(transcripts, `${conversation(2)}.jsonl`)
    fs.writeFileSync(peekFile, '')
    const statusFile = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    result = await launchAppWithWorkspaces(
        [{
            id: 'ws-t210',
            name: 'T210 project',
            path: project,
            sessions: [
                { id: DROPPED_ID, name: 'T210 Dropped', cliSessionId: conversation(1), cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${droppedFile} --continue` },
                { id: PEEK_ID, name: 'T210 Peek', cliSessionId: conversation(2), cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${peekFile}` }
            ]
        }],
        {
            // the sidebar's own status dots stay off: the phone's poller is its own
            settings: { phone: { enabled: true, port: 0 }, showHomeWorkspace: false, chat: { foldWork: false, otherSessionMessages: 'hide' } },
            env: { CLAUDE_CONFIG_DIR: claudeDir, CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile, CLIMANAGER_HOME: path.join(home, 'climanager') }
        }
    )
    const { app, page } = result
    await resizeMainWindow(app, 1280, 800)
    await expect.poll(() => page.evaluate(() => window.api.getPhoneState().then((s) => s.running)), { timeout: 15_000 }).toBe(true)
    const port = (await page.evaluate(() => window.api.getPhoneState())).port
    // both mocks up (the app resumes them at start; the red dot needs the agent in front)
    await expect.poll(async () => (await termText(page, DROPPED_ID)).includes('Claude Code (mock)'), { timeout: 30_000 }).toBe(true)
    await expect.poll(async () => (await termText(page, PEEK_ID)).includes('Claude Code (mock)'), { timeout: 30_000 }).toBe(true)

    const { phone, cdp } = await openPhone(app, `http://127.0.0.1:${port}/`)
    const row = (id: string) => `[data-testid="phone-session-row"][data-session-id="${id}"]`
    await expect(phone.locator(row(PEEK_ID))).toBeVisible({ timeout: 15_000 })
    await shot(phone, 'list-390')

    // --- «Collapse work» off on the Mac: /me says so (an older Mac sends nothing — the default, on) ----------
    const me = await phone.evaluate(async () => (await fetch('/api/phone/me')).json())
    expect.soft(me.foldWork).toBe(false)
    // fb-1128 efa3932b r2: Settings › Chat «Messages from other sessions» Hide reaches the phone the same way
    expect.soft(me.otherSessionMessages).toBe('hide')

    // --- the red dot ------------------------------------------------------------------------------------
    const dropped = phone.locator(row(DROPPED_ID))
    await expect.soft(dropped).toHaveAttribute('data-state', 'error', { timeout: 15_000 })
    await expect.soft(dropped.locator('.phone-dot')).toHaveClass(/phone-dot-error/)
    expect.soft(await dropped.locator('.phone-dot').evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(239, 68, 68)')
    await expect.soft(dropped.getByTestId('phone-row-error')).toContainText('Connection dropped (ECONNRESET)')
    await expect.soft(dropped).toContainText('Turn failed')
    // and the list response itself carries the state and the words
    const listed = await phone.evaluate(async (id) => ((await (await fetch('/api/phone/sessions')).json()) as { sessions: PhoneSession[] }).sessions.find((s) => s.id === id), DROPPED_ID)
    expect.soft(listed?.state).toBe('error')
    expect.soft(listed?.error).toContain('Connection dropped (ECONNRESET)')
    // the other agent's last turn did not fail
    await expect.soft(phone.locator(row(PEEK_ID))).toHaveAttribute('data-state', 'idle')

    // --- Copy Session ID in the row's ⋯ ------------------------------------------------------------------
    const clipboardBefore = await app.evaluate(({ clipboard }) => clipboard.readText())
    try {
        await app.evaluate(({ clipboard }) => clipboard.writeText('t210-before'))
        await tap(cdp, phone, `[data-testid="phone-row-more"][data-session-id="${PEEK_ID}"]`)
        const menu = phone.locator(`[data-testid="phone-row-menu"][data-session-id="${PEEK_ID}"]`)
        await expect(menu.getByRole('menuitem')).toHaveText(['Rename', 'Pin to Top', 'Copy Session ID', 'Memo', 'End session'])
        await shot(phone, 'menu-390')
        await tap(cdp, phone, '[data-testid="phone-row-menu-copy-id"]')
        await expect.soft(phone.getByTestId('phone-row-menu-copy-id')).toHaveText('Copied')
        await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText()), { timeout: 5_000 }).toBe(PEEK_ID)
        // it closes by itself
        await expect(menu).toHaveCount(0, { timeout: 5_000 })
    } finally {
        await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), clipboardBefore)
    }

    // --- Back to Chat after a command only the terminal shows --------------------------------------------
    await tap(cdp, phone, row(PEEK_ID))
    const composer = phone.getByTestId('chat-composer')
    await expect(composer).toBeVisible({ timeout: 15_000 })
    await composer.fill('/config')
    await tap(cdp, phone, '[data-testid="chat-send"]')
    await expect.poll(async () => (await termText(page, PEEK_ID)).includes('PANEL: /config'), { timeout: 15_000 }).toBe(true)
    await expect(phone.getByTestId('phone-session')).toHaveAttribute('data-lens', 'terminal', { timeout: 10_000 })
    const bar = phone.getByTestId('chat-peek-bar')
    await expect(bar).toBeVisible()
    await expect(bar).toContainText('/config')
    const barBox = (await bar.boundingBox())!
    expect(barBox.x).toBeGreaterThanOrEqual(0)
    expect(barBox.x + barBox.width).toBeLessThanOrEqual(390)
    await shot(phone, 'peek-390')
    await tap(cdp, phone, '[data-testid="chat-peek-back"]')
    await expect(phone.getByTestId('phone-session')).toHaveAttribute('data-lens', 'chat')
    await expect(bar).toHaveCount(0)
    // Keep Terminal: the bar goes, the terminal stays (the mock's panel closed first, as Esc in the terminal does)
    await writeToTerminal(page, PEEK_ID, '\x1b')
    await page.waitForTimeout(800)
    await composer.fill('/config')
    await tap(cdp, phone, '[data-testid="chat-send"]')
    await expect(bar).toBeVisible({ timeout: 10_000 })
    await tap(cdp, phone, '[data-testid="chat-peek-keep"]')
    await expect(bar).toHaveCount(0)
    await expect(phone.getByTestId('phone-session')).toHaveAttribute('data-lens', 'terminal')
})
