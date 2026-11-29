import { test, expect, type CDPSession, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult, REPO_ROOT, resizeMainWindow, termText } from './helpers'

/**
 * T211 — fb-1128 #214 r2 on the phone (the same ChatView, `touch`): the phone page follows both of the people's
 * decisions of 11-29.
 *
 *  - f49af50a: Stop on the phone before Claude answered — the prompt comes back to the phone's message box (the phone
 *    transport carries the sent words to `draft-from-terminal`), and its turn is not in the chat;
 *  - efa3932b: a message another session sent through the Control API is «From <session>» and faded with the answer
 *    to it, as on the Mac.
 *
 * T211_SHOTS=<dir> + T211_LABEL save 390 captures before the checks.
 */

const LABEL = process.env.T211_LABEL ?? 'after'
const OWNER = 'owner-t211@example.com'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const FIXTURES = path.join(__dirname, 'fixtures/transcripts')
const WORKER = 't211-worker-4000-8000-000000000001'
const LEAD = 't211-lead-00-4000-8000-000000000002'
const CLAUDE_ID = '00000000-0000-4000-8000-00000000f211'
const PROMPT = 'good, then ship that one'
const slug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')

let result: LaunchResult | null = null
const tempDirs: string[] = []
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

async function shot(page: Page, name: string): Promise<void> {
    const dir = process.env.T211_SHOTS
    if (!dir) return
    fs.mkdirSync(dir, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(dir, `${LABEL}-${name}.png`) })
}

/** a 390×844 touch phone let in as `tailscale serve` lets the Mac's owner in (T210's way) */
async function openPhone(app: ElectronApplication, url: string): Promise<{ phone: Page; cdp: CDPSession }> {
    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow, session }, o) => {
        const jar = session.fromPartition(o.partition)
        jar.webRequest.onBeforeSendHeaders((details, callback) => {
            callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } })
        })
        const win = new BrowserWindow({ width: 390, height: 844, useContentSize: true, show: false, webPreferences: { partition: o.partition, backgroundThrottling: false } })
        void win.loadURL(o.url)
    }, { url, partition: 't211-phone', owner: OWNER })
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

test('T211 phone: Stop brings the prompt back to the phone box and hides its turn; another session\'s message is faded', async () => {
    test.setTimeout(180_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t211-'))
    tempDirs.push(home)
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const transcript = path.join(claudeDir, 'projects', slug(project), `${CLAUDE_ID}.jsonl`)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.copyFileSync(path.join(FIXTURES, 'claude/tools.jsonl'), transcript)
    const statusFile = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    result = await launchAppWithWorkspaces(
        [{
            id: 'ws-t211',
            name: 'T211 project',
            path: project,
            sessions: [
                { id: WORKER, name: 'T211 Worker', cliSessionId: CLAUDE_ID, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript} --restore-on-esc --quiet-stop --work-ms 6000` },
                { id: LEAD, name: 'T211 Event lead' }
            ]
        }],
        {
            settings: { phone: { enabled: true, port: 0 }, controlApi: { enabled: true, port: 0 }, showHomeWorkspace: false },
            env: { CLAUDE_CONFIG_DIR: claudeDir, CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile, CLIMANAGER_HOME: path.join(home, 'climanager'), CODEX_HOME: path.join(home, 'codex') }
        }
    )
    const { app, page } = result
    await resizeMainWindow(app, 1280, 800)
    await expect.poll(() => page.evaluate(() => window.api.getPhoneState().then((s) => s.running)), { timeout: 15_000 }).toBe(true)
    const port = (await page.evaluate(() => window.api.getPhoneState())).port
    await expect.poll(async () => (await termText(page, WORKER)).includes('Claude Code (mock)'), { timeout: 30_000 }).toBe(true)

    // the event lead sends one message through the Control API, and the agent answers it
    const discoveryPath = path.join(home, 'climanager', 'control-api.json')
    await expect.poll(() => fs.existsSync(discoveryPath), { timeout: 15_000 }).toBe(true)
    const discovery = JSON.parse(fs.readFileSync(discoveryPath, 'utf8')) as { url: string; token: string }
    const sent = await fetch(`${discovery.url}/v1/sessions/${WORKER}/input`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't211', 'X-Caller-Session': LEAD },
        body: JSON.stringify({ text: '[Event lead] status please' })
    })
    expect(sent.status).toBe(200)
    await expect.poll(async () => (await termText(page, WORKER)).includes('Echo: [Event lead] status please'), { timeout: 20_000 }).toBe(true)

    const { phone, cdp } = await openPhone(app, `http://127.0.0.1:${port}/`)
    const row = `[data-testid="phone-session-row"][data-session-id="${WORKER}"]`
    await expect(phone.locator(row)).toBeVisible({ timeout: 15_000 })
    await tap(cdp, phone, row)
    const composer = phone.getByTestId('chat-composer')
    await expect(composer).toBeVisible({ timeout: 15_000 })
    const userBubble = (words: string) => phone.locator('[data-testid="chat-turn"][data-role="user"]').filter({ hasText: words })
    const answerTo = (words: string) => phone.locator('[data-testid="chat-turn"][data-role="assistant"]').filter({ hasText: `Echo: ${words}` })

    // --- efa3932b: «From …», faded with its answer ------------------------------------------------------------
    await expect(userBubble('[Event lead] status please')).toHaveCount(1, { timeout: 15_000 })
    await expect(userBubble('[Event lead] status please').getByTestId('chat-api-mark')).toHaveText('From T211 Event lead')
    await expect(userBubble('[Event lead] status please')).toHaveAttribute('data-other-session', 'true')
    await expect(answerTo('[Event lead] status please')).toHaveAttribute('data-other-session', 'true')
    expect(await answerTo('[Event lead] status please').evaluate((el) => Number(getComputedStyle(el).opacity))).toBeLessThan(0.7)
    await answerTo('[Event lead] status please').scrollIntoViewIfNeeded()
    await shot(phone, 'api-message-390')

    // --- f49af50a: Stop on the phone before the answer ---------------------------------------------------------
    await composer.fill(PROMPT)
    await tap(cdp, phone, '[data-testid="chat-send"]')
    await expect.poll(async () => (await termText(page, WORKER)).includes(`ANSWER[2]: ${PROMPT}`), { timeout: 15_000 }).toBe(true)
    await expect(phone.getByTestId('chat-stop')).toBeVisible({ timeout: 10_000 })
    await tap(cdp, phone, '[data-testid="chat-stop"]')
    await expect.poll(async () => (await termText(page, WORKER)).includes('INTERRUPTED'), { timeout: 10_000 }).toBe(true)
    await expect(composer).toHaveValue(PROMPT, { timeout: 8000 })
    await expect(userBubble(PROMPT)).toHaveCount(0, { timeout: 5000 })
    await expect(phone.getByTestId('chat-returned-prompt')).toHaveCount(0)
    await shot(phone, 'after-stop-390')
    // the box fits the phone
    const box = (await composer.boundingBox())!
    expect(box.x + box.width).toBeLessThanOrEqual(390)
})
