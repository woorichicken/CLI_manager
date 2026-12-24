import { test, expect, type CDPSession, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { claudeProjectSlug } from '../../src/main/TranscriptReader'
import { REPO_ROOT, closeApp, expectFakeAgents, fakeAgentShell, launchAppWithWorkspaces, resizeMainWindow, termText, type LaunchResult } from './helpers'

/**
 * T1033 — a bot's question answered on the phone while the bot cannot take it (text in its input box). The sheet says it
 * was not delivered and why, the inbox keeps it and counts it, and Send again, pressed twice at once, types it once.
 *
 * Fails on the code before: the question is gone from the sheet and nothing says the bot never heard the answer.
 * T1033_SHOTS=<dir> saves captures (T1033_LABEL); T1033_BEFORE=1 only those, for the old build.
 */
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const OWNER = 'owner-t1033@example.com'
const SHOTS = process.env.T1033_SHOTS
const LABEL = process.env.T1033_LABEL ?? 'after'
const SIZE = { width: 344, height: 746 }

let ctx: LaunchResult | null = null
const temps: string[] = []
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})
const temp = (name: string): string => {
    temps.push(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `climanger-t1033-${name}-`))))
    return temps.at(-1)!
}

async function openPhone(app: ElectronApplication, url: string): Promise<{ phone: Page; cdp: CDPSession }> {
    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow, session }, o) => {
        session.fromPartition('t1033').webRequest.onBeforeSendHeaders((details, callback) =>
            callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } }))
        const win = new BrowserWindow({ ...o.size, useContentSize: true, show: false, webPreferences: { partition: 't1033', backgroundThrottling: false } })
        void win.loadURL(o.url)
    }, { url, owner: OWNER, size: SIZE })
    const phone = await opened
    await phone.waitForLoadState('domcontentloaded')
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', { ...SIZE, deviceScaleFactor: 3, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await phone.reload()
    await phone.waitForLoadState('domcontentloaded')
    return { phone, cdp }
}

async function shot(phone: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    for (const theme of ['dark', 'light']) {
        await phone.evaluate((t) => {
            document.documentElement.dataset.phoneTheme = t
            document.documentElement.classList.toggle('dark', t === 'dark')
        }, theme)
        await phone.waitForTimeout(350)
        await phone.screenshot({ path: path.join(SHOTS, `${LABEL}-${name}-${theme}.png`) })
    }
}

test('T1033 an answer from the phone that its bot did not get says so, and is sent again once', async () => {
    test.setTimeout(200_000)
    const home = temp('home')
    const claudeDir = temp('claude')
    const fake = fakeAgentShell(temp('fake'))
    const statusFile = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    const project = path.join(claudeDir, 'projects', claudeProjectSlug(path.join(home, 'bots', 'scout')))
    fs.mkdirSync(project, { recursive: true })
    const agent = path.join(temp('bin'), 'claude')
    fs.writeFileSync(agent, `#!/bin/sh\nexec node ${MOCK} --transcript ${path.join(project, 'seed.jsonl')} --copy-transcript --registry --work-ms 200 "$@"\n`, { mode: 0o755 })
    ctx = await launchAppWithWorkspaces([{ id: 'ws-1', name: 'T1033WS', path: temp('person'), sessions: [{ id: 't1033-person', name: 'Person' }] }], {
        settings: { controlApi: { enabled: true, port: 0 }, phone: { enabled: true, port: 0 }, showHomeWorkspace: false },
        env: { CLIMANAGER_HOME: home, CLAUDE_CONFIG_DIR: claudeDir, CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile, ...fake.env }
    })
    const { app, page } = ctx
    await resizeMainWindow(app, 1200, 800)
    await expect.poll(() => fs.existsSync(path.join(home, 'control-api.json')), { timeout: 15_000 }).toBe(true)
    const discovery = JSON.parse(fs.readFileSync(path.join(home, 'control-api.json'), 'utf-8')) as { url: string; token: string }
    const api = async (method: string, route: string, body?: unknown): Promise<{ status: number; json: any }> => {
        const res = await fetch(discovery.url + route, { method, headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't1033' }, body: body === undefined ? undefined : JSON.stringify(body) })
        const text = await res.text()
        return { status: res.status, json: text ? JSON.parse(text) : null }
    }
    await expectFakeAgents(api, 't1033-person', fake.bin)
    await expect.poll(() => page.evaluate(() => window.api.getPhoneState().then((s) => s.running)), { timeout: 15_000 }).toBe(true)
    const base = `http://127.0.0.1:${(await page.evaluate(() => window.api.getPhoneState())).port}`

    expect((await api('POST', '/v1/bots', { name: 'scout', command: agent })).status).toBe(201)
    const woke = await api('POST', '/v1/bots/scout/wake', { prompt: 'hello scout' })
    expect(woke.status, JSON.stringify(woke.json)).toBe(200)
    const bot = woke.json.sessionId as string
    const quiet = () => expect.poll(async () => (await api('GET', `/v1/sessions/${bot}`)).json.state, { timeout: 15_000 }).toBe('idle')
    await quiet()
    const list = (await api('POST', '/v1/checklists', { title: '12월 신청', items: [{ text: '표지 색 고르기', assignee: 'bot:scout' }] })).json.checklist
    expect((await api('POST', `/v1/checklists/${list.id}/items/1`, { ask: { text: '표지는 무슨 색으로 할까요?', replies: ['파랑', '빨강'] } })).status).toBe(200)
    await page.evaluate((id) => window.api.writeTerminal(id, 'half a thought'), bot)
    await expect.poll(() => termText(page, bot), { timeout: 10_000 }).toContain('half a thought')
    const heard = (): number => fs.readdirSync(project).flatMap((file) => fs.readFileSync(path.join(project, file), 'utf-8').split('\n')).filter((line) => line.includes('"type":"user"') && line.includes('answered] 파랑')).length

    const { phone, cdp } = await openPhone(app, `${base}/`)
    const id = (name: string) => `[data-testid="${name}"]`
    const tap = async (selector: string): Promise<void> => {
        const target = phone.locator(selector).first()
        await target.scrollIntoViewIfNeeded()
        const box = (await target.boundingBox())!
        const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
        await phone.waitForTimeout(50)
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    }
    await expect(phone.locator(id('phone-bot-needs'))).toBeVisible({ timeout: 20_000 })
    await tap(id('phone-bot-needs'))
    const sheet = phone.locator(id('phone-bot-questions'))
    await tap(id('phone-bot-reply'))
    if (process.env.T1033_BEFORE === '1') {
        await phone.waitForTimeout(3_000)
        return shot(phone, 'sheet')
    }
    const why = sheet.locator(id('phone-answer-why'))
    await expect(why).toHaveText('Not delivered: its input box had text in it', { timeout: 20_000 })
    await expect(sheet.locator(id('phone-answer'))).toContainText('파랑')
    const box = (await sheet.locator(id('phone-answer-again')).boundingBox())!
    expect(box.height).toBeGreaterThanOrEqual(44)
    await shot(phone, 'sheet')
    await tap(id('phone-bot-questions-close'))
    await expect(sheet).toHaveCount(0)

    // the bell counts it, and the inbox keeps it with the reason
    await expect(phone.locator(id('phone-inbox-badge'))).toHaveText('1', { timeout: 10_000 })
    await tap(id('phone-inbox-button'))
    const answer = phone.locator(id('phone-inbox-undelivered')).locator(id('phone-answer'))
    await expect(answer.locator(id('phone-answer-why'))).toHaveText('Not delivered: its input box had text in it')
    await expect(answer).toContainText('scout · 12월 신청 · #1 표지 색 고르기')
    expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(SIZE.width)
    await shot(phone, 'undelivered')
    await tap(id('phone-answer-again'))
    await expect(answer).toHaveAttribute('data-state', 'undelivered', { timeout: 20_000 })
    expect(heard(), 'still in the way').toBe(0)

    // a question of the bot is a row here too, and opens the same sheet over the inbox
    expect((await api('POST', `/v1/checklists/${list.id}/items`, { items: [{ text: '날짜', assignee: 'bot:scout' }] })).status).toBeLessThan(300)
    expect((await api('POST', `/v1/checklists/${list.id}/items/2`, { ask: { text: '며칠에 낼까요?', replies: ['24일'] } })).status).toBe(200)
    await expect(phone.locator(id('phone-inbox-bot'))).toContainText('1 question', { timeout: 10_000 })
    await tap(id('phone-inbox-bot'))
    await expect(sheet.locator(id('phone-bot-question-text'))).toHaveText('며칠에 낼까요?')
    await phone.evaluate(() => window.history.back())
    await expect(sheet).toHaveCount(0)
    await expect(answer).toBeVisible()

    await tap(id('phone-answer-chat'))
    await expect.poll(() => new URL(phone.url()).searchParams.get('session')).toBe(bot)
    await phone.evaluate(() => window.history.back())
    await expect(answer).toBeVisible({ timeout: 10_000 })

    expect((await api('POST', `/v1/sessions/${bot}/input`, { keys: ['ctrl-u'] })).status).toBe(200)
    await answer.locator(id('phone-answer-again')).evaluate((button: HTMLButtonElement) => { button.click(); button.click() })
    await expect.poll(heard, { timeout: 20_000 }).toBe(1)
    await expect(answer).toHaveCount(0, { timeout: 10_000 })
    await expect(phone.locator(id('phone-inbox-undelivered'))).toHaveCount(0)
    await quiet()
    expect(heard()).toBe(1)
    await tap(id('phone-inbox-close'))
    await expect(phone.locator(id('phone-inbox-badge'))).toHaveCount(0, { timeout: 10_000 })
})
