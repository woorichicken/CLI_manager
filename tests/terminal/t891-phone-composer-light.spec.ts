import { test, expect, type CDPSession, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult, REPO_ROOT, resizeMainWindow, termText } from './helpers'

/**
 * T891 — fb-1223 87c5511b: on the phone's light look the Send button was a white arrow on nothing once words were typed.
 * A button's reset (`[type=button]`) weighs as much as one class and came later in the built CSS, so it took the blue
 * away; the Mac lost it too, where the arrow still showed on dark. A built app only: the order is the bundle's.
 *
 * T891_SHOTS=<dir> (+ T891_LABEL) saves captures before the checks.
 */

const LABEL = process.env.T891_LABEL ?? 'run'
const SHOTS = process.env.T891_SHOTS
const OWNER = 'owner-t891@example.com'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const AGENT = '89100000-0000-4000-8000-00000000a891'
const CONVERSATION = '00000000-0000-4000-8000-0000000a0891'

let result: LaunchResult | null = null
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
})

async function openPhone(app: ElectronApplication, url: string): Promise<{ phone: Page; cdp: CDPSession }> {
    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow, session }, o) => {
        const jar = session.fromPartition(o.partition)
        jar.webRequest.onBeforeSendHeaders((details, callback) => {
            callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } })
        })
        const win = new BrowserWindow({ width: 344, height: 746, useContentSize: true, show: false, webPreferences: { partition: o.partition, backgroundThrottling: false } })
        void win.loadURL(o.url)
    }, { url, partition: 't891-phone', owner: OWNER })
    const phone = await opened
    await phone.waitForLoadState('domcontentloaded')
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 344, height: 746, deviceScaleFactor: 2.625, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await phone.reload()
    await phone.waitForLoadState('domcontentloaded')
    return { phone, cdp }
}

/** The arrow's contrast (WCAG) against what is painted behind it: the button's own background over the card's, over the page. */
const sendButton = (page: Page): Promise<{ contrast: number; arrow: string; background: string }> =>
    page.evaluate(() => {
        const button = document.querySelector<HTMLElement>('[data-testid="chat-send"]')!
        const rgba = (text: string): number[] => { const n = text.match(/[\d.]+/g)!.map(Number); return [n[0], n[1], n[2], n[3] ?? 1] }
        const layers: number[][] = []
        for (let el: HTMLElement | null = button; el; el = el.parentElement) layers.push(rgba(getComputedStyle(el).backgroundColor))
        const behind = layers.reverse().reduce((under, [r, g, b, a]) => [r * a + under[0] * (1 - a), g * a + under[1] * (1 - a), b * a + under[2] * (1 - a)], [255, 255, 255])
        const light = (c: number[]): number => { const [r, g, b] = c.map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4 }); return 0.2126 * r + 0.7152 * g + 0.0722 * b }
        const arrow = getComputedStyle(button).color
        const [hi, lo] = [light(rgba(arrow).slice(0, 3)), light(behind)].sort((a, b) => b - a)
        return { contrast: (hi + 0.05) / (lo + 0.05), arrow, background: getComputedStyle(button).backgroundColor }
    })

test('T891 the Send button is seen once there are words to send: the phone in its light look, idle and while the agent works, and the Mac', async () => {
    test.setTimeout(150_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t891-'))
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const transcript = path.join(claudeDir, 'projects', project.replace(/[^A-Za-z0-9]/g, '-'), `${CONVERSATION}.jsonl`)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.writeFileSync(transcript, [['user', 'Plan the guard'], ['assistant', 'The parser needs a guard on empty input.']].map(([role, text], i) => JSON.stringify({ type: role, uuid: `u-${i}`, timestamp: new Date(Date.now() - 60_000 + i * 1000).toISOString(), sessionId: CONVERSATION, cwd: project, message: { role, content: role === 'user' ? text : [{ type: 'text', text }] } })).join('\n') + '\n')
    const statusFile = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    result = await launchAppWithWorkspaces(
        [{ id: 'ws-t891', name: 'T891 project', path: project, sessions: [{ id: AGENT, name: 'T891 agent', cliSessionId: CONVERSATION, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript} --work-ms 12000` }] }],
        { settings: { phone: { enabled: true, port: 0 }, showHomeWorkspace: false }, env: { CLAUDE_CONFIG_DIR: claudeDir, CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile, CLIMANAGER_HOME: path.join(home, 'climanager') } }
    )
    const { app, page } = result
    await resizeMainWindow(app, 1200, 800)
    await expect.poll(() => page.evaluate(() => window.api.getPhoneState().then((s) => s.running)), { timeout: 15_000 }).toBe(true)
    const port = (await page.evaluate(() => window.api.getPhoneState())).port
    await expect.poll(async () => (await termText(page, AGENT)).includes('Claude Code (mock)'), { timeout: 30_000 }).toBe(true)
    const { phone } = await openPhone(app, `http://127.0.0.1:${port}/?session=${AGENT}&view=chat`)
    const box = phone.getByTestId('chat-composer')
    await expect(box).toBeVisible({ timeout: 15_000 })
    const seen = async (where: string, at: Page): Promise<void> => {
        const button = await sendButton(at)
        expect.soft(button.contrast, `${where} ${JSON.stringify(button)}`).toBeGreaterThanOrEqual(3)
    }
    await expect(phone.locator('html')).toHaveAttribute('data-phone-theme', 'light')
    const step = async (name: string): Promise<void> => {
        await phone.waitForTimeout(300)
        if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await phone.screenshot({ path: path.join(SHOTS, `87c5511b-${LABEL}-${name}.png`) }) }
    }
    await step('1-empty')
    await box.fill('컴팩트하게 + 현재 참여하려는 공모전은?')
    await step('2-typed')
    await seen('phone, idle', phone)
    await box.fill('컴팩트하게 + 현재 그러면')
    await phone.getByTestId('chat-send').click()
    await expect(phone.getByTestId('chat-stop')).toBeVisible({ timeout: 10_000 })
    await step('3-working-empty')
    await box.fill('일하는 중에 치는 다음 말')
    await step('4-working-typed')
    await seen('phone, the agent working', phone)
    await page.getByText('T891 agent', { exact: true }).first().click()
    await page.getByTestId('view-toggle-chat').click()
    await page.getByTestId('chat-composer').fill('맥에서 치는 말')
    await page.waitForTimeout(300)
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `87c5511b-${LABEL}-5-mac.png`) })
    await seen('Mac', page)
})
