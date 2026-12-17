import { test, expect, type CDPSession, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult, REPO_ROOT, resizeMainWindow, setMainWindowSeen, termText, writeToTerminal } from './helpers'

/**
 * T531 — the list's one-tap answers and the «Refreshing…» strip keep up with the Mac (PR #388 review, fb-1217-chat W4).
 *
 *  1. The first read of a waiting row's choices fails once (cancelled): the choices come back with a later list read.
 *  2. The highlight moves on the Mac (same question words, a new signature) while the row's first read is held: the row
 *     answers the menu now on screen — `CHOSE: 파랑`, no «question changed» refusal — and a late read never wins over a newer one.
 *  3. Every read of the row is slow (4.5 s, the list polls every 3 s): the choices still come and answer.
 *  4. The same question asked again right after it was answered from the row: its choices are live again, not «Answered».
 *  5. Two returns to the page overlap (pageshow persisted twice): «Refreshing…» stays until the second return's list is in.
 *
 * The phone is a 390×844 touch window let in as the Mac's owner (T497's setup). Rules on its requests are set after its
 * last reload, before the question is asked, so the rule meets the row's own first read. Fails on PR #388's head 2ad7a98a
 * (1, 2, 4, 5) and on d3ed9cae (3 — every read was dropped by the next one) with CLIMANAGER_TEST_APP_ROOT at that build.
 */

const OWNER = 'owner-t531@example.com'
const CHAT = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const slug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')
const QUESTION = 's-t531-question'
const CONV = '00000000-0000-4000-8000-0000000c5311'
const PARTITION = 't531-phone'

type Rule = { match: string; cancel?: number; delays?: number[]; keysAfterFirst?: { session: string; data: string } }
type Held = Rule & { sent: number; answered: number; log: string[] }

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
        ;(globalThis as unknown as { __t531: Held[] }).__t531 = next.map((rule) => ({ ...rule, sent: 0, answered: 0, log: [] }))
    }, rules)
}

async function requestLog(app: ElectronApplication, match: string): Promise<string[]> {
    return app.evaluate((_electron, part) => (globalThis as unknown as { __t531?: Held[] }).__t531?.find((rule) => rule.match === part)?.log ?? [], match)
}

async function answeredCount(app: ElectronApplication, match: string): Promise<number> {
    return app.evaluate((_electron, part) => (globalThis as unknown as { __t531?: Held[] }).__t531?.find((rule) => rule.match === part)?.answered ?? 0, match)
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
            rule.log.push(`sent ${index} ${Date.now()}`)
            callback(index < (rule.cancel ?? 0) ? { cancel: true } : {})
        })
        jar.webRequest.onHeadersReceived((details, callback) => {
            const rule = ruleFor(details.url)
            if (!rule) return callback({})
            const index = rule.answered++
            rule.log.push(`answered ${index} ${Date.now()}`)
            if (index === 0 && rule.keysAfterFirst) {
                const keys = rule.keysAfterFirst
                const mac = BrowserWindow.getAllWindows().find((win) => !win.webContents.getURL().startsWith('http'))
                void mac?.webContents.executeJavaScript(`window.api.writeTerminal(${JSON.stringify(keys.session)}, ${JSON.stringify(keys.data)})`)
            }
            const delays = rule.delays ?? [0]
            setTimeout(() => {
                rule.log.push(`delivered ${index} ${Date.now()}`)
                callback({})
            }, delays[Math.min(index, delays.length - 1)] ?? 0)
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

const LIST = '/api/phone/sessions'

async function phoneOnList(app: ElectronApplication, port: number): Promise<{ phone: Page; cdp: CDPSession }> {
    const opened = await openPhone(app, `http://127.0.0.1:${port}/`)
    await expect(opened.phone.locator(row)).toBeVisible({ timeout: 20_000 })
    await expect(opened.phone.locator(row)).not.toHaveAttribute('data-state', 'waiting')
    return opened
}

async function ask(page: Page, phone: Page): Promise<void> {
    await writeToTerminal(page, QUESTION, 'QUESTION\r')
    await expect.poll(() => termText(page, QUESTION), { timeout: 15_000 }).toContain('어떤 색이 좋아?')
    await expect(phone.locator(row)).toHaveAttribute('data-state', 'waiting', { timeout: 20_000 })
}

const chose = async (page: Page, answer: string): Promise<number> => (await termText(page, QUESTION)).split(`CHOSE: ${answer}`).length - 1

test('T531 a row whose first read of its choices failed gets them back with a later read', async () => {
    test.setTimeout(180_000)
    const { ctx, port } = await launch()
    const { app, page } = ctx
    const { phone } = await phoneOnList(app, port)
    await hold(app, [{ match: rowRead, cancel: 1 }])
    await ask(page, phone)
    await expect(phone.locator(choices)).toHaveText(['1. 빨강', '2. 파랑', '4. Chat about this'], { timeout: 12_000 })
    expect(await sentCount(app, rowRead)).toBeGreaterThanOrEqual(2)
    console.log(`T531 recovery reads: ${(await requestLog(app, rowRead)).join(' · ')}`)
    expect(await termText(page, QUESTION)).not.toContain('CHOSE:')
})

test('T531 the row answers the menu on the Mac now: highlight moved, the first read late', async () => {
    test.setTimeout(180_000)
    const { ctx, port } = await launch()
    const { app, page } = ctx
    const { phone, cdp } = await phoneOnList(app, port)
    await hold(app, [
        { match: rowRead, delays: [9_000, 0, 120_000], keysAfterFirst: { session: QUESTION, data: '\x1b[B' } },
        { match: LIST, delays: [1_500] }
    ])
    await ask(page, phone)
    await expect.poll(() => termText(page, QUESTION), { timeout: 20_000 }).toMatch(/❯ 2\. 파랑/)
    await expect.poll(() => answeredCount(app, rowRead), { timeout: 20_000 }).toBeGreaterThanOrEqual(2)
    await phone.waitForTimeout(10_000)
    console.log(`T531 late-read order: ${(await requestLog(app, rowRead)).join(' · ')}`)
    await expect(phone.locator(choices)).toHaveCount(3)
    await tapAt(cdp, phone, phone.locator(choices).nth(1))
    await expect.poll(() => termText(page, QUESTION), { timeout: 15_000 }).toContain('CHOSE: 파랑')
    await expect(phone.getByTestId('phone-row-answer-refused')).toHaveCount(0)
})

test('T531 every read slow (4.5 s, the list every 3 s): the choices still come and answer', async () => {
    test.setTimeout(180_000)
    const { ctx, port } = await launch()
    const { app, page } = ctx
    const { phone, cdp } = await phoneOnList(app, port)
    await hold(app, [{ match: rowRead, delays: [4_500] }])
    await ask(page, phone)
    await expect(phone.locator(choices)).toHaveText(['1. 빨강', '2. 파랑', '4. Chat about this'], { timeout: 20_000 })
    console.log(`T531 slow reads: ${(await requestLog(app, rowRead)).join(' · ')}`)
    await tapAt(cdp, phone, phone.locator(choices).nth(1))
    await expect.poll(() => termText(page, QUESTION), { timeout: 15_000 }).toContain('CHOSE: 파랑')
})

test('T531 the same question asked again right after the row answered it: its choices are live again', async () => {
    test.setTimeout(180_000)
    const { ctx, port } = await launch()
    const { app, page } = ctx
    const { phone, cdp } = await phoneOnList(app, port)
    await ask(page, phone)
    await expect(phone.locator(choices)).toHaveCount(3, { timeout: 15_000 })
    await tapAt(cdp, phone, phone.locator(choices).nth(0))
    await expect.poll(() => chose(page, '빨강'), { timeout: 15_000 }).toBe(1)
    await writeToTerminal(page, QUESTION, 'QUESTION\r')
    await expect.poll(() => termText(page, QUESTION), { timeout: 10_000 }).toMatch(/CHOSE: 빨강[\s\S]*어떤 색이 좋아\?/)
    await expect(phone.locator(choices).nth(0)).toBeEnabled({ timeout: 12_000 })
    await tapAt(cdp, phone, phone.locator(choices).nth(0))
    await expect.poll(() => chose(page, '빨강'), { timeout: 15_000 }).toBe(2)
})

test('T531 two overlapping returns to the page: «Refreshing…» stays until the second one\'s list is in', async () => {
    test.setTimeout(180_000)
    const { ctx, port } = await launch()
    const { app } = ctx
    const { phone } = await openPhone(app, `http://127.0.0.1:${port}/?session=${QUESTION}&view=chat`)
    await expect(phone.getByTestId('chat-composer')).toBeVisible({ timeout: 15_000 })
    await hold(app, [{ match: LIST, delays: [0] }])
    await expect.poll(() => answeredCount(app, LIST), { timeout: 10_000 }).toBeGreaterThanOrEqual(1)
    await hold(app, [{ match: LIST, delays: [2_500, 9_000] }])
    await phone.evaluate(() => {
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
    })
    await expect.poll(() => sentCount(app, LIST), { timeout: 5_000 }).toBeGreaterThanOrEqual(2)
    const strip = phone.getByTestId('phone-header-refreshing')
    await expect(strip).toBeVisible({ timeout: 2_000 })
    await phone.waitForTimeout(4_500)
    console.log(`T531 overlapping returns: ${(await requestLog(app, LIST)).join(' · ')}`)
    await expect(strip).toBeVisible()
    await hold(app, [])
    await expect(strip).toHaveCount(0, { timeout: 15_000 })
})
