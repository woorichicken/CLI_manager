import { test, expect, type CDPSession, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult, REPO_ROOT, resizeMainWindow, setMainWindowSeen, termText, writeToTerminal } from './helpers'

/**
 * T531 — the list's one-tap answers and the «Refreshing…» strip keep up with the Mac (PR #388 review, fb-1217-chat W4).
 *
 *  1. The first read of a waiting row's choices fails once (the request is cancelled): the choices come back with the
 *     list's next read. Before, a failed read left the row without choices until the question's words changed.
 *  2. The highlight moves on the Mac (same question words, a new signature) while the row's first read is held back:
 *     the row answers the menu now on screen — `CHOSE: 파랑`, no «question changed» refusal. Before, the row kept the
 *     first read (never read again for the same words), and a late first read would also overwrite a newer one.
 *  3. Two returns to the page overlap (pageshow persisted twice): «Refreshing…» stays until the second return's list
 *     is in. Before, the first return's finally cleared it while the second was still reading.
 *
 * The phone is a 390×844 touch window let in as the Mac's owner (T497's setup); requests are held or cancelled in its
 * partition's webRequest. Fails on PR #388's head 2ad7a98a (CLIMANAGER_TEST_APP_ROOT at that build).
 */

const OWNER = 'owner-t531@example.com'
const CHAT = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const slug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')
const QUESTION = 's-t531-question'
const CONV = '00000000-0000-4000-8000-0000000c5311'
const PARTITION = 't531-phone'

type Rule = { match: string; cancel?: number; delays?: number[]; keysAfterFirst?: { session: string; data: string } }
type Held = Rule & { sent: number; answered: number }

let result: LaunchResult | null = null
const tempDirs: string[] = []
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

async function launch(): Promise<{ ctx: LaunchResult; port: number }> {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t531-'))
    tempDirs.push(home)
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const tdir = path.join(claudeDir, 'projects', slug(project))
    fs.mkdirSync(tdir, { recursive: true })
    const transcript = path.join(tdir, `${CONV}.jsonl`)
    fs.writeFileSync(transcript, '')
    const statusFile = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    result = await launchAppWithWorkspaces(
        [{
            id: 'ws-t531',
            name: 'T531 project',
            path: project,
            sessions: [{ id: QUESTION, name: 'T531 question', cliSessionId: CONV, cliToolName: 'claude', cliCommand: `node ${CHAT} --transcript ${transcript}` }]
        }],
        {
            settings: {
                hooks: { enabled: false, claudeCode: { enabled: true, detectRunning: true, detectReady: true, detectError: false, showInSidebar: true, autoDismissSeconds: 5 } },
                showSessionStatus: false,
                showHomeWorkspace: false,
                phone: { enabled: true, port: 0 }
            },
            env: { CLAUDE_CONFIG_DIR: claudeDir, CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile, CLIMANAGER_HOME: path.join(home, 'climanager') }
        }
    )
    const ctx = result
    await resizeMainWindow(ctx.app, 1280, 800)
    await setMainWindowSeen(ctx, true)
    await expect.poll(() => ctx.page.evaluate(() => window.api.getPhoneState().then((s) => s.running)), { timeout: 15_000 }).toBe(true)
    const port = (await ctx.page.evaluate(() => window.api.getPhoneState())).port ?? 0
    await expect.poll(async () => (await termText(ctx.page, QUESTION)).includes('Claude Code (mock)'), { timeout: 30_000 }).toBe(true)
    return { ctx, port }
}

/**
 * Rules on the phone's requests by URL part: the first `cancel` are cancelled before they leave; the responses of the rest wait
 * `delays[i]` ms (the last repeats). `keysAfterFirst` types into a Mac terminal once the first response is in hand, so the
 * screen the server read for it is the one before the keys.
 */
async function hold(app: ElectronApplication, rules: Rule[]): Promise<void> {
    await app.evaluate((_electron, next) => {
        ;(globalThis as unknown as { __t531: Held[] }).__t531 = next.map((rule) => ({ ...rule, sent: 0, answered: 0 }))
    }, rules)
}

async function sentCount(app: ElectronApplication, match: string): Promise<number> {
    return app.evaluate((_electron, part) => (globalThis as unknown as { __t531?: Held[] }).__t531?.find((rule) => rule.match === part)?.sent ?? 0, match)
}

async function openPhone(app: ElectronApplication, url: string): Promise<{ phone: Page; cdp: CDPSession }> {
    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow, session }, o) => {
        const jar = session.fromPartition(o.partition)
        jar.webRequest.onBeforeSendHeaders((details, callback) => {
            callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } })
        })
        const ruleFor = (url: string): Held | undefined => (globalThis as unknown as { __t531?: Held[] }).__t531?.find((rule) => url.includes(rule.match))
        jar.webRequest.onBeforeRequest((details, callback) => {
            const rule = ruleFor(details.url)
            if (!rule) return callback({})
            const index = rule.sent++
            callback(index < (rule.cancel ?? 0) ? { cancel: true } : {})
        })
        jar.webRequest.onHeadersReceived((details, callback) => {
            const rule = ruleFor(details.url)
            if (!rule) return callback({})
            const index = rule.answered++
            if (index === 0 && rule.keysAfterFirst) {
                const keys = rule.keysAfterFirst
                const mac = BrowserWindow.getAllWindows().find((win) => !win.webContents.getURL().startsWith('http'))
                void mac?.webContents.executeJavaScript(`window.api.writeTerminal(${JSON.stringify(keys.session)}, ${JSON.stringify(keys.data)})`)
            }
            const delays = rule.delays ?? [0]
            setTimeout(() => callback({}), delays[Math.min(index, delays.length - 1)] ?? 0)
        })
        const win = new BrowserWindow({ width: 390, height: 844, useContentSize: true, show: false, webPreferences: { partition: o.partition, backgroundThrottling: false } })
        void win.loadURL(o.url)
    }, { url, partition: PARTITION, owner: OWNER })
    const phone = await opened
    await phone.waitForLoadState('domcontentloaded')
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await phone.reload()
    await phone.waitForLoadState('domcontentloaded')
    return { phone, cdp }
}

async function tapAt(cdp: CDPSession, page: Page, locator: ReturnType<Page['locator']>): Promise<void> {
    const box = await locator.boundingBox()
    expect(box).not.toBeNull()
    const at = { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
    await page.waitForTimeout(60)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

const row = `[data-testid="phone-session-row"][data-session-id="${QUESTION}"]`
const choices = `[data-testid="phone-row-answers"][data-session-id="${QUESTION}"] [data-testid="phone-row-answer"]`
const rowRead = `/api/phone/chat/${QUESTION}/conversation?limit=1`

test('T531 a row whose first read of its choices failed gets them back with the next list read', async () => {
    test.setTimeout(180_000)
    const { ctx, port } = await launch()
    const { app, page } = ctx
    await hold(app, [{ match: rowRead, cancel: 1 }])
    await writeToTerminal(page, QUESTION, 'QUESTION\r')
    await expect.poll(() => termText(page, QUESTION), { timeout: 15_000 }).toContain('어떤 색이 좋아?')
    const { phone } = await openPhone(app, `http://127.0.0.1:${port}/`)
    await expect(phone.locator(row)).toHaveAttribute('data-state', 'waiting', { timeout: 20_000 })
    await expect.poll(() => sentCount(app, rowRead), { timeout: 15_000 }).toBeGreaterThanOrEqual(1)
    await expect(phone.locator(choices)).toHaveText(['1. 빨강', '2. 파랑', '4. Chat about this'], { timeout: 12_000 })
    expect(await termText(page, QUESTION)).not.toContain('CHOSE:')
})

test('T531 the row answers the menu on the Mac now: highlight moved, the first read late', async () => {
    test.setTimeout(180_000)
    const { ctx, port } = await launch()
    const { app, page } = ctx
    await writeToTerminal(page, QUESTION, 'QUESTION\r')
    await expect.poll(() => termText(page, QUESTION), { timeout: 15_000 }).toContain('어떤 색이 좋아?')
    await hold(app, [
        { match: rowRead, delays: [9_000, 0, 120_000], keysAfterFirst: { session: QUESTION, data: '\x1b[B' } },
        { match: '/api/phone/sessions', delays: [1_500] }
    ])
    const { phone, cdp } = await openPhone(app, `http://127.0.0.1:${port}/`)
    await expect(phone.locator(row)).toHaveAttribute('data-state', 'waiting', { timeout: 20_000 })
    await expect.poll(() => termText(page, QUESTION), { timeout: 20_000 }).toMatch(/❯ 2\. 파랑/)
    await expect.poll(() => sentCount(app, rowRead), { timeout: 20_000 }).toBeGreaterThanOrEqual(3)
    await phone.waitForTimeout(9_500)
    await expect(phone.locator(choices)).toHaveCount(3)
    await tapAt(cdp, phone, phone.locator(choices).nth(1))
    await expect.poll(() => termText(page, QUESTION), { timeout: 15_000 }).toContain('CHOSE: 파랑')
    await expect(phone.getByTestId('phone-row-answer-refused')).toHaveCount(0)
})

test('T531 two overlapping returns to the page: «Refreshing…» stays until the second one\'s list is in', async () => {
    test.setTimeout(180_000)
    const { ctx, port } = await launch()
    const { app } = ctx
    const { phone } = await openPhone(app, `http://127.0.0.1:${port}/?session=${QUESTION}&view=chat`)
    await expect(phone.getByTestId('chat-composer')).toBeVisible({ timeout: 15_000 })
    const list = '/api/phone/sessions'
    await hold(app, [{ match: list, delays: [2_500, 9_000] }])
    const back = (): Promise<void> => phone.evaluate(() => {
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
    })
    await back()
    await expect.poll(() => sentCount(app, list), { timeout: 5_000 }).toBeGreaterThanOrEqual(1)
    await back()
    await expect.poll(() => sentCount(app, list), { timeout: 5_000 }).toBeGreaterThanOrEqual(2)
    const strip = phone.getByTestId('phone-header-refreshing')
    await expect(strip).toBeVisible({ timeout: 2_000 })
    await phone.waitForTimeout(4_500)
    await expect(strip).toBeVisible()
    await hold(app, [])
    await expect(strip).toHaveCount(0, { timeout: 15_000 })
})
