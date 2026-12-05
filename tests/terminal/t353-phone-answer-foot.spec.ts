import { test, expect, type CDPSession, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult, REPO_ROOT, resizeMainWindow, termText } from './helpers'

/**
 * T353 — fb-1205b 952d50ec on the phone: «Copy link» joins the answer's foot (the shared Chat part), so the foot must
 * still fit a 390×844 touch phone (CDP touch, scale 3, the owner's serve header — T210's way): one line, every button
 * a 44px touch target, none over another, and a tap on Copy link puts the metadata alone on the clipboard.
 *
 * T353_SHOTS=<dir> (+ T353_LABEL) saves `952d50ec-phone-390-<label>.png` before the checks.
 */

const LABEL = process.env.T353_LABEL ?? 'run'
const SHOTS = process.env.T353_SHOTS
const OWNER = 'owner-t353@example.com'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const AGENT = '35300000-0000-4000-8000-00000000a353'
const CONVERSATION = '00000000-0000-4000-8000-0000000a0353'
const slug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')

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
        const win = new BrowserWindow({ width: 390, height: 844, useContentSize: true, show: false, webPreferences: { partition: o.partition, backgroundThrottling: false } })
        void win.loadURL(o.url)
    }, { url, partition: 't353-phone', owner: OWNER })
    const phone = await opened
    await phone.waitForLoadState('domcontentloaded')
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await phone.reload()
    await phone.waitForLoadState('domcontentloaded')
    return { phone, cdp }
}

async function tapAt(cdp: CDPSession, page: Page, at: { x: number; y: number }): Promise<void> {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
    await page.waitForTimeout(60)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

test('T353 phone 390: the answer foot with Copy link — one line, 44px targets, no overlap; a tap copies the link', async () => {
    test.setTimeout(180_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t353-'))
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const transcript = path.join(claudeDir, 'projects', slug(project), `${CONVERSATION}.jsonl`)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    const start = Date.now() - 3_600_000
    const rows = [
        { type: 'user', text: 'Plan the guard for the parser' },
        { type: 'assistant', text: 'The parser needs a guard on empty input. It returns early with a clear error.' },
        { type: 'user', text: 'And the tests?' },
        { type: 'assistant', text: 'Two tests: one for the empty case and one for a very long line.' }
    ]
    fs.writeFileSync(transcript, rows.map((row, i) => JSON.stringify({ type: row.type, uuid: `u-${i}`, parentUuid: i ? `u-${i - 1}` : null, timestamp: new Date(start + i * 10_000).toISOString(), sessionId: CONVERSATION, cwd: project, message: { role: row.type, content: row.type === 'user' ? row.text : [{ type: 'text', text: row.text }] } })).join('\n') + '\n')
    const statusFile = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    result = await launchAppWithWorkspaces(
        [{ id: 'ws-t353', name: 'T353 project', path: project, sessions: [{ id: AGENT, name: 'T353 agent', cliSessionId: CONVERSATION, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript}` }] }],
        {
            settings: { phone: { enabled: true, port: 0 }, showHomeWorkspace: false },
            env: { CLAUDE_CONFIG_DIR: claudeDir, CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile, CLIMANAGER_HOME: path.join(home, 'climanager') }
        }
    )
    const { app, page } = result
    await resizeMainWindow(app, 1280, 800)
    await expect.poll(() => page.evaluate(() => window.api.getPhoneState().then((s) => s.running)), { timeout: 15_000 }).toBe(true)
    const port = (await page.evaluate(() => window.api.getPhoneState())).port
    await expect.poll(async () => (await termText(page, AGENT)).includes('Claude Code (mock)'), { timeout: 30_000 }).toBe(true)

    const { phone, cdp } = await openPhone(app, `http://127.0.0.1:${port}/`)
    const row = phone.locator(`[data-testid="phone-session-row"][data-session-id="${AGENT}"]`)
    await expect(row).toBeVisible({ timeout: 15_000 })
    const rowBox = (await row.boundingBox())!
    await tapAt(cdp, phone, { x: rowBox.x + rowBox.width / 2, y: rowBox.y + rowBox.height / 2 })
    const answer = phone.locator('[data-testid="chat-turn"][data-role="assistant"]').last()
    await expect(answer).toBeVisible({ timeout: 15_000 })
    await answer.scrollIntoViewIfNeeded()
    if (SHOTS) {
        fs.mkdirSync(SHOTS, { recursive: true })
        await phone.waitForTimeout(400)
        await phone.screenshot({ path: path.join(SHOTS, `952d50ec-phone-390-${LABEL}.png`) })
    }

    const foot = await answer.locator('.chat-turn-foot').evaluate((element) => {
        const box = (el: Element) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, id: el.getAttribute('data-testid') } }
        const buttons = Array.from(element.querySelectorAll('button')).map(box)
        const style = (sel: string) => { const el = element.querySelector(sel); return el ? getComputedStyle(el).opacity : null }
        return { foot: box(element), buttons, opacity: style('.chat-copy-answer'), width: window.innerWidth }
    })
    const detail = JSON.stringify(foot)
    const ids = foot.buttons.map((b) => b.id)
    expect(ids, detail).toContain('chat-copy-meta')
    // one line: every button on the same row
    const tops = foot.buttons.map((b) => b.y + b.h / 2)
    expect(Math.max(...tops) - Math.min(...tops), `one line ${detail}`).toBeLessThanOrEqual(2)
    // inside the screen
    for (const b of foot.buttons) expect(b.x + b.w, `inside 390 ${detail}`).toBeLessThanOrEqual(foot.width)
    // 44px targets, none over another
    for (const b of foot.buttons) {
        expect(b.w, `${b.id} 44px wide ${detail}`).toBeGreaterThanOrEqual(44)
        expect(b.h, `${b.id} 44px tall ${detail}`).toBeGreaterThanOrEqual(44)
    }
    const sorted = [...foot.buttons].sort((a, b) => a.x - b.x)
    for (let i = 1; i < sorted.length; i++) expect(sorted[i].x, `no overlap ${detail}`).toBeGreaterThanOrEqual(sorted[i - 1].x + sorted[i - 1].w - 0.5)
    // shown without a hover (a touch screen has none)
    expect(foot.opacity, detail).toBe('1')

    // #302 review: the 44px rule is the answer foot's — the copy button under the person's bubble keeps its size
    const mine = await phone.locator('[data-testid="chat-copy-mine"]').first().evaluate((element) => {
        const rect = element.getBoundingClientRect()
        return { w: rect.width, h: rect.height }
    })
    expect(mine.h, `the bubble's copy button ${JSON.stringify(mine)}`).toBeLessThan(30)
    expect(mine.w, `the bubble's copy button ${JSON.stringify(mine)}`).toBeLessThan(30)

    // a tap on Copy link: the metadata alone
    const saved = await app.evaluate(({ clipboard }) => clipboard.readText())
    try {
        await app.evaluate(({ clipboard }) => clipboard.writeText(''))
        const link = foot.buttons.find((b) => b.id === 'chat-copy-meta')!
        await tapAt(cdp, phone, { x: link.x + link.w / 2, y: link.y + link.h / 2 })
        await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText()), { timeout: 5_000 }).toMatch(/^From "T353 agent" in CLI Manager · climanager:\/\/session\/35300000\nAnswer 2 of 2 · answered /)
        expect(await app.evaluate(({ clipboard }) => clipboard.readText())).not.toContain('Two tests')
    } finally {
        await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), saved)
    }
})
