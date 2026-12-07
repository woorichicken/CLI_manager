import { test, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, resizeMainWindow, waitForBufferText } from './helpers'

/**
 * T327 — 2b12a31d on the phone: «Agents» is one choice on the phone too (its own storage, the same rule as the Mac).
 *
 * A touch phone (390×844, scale 3, let in as `tailscale serve`'s owner) on two chat-mock sessions the lead wrote into.
 * The icon pressed in A is pressed in B, whose chat hides the lead's message too; off in B is off in A. Judged in the
 * phone's DOM and its localStorage. On origin/main the choice is per session, so B opens off and the test fails there.
 * T327_SHOTS=<folder> keeps `<T327_LABEL or after>-*.png` (390) there before the checks.
 */

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const LABEL = process.env.T327_LABEL ?? 'after'
const slug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')
const conv = (n: number): string => `00000000-0000-4000-8000-0000000d327${n}`
const A = 't327-a'
const B = 't327-b'
const LEAD = 't327-lead'
const OWNER = 'owner-t327@example.com'
const PHONE_PORT = 47327

let result: LaunchResult | null = null
const dirs: string[] = []
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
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
    }, { url, partition: 't327-owner', owner: OWNER })
    const phone = await opened
    await phone.waitForLoadState('domcontentloaded')
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await phone.reload()
    await phone.waitForLoadState('domcontentloaded')
    return phone
}

async function shot(phone: Page, name: string): Promise<void> {
    const dir = process.env.T327_SHOTS
    if (!dir) return
    fs.mkdirSync(dir, { recursive: true })
    await phone.waitForTimeout(400)
    await phone.screenshot({ path: path.join(dir, `${LABEL}-${name}.png`) })
}

const phoneChat = (phone: Page, id: string): Locator => phone.locator(`[data-testid="chat-view"][data-session-id="${id}"]`)
const leadBubble = (chat: Locator): Locator => chat.locator('[data-testid="chat-turn"][data-role="user"]').filter({ hasText: '[Lead] phone check' })

test('T327 2b12a31d on the phone: the «Agents» icon pressed in one session is pressed in every session', async () => {
    test.setTimeout(240_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t327-'))
    dirs.push(home)
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const transcripts = [1, 2].map((n) => path.join(claudeDir, 'projects', slug(project), `${conv(n)}.jsonl`))
    fs.mkdirSync(path.dirname(transcripts[0]), { recursive: true })
    for (const file of transcripts) fs.writeFileSync(file, '')
    const statusFile = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    result = await launchAppWithWorkspaces(
        [{ id: 'w-t327', name: 'T327 project', path: project, sessions: [
            { id: A, name: 'T327 A', cliSessionId: conv(1), cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcripts[0]} --work-ms 200` },
            { id: B, name: 'T327 B', cliSessionId: conv(2), cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcripts[1]} --work-ms 200` },
            { id: LEAD, name: 'T327 Lead' }
        ] }],
        {
            settings: { phone: { enabled: true, port: PHONE_PORT }, controlApi: { enabled: true, port: 0 } },
            env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim'), CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile }
        }
    )
    const { app, page } = result
    await resizeMainWindow(app, 1280, 800)
    await waitForBufferText(page, A, 'Claude Code (mock)', 20_000)
    await waitForBufferText(page, B, 'Claude Code (mock)', 20_000)
    const discoveryPath = path.join(home, 'clim', 'control-api.json')
    await expect.poll(() => fs.existsSync(discoveryPath), { timeout: 15_000 }).toBe(true)
    const discovery = JSON.parse(fs.readFileSync(discoveryPath, 'utf8')) as { url: string; token: string }
    for (const id of [A, B]) {
        const res = await fetch(`${discovery.url}/v1/sessions/${id}/input`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't327', 'X-Caller-Session': LEAD },
            body: JSON.stringify({ text: '[Lead] phone check' })
        })
        expect(res.status).toBe(200)
        await waitForBufferText(page, id, 'Echo: [Lead] phone check', 15_000)
    }

    const state = await page.evaluate(() => window.api.getPhoneState())
    const base = `http://127.0.0.1:${state.port}`
    const phone = await openPhone(app, `${base}/?session=${A}&view=chat`)
    const chatA = phoneChat(phone, A)
    await expect(leadBubble(chatA)).toHaveCount(1, { timeout: 20_000 })
    const iconA = chatA.getByTestId('chat-hide-agents')
    await expect(iconA).toHaveAttribute('aria-pressed', 'false', { timeout: 10_000 })
    await iconA.click()
    await expect(iconA).toHaveAttribute('aria-pressed', 'true')
    await expect(leadBubble(chatA)).toHaveCount(0)
    expect.soft(await phone.evaluate(() => localStorage.getItem('chat-hide-agents-all'))).toBe('true')

    // B: on already, its lead message hidden
    await phone.goto(`${base}/?session=${B}&view=chat`)
    const chatB = phoneChat(phone, B)
    const iconB = chatB.getByTestId('chat-hide-agents')
    // the icon shows once the transcript is in — every turn there may be hidden
    await expect(iconB).toBeVisible({ timeout: 20_000 })
    await shot(phone, 'b-390')
    await expect(iconB).toHaveAttribute('aria-pressed', 'true', { timeout: 10_000 })
    await expect(leadBubble(chatB)).toHaveCount(0)
    const box = (await iconB.boundingBox())!
    expect(box.x + box.width).toBeLessThanOrEqual(390)

    // off in B: off in A
    await iconB.click()
    await expect(iconB).toHaveAttribute('aria-pressed', 'false')
    await expect(leadBubble(chatB)).toHaveCount(1)
    await phone.goto(`${base}/?session=${A}&view=chat`)
    await expect(phoneChat(phone, A).getByTestId('chat-hide-agents')).toHaveAttribute('aria-pressed', 'false', { timeout: 20_000 })
    await expect(leadBubble(phoneChat(phone, A))).toHaveCount(1)
})
