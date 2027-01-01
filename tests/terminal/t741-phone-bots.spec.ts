import { test, expect, type CDPSession, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { rowsStandStill } from './fixtures/phone-rows'
import { REPO_ROOT, closeApp, expectFakeAgents, fakeAgentShell, launchAppWithWorkspaces, resizeMainWindow, setMainWindowSeen, termText, writeToTerminal, type LaunchResult } from './helpers'
import { claudeProjectSlug } from '../../src/main/TranscriptReader'

/**
 * T741 — phone bots (decision 0009 amendment 2026-12-18; the person: 「모바일에서 bot 사용이 어려운데 관련 개선」 ·
 * 「B: 보기+깨우기+답하기」). App + a 390 touch phone (CDP, scale 3, let in as the Mac's owner). Bots made over the
 * Control API, each behind its own `claude` that runs chat-mock; nothing of the person's bots or Claude is touched.
 *
 * Three bots: awake (woken over the API), sleepy (never run, one question waiting), hushed (taken off the Mac sidebar).
 * The phone's list opens with a «Bots» group: awake and sleepy by name, hushed left out; sleepy says «Asleep — tap to
 * talk» with an amber 1. A tap on awake shows its session in Chat. A tap on sleepy opens one session for it in its home
 * (config.json), in Chat; a second tap shows the same session. The amber 1 opens sleepy's question: a quick reply →
 * config.json's answer, the Mac sidebar's count gone, the sheet «Nothing waiting for you». A question answered on the
 * Mac meanwhile: the phone's answer is refused (409) and the sheet says so in a line. A view-only device sees the rows,
 * a tap on an asleep bot opens nothing, and the routes refuse it (403). «Show Bots» off on the Mac: no group.
 *
 * r2 (security review): a bot taken off the Mac sidebar, or every bot while «Show Bots» is off, is 404 to the phone
 * (questions and open); an item asked by hushed or by a plain session is 404 not_a_bot_question and stays unanswered.
 * Back closes the question sheet; with the keyboard up (416) the answer box, send and ✕ stay above it.
 *
 * T741_SHOTS=<dir> + T741_LABEL save the list (light and dark) and the question sheet before the checks;
 * T741_BEFORE=1 only takes the list's two captures (the old build has no group).
 */

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const OWNER = 'owner-t741@example.com'
const SHOTS = process.env.T741_SHOTS ?? ''
const LABEL = process.env.T741_LABEL ?? 'after'

let ctx: LaunchResult | null = null
const tempDirs: string[] = []
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})
const tempDir = (prefix: string): string => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
    tempDirs.push(dir)
    return dir
}

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(SHOTS, `bots-${name}-${LABEL}.png`) })
}

async function openPhone(app: ElectronApplication, url: string, partition: string, owner = true): Promise<{ phone: Page; cdp: CDPSession }> {
    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow, session }, o) => {
        const jar = session.fromPartition(o.partition)
        if (o.owner) {
            jar.webRequest.onBeforeSendHeaders((details, callback) => {
                callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } })
            })
        }
        const win = new BrowserWindow({ width: 390, height: 844, useContentSize: true, show: false, webPreferences: { partition: o.partition, backgroundThrottling: false } })
        void win.loadURL(o.url)
    }, { url, partition, owner: owner ? OWNER : '' })
    const phone = await opened
    await phone.waitForLoadState('domcontentloaded')
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await phone.reload()
    await phone.waitForLoadState('domcontentloaded')
    return { phone, cdp }
}

async function tap(cdp: CDPSession, page: Page, selector: string): Promise<void> {
    const target = page.locator(selector).first()
    await target.scrollIntoViewIfNeeded()
    const box = await target.boundingBox()
    expect(box, selector).not.toBeNull()
    const at = { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
    await page.waitForTimeout(60)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

function apiFor(home: string) {
    const discovery = JSON.parse(fs.readFileSync(path.join(home, 'control-api.json'), 'utf-8')) as { url: string; token: string }
    return async (method: string, route: string, body?: unknown): Promise<{ status: number; json: any }> => {
        const res = await fetch(discovery.url + route, {
            method,
            headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't741' },
            body: body === undefined ? undefined : JSON.stringify(body)
        })
        const text = await res.text()
        return { status: res.status, json: text ? JSON.parse(text) : null }
    }
}

const readConfig = (userDataDir: string): any => JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8'))
const botSessions = (userDataDir: string, bot: string): any[] =>
    readConfig(userDataDir).workspaces.flatMap((w: any) => (w.sessions ?? []).filter((s: any) => s.bot === bot))

async function metrics(cdp: CDPSession, height: number): Promise<void> {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height, deviceScaleFactor: 3, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } })
}

/** POSTs and GETs from the phone page itself (its cookie and origin): the status and the error code */
const fromPhone = (phone: Page, method: 'GET' | 'POST', route: string, body?: unknown): Promise<[number, string]> =>
    phone.evaluate(async ({ method, route, body }) => {
        const res = await fetch(route, method === 'POST' ? { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) } : {})
        const json = await res.json().catch(() => ({}))
        return [res.status, (json as { error?: string }).error ?? ''] as [number, string]
    }, { method, route, body })

const botRow = (name: string) => `[data-testid="phone-bot-row"][data-bot="${name}"]`
const todo = (name: string) => `[data-testid="phone-bot-row"][data-bot="${name}"] ~ [data-testid="phone-bot-todo"]`
const needs = (name: string) => `[data-testid="phone-bot-row"][data-bot="${name}"] ~ [data-testid="phone-bot-needs"]`

test('T741 phone: the Bots group — rows, a tap talks (an asleep bot opened once), a question answered, a view-only device', async () => {
    test.setTimeout(300_000)
    const home = tempDir('climanger-t741-home-')
    const person = tempDir('climanger-t741-person-')
    const claudeDir = tempDir('climanger-t741-claude-')
    const bin = tempDir('climanger-t741-bin-')
    const fake = fakeAgentShell(tempDir('climanger-t741-fake-'))
    const statusFile = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    const agentFor = (bot: string): string => {
        const project = path.join(claudeDir, 'projects', claudeProjectSlug(path.join(home, 'bots', bot)))
        fs.mkdirSync(project, { recursive: true })
        const agent = path.join(bin, `claude-${bot}`, 'claude')
        fs.mkdirSync(path.dirname(agent), { recursive: true })
        fs.writeFileSync(agent, `#!/bin/sh\nexec node ${MOCK} --transcript ${path.join(project, 'seed.jsonl')} --copy-transcript --registry --show-args "$@"\n`, { mode: 0o755 })
        return agent
    }

    ctx = await launchAppWithWorkspaces([{ id: 'ws-1', name: 'T741WS', path: person, sessions: [{ id: 't741-person', name: 'Person' }] }], {
        settings: { controlApi: { enabled: true, port: 0 }, phone: { enabled: true, port: 0 }, showHomeWorkspace: false, hiddenBots: ['hushed'] },
        env: { CLIMANAGER_HOME: home, CLAUDE_CONFIG_DIR: claudeDir, CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile, ...fake.env }
    })
    const c = ctx
    const { app, page, userDataDir } = c
    await resizeMainWindow(app, 1280, 800)
    await expect.poll(() => fs.existsSync(path.join(home, 'control-api.json')), { timeout: 15_000 }).toBe(true)
    const api = apiFor(home)
    await expectFakeAgents(api, 't741-person', fake.bin)
    await expect.poll(() => page.evaluate(() => window.api.getPhoneState().then((s) => s.running)), { timeout: 15_000 }).toBe(true)
    const base = `http://127.0.0.1:${(await page.evaluate(() => window.api.getPhoneState())).port}`

    for (const name of ['awake', 'sleepy', 'hushed']) expect((await api('POST', '/v1/bots', { name, command: agentFor(name) })).status).toBe(201)
    const woke = await api('POST', '/v1/bots/awake/wake', { prompt: 'hello awake' })
    expect(woke.status).toBe(200)
    const awakeSession = woke.json.sessionId as string
    const list = await api('POST', '/v1/checklists', {
        title: 'T741 trip',
        items: [
            { text: 'Pick a colour', assignee: 'bot:sleepy' },
            { text: 'Pick a day', assignee: 'bot:awake' },
            { text: 'Hushed asks', assignee: 'bot:hushed' },
            { text: 'A session asks', assignee: 'session:t741-person' }
        ]
    })
    expect(list.status).toBe(201)
    const checklistId = list.json.checklist.id as string
    const itemIds = (list.json.checklist.items as Array<{ id: string }>).map((item) => item.id)
    expect((await api('POST', `/v1/checklists/${checklistId}/items/1`, { ask: { text: 'Which colour for the cover?', replies: ['Blue', 'Red'] } })).status).toBe(200)
    expect((await api('POST', `/v1/checklists/${checklistId}/items/3`, { ask: { text: 'Hushed question?' } })).status).toBe(200)
    expect((await api('POST', `/v1/checklists/${checklistId}/items/4`, { ask: { text: 'Session question?' } })).status).toBe(200)

    const { phone, cdp } = await openPhone(app, `${base}/`, 't741-phone')
    if (process.env.T741_BEFORE === '1') {
        await expect(phone.getByTestId('phone-session-list')).toBeVisible({ timeout: 15_000 })
        await shot(phone, 'list-light')
        await phone.evaluate(() => localStorage.setItem('phone-theme', 'dark'))
        await phone.reload()
        await expect(phone.getByTestId('phone-session-list')).toBeVisible({ timeout: 15_000 })
        await shot(phone, 'list-dark')
        return
    }

    // the group: shown bots by name, the one taken off the Mac sidebar left out
    const group = phone.getByTestId('phone-bots')
    await expect(group).toBeVisible({ timeout: 15_000 })
    await expect(phone.locator(botRow('awake'))).not.toHaveAttribute('data-asleep', 'true', { timeout: 15_000 })
    expect(await group.locator('[data-testid="phone-bot-row"]').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-bot')))).toEqual(['awake', 'sleepy'])
    await expect(phone.locator(botRow('sleepy'))).toHaveAttribute('data-asleep', 'true')
    await expect(phone.locator(botRow('sleepy')).getByTestId('phone-bot-sub')).toHaveText('Asleep — tap to talk')
    await expect(phone.locator(needs('sleepy'))).toHaveText('1')
    await expect(phone.locator(needs('awake'))).toHaveCount(0)
    await expect(phone.locator(todo('sleepy'))).toHaveText('0')
    await expect(phone.locator(todo('awake'))).toHaveText('1')
    for (const selector of [botRow('awake'), botRow('sleepy'), needs('sleepy'), todo('sleepy'), todo('awake')]) {
        const box = await phone.locator(selector).boundingBox()
        expect(box!.height, selector).toBeGreaterThanOrEqual(44)
        expect(box!.x + box!.width, selector).toBeLessThanOrEqual(390)
    }
    // the bots group sits above the session list's rows
    const groupBox = await group.boundingBox()
    const firstRow = await phone.locator('[data-testid="phone-session-row"]').first().boundingBox()
    expect(groupBox!.y + groupBox!.height).toBeLessThanOrEqual(firstRow!.y + 1)
    // a bot the Mac sidebar does not show, and a question no bot asked: the phone reaches neither (r2)
    expect(await fromPhone(phone, 'GET', '/api/phone/bots/hushed/questions')).toEqual([404, 'unknown_bot'])
    expect(await fromPhone(phone, 'POST', '/api/phone/bots/hushed/open')).toEqual([404, 'unknown_bot'])
    expect(await fromPhone(phone, 'POST', '/api/phone/checklist-items/answer', { checklistId, itemId: itemIds[2], text: 'yes' })).toEqual([404, 'not_a_bot_question'])
    expect(await fromPhone(phone, 'POST', '/api/phone/checklist-items/answer', { checklistId, itemId: itemIds[3], text: 'yes' })).toEqual([404, 'not_a_bot_question'])
    expect(botSessions(userDataDir, 'hushed')).toHaveLength(0)
    const unanswered = readConfig(userDataDir).checklists.find((cl: any) => cl.id === checklistId).items
    expect(unanswered[2].answer).toBeUndefined()
    expect(unanswered[3].answer).toBeUndefined()
    await shot(phone, 'list-light')
    await phone.evaluate(() => localStorage.setItem('phone-theme', 'dark'))
    await phone.reload()
    await expect(phone.getByTestId('phone-bots')).toBeVisible({ timeout: 15_000 })
    await shot(phone, 'list-dark')
    await phone.evaluate(() => localStorage.setItem('phone-theme', 'light'))
    await phone.reload()
    await expect(phone.getByTestId('phone-bots')).toBeVisible({ timeout: 15_000 })

    // a tap on the awake bot: its session in Chat
    await tap(cdp, phone, botRow('awake'))
    await expect.poll(() => new URL(phone.url()).searchParams.get('session')).toBe(awakeSession)
    await expect(phone.locator(`[data-testid="chat-view"][data-session-id="${awakeSession}"]`)).toBeVisible({ timeout: 15_000 })

    // a tap on the asleep bot: one session opened in its home, in Chat
    await phone.goto(`${base}/`)
    await expect(phone.locator(botRow('sleepy'))).toBeVisible({ timeout: 15_000 })
    expect(botSessions(userDataDir, 'sleepy')).toHaveLength(0)
    await tap(cdp, phone, botRow('sleepy'))
    await expect.poll(() => botSessions(userDataDir, 'sleepy').length, { timeout: 30_000 }).toBe(1)
    const sleepySession = botSessions(userDataDir, 'sleepy')[0].id as string
    expect(readConfig(userDataDir).workspaces.find((w: any) => (w.sessions ?? []).some((s: any) => s.id === sleepySession)).path).toBe(path.join(home, 'bots', 'sleepy'))
    await expect.poll(() => new URL(phone.url()).searchParams.get('session'), { timeout: 15_000 }).toBe(sleepySession)
    await expect(phone.locator(`[data-testid="chat-view"][data-session-id="${sleepySession}"]`)).toBeVisible({ timeout: 15_000 })
    // the Mac's row woke too
    await expect(page.locator('[data-sidebar-bot="sleepy"]')).toHaveAttribute('data-state', 'awake', { timeout: 15_000 })
    // a second tap: the same session
    await phone.goto(`${base}/`)
    await expect(phone.locator(botRow('sleepy'))).not.toHaveAttribute('data-asleep', 'true', { timeout: 15_000 })
    await tap(cdp, phone, botRow('sleepy'))
    await expect.poll(() => new URL(phone.url()).searchParams.get('session')).toBe(sleepySession)
    await phone.waitForTimeout(1500)
    expect(botSessions(userDataDir, 'sleepy')).toHaveLength(1)

    // the to-do count: awake's one item, read only; its part folds and stays folded for the next bot's sheet (d1831b21)
    await phone.goto(`${base}/`)
    await expect(phone.locator(todo('awake'))).toBeVisible({ timeout: 15_000 })
    await tap(cdp, phone, todo('awake'))
    const upNext = phone.getByTestId('phone-bot-part-up-next')
    await expect(upNext).toContainText('Up next (1)')
    await expect(upNext.getByTestId('phone-bot-todo-row')).toContainText('#2 Pick a day')
    await shot(phone, 'todo-light')
    await tap(cdp, phone, '[data-testid="phone-bot-part-up-next"] button')
    await expect(upNext.getByTestId('phone-bot-todo-row')).toHaveCount(0)
    await tap(cdp, phone, '[data-testid="phone-bot-questions-close"]')
    await tap(cdp, phone, needs('sleepy'))
    await expect(upNext).toHaveAttribute('data-folded', 'true')
    await expect(upNext).toContainText('Up next (0)')
    await tap(cdp, phone, '[data-testid="phone-bot-questions-close"]')

    // the amber count: sleepy's question, answered with a quick reply
    await phone.goto(`${base}/`)
    await expect(phone.locator(needs('sleepy'))).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('[data-sidebar-bot="sleepy"] [data-sidebar-bot-needs]')).toBeVisible()
    await tap(cdp, phone, needs('sleepy'))
    const sheet = phone.getByTestId('phone-bot-questions')
    await expect(sheet).toBeVisible()
    await expect(sheet.getByTestId('phone-bot-question-text')).toHaveText('Which colour for the cover?')
    await expect(sheet.getByTestId('phone-bot-reply')).toHaveText(['Blue', 'Red'])
    const sheetBox = await sheet.boundingBox()
    expect(sheetBox!.y).toBeGreaterThanOrEqual(0)
    expect(sheetBox!.y + sheetBox!.height).toBeLessThanOrEqual(845)
    await shot(phone, 'questions-light')
    // Back closes the sheet, and the page stays where it was (r2)
    const listUrl = phone.url()
    await phone.evaluate(() => window.history.back())
    await expect(sheet).toHaveCount(0)
    expect(phone.url()).toBe(listUrl)
    await expect(phone.getByTestId('phone-bots')).toBeVisible()
    // the keyboard up (Chrome shrinks the page to 416): the answer box and its send button stay above it (r2)
    await tap(cdp, phone, needs('sleepy'))
    await expect(sheet).toBeVisible()
    await phone.getByTestId('phone-bot-answer-input').focus()
    await metrics(cdp, 416)
    await expect.poll(() => phone.evaluate(() => window.innerHeight)).toBe(416)
    for (const selector of ['[data-testid="phone-bot-answer-input"]', '[data-testid="phone-bot-answer-send"]', '[data-testid="phone-bot-questions-close"]']) {
        await expect.poll(async () => {
            const box = await phone.locator(selector).boundingBox()
            return !!box && box.y >= 0 && box.y + box.height <= 416
        }, { message: `${selector} above the keyboard` }).toBe(true)
    }
    await shot(phone, 'questions-keyboard')
    await phone.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await metrics(cdp, 844)
    await expect.poll(() => phone.evaluate(() => window.innerHeight)).toBe(844)
    await tap(cdp, phone, '[data-testid="phone-bot-reply"]')
    await expect(sheet.getByTestId('phone-bot-questions-empty')).toBeVisible({ timeout: 10_000 })
    const item = readConfig(userDataDir).checklists.find((cl: any) => cl.id === checklistId).items[0]
    expect(item.answer).toMatchObject({ text: 'Blue', client: 'phone' })
    expect(item.status).toBe('working')
    await expect(page.locator('[data-sidebar-bot="sleepy"] [data-sidebar-bot-needs]')).toHaveCount(0, { timeout: 10_000 })
    await tap(cdp, phone, '[data-testid="phone-bot-questions-close"]')
    await expect(sheet).toHaveCount(0)
    expect(await phone.evaluate(() => window.history.state)).not.toBe('phone-bot-questions')
    await expect(phone.locator(needs('sleepy'))).toHaveCount(0, { timeout: 10_000 })

    // answered on the Mac while the phone's sheet is open: the phone's answer is refused in a line
    expect((await api('POST', `/v1/checklists/${checklistId}/items/2`, { ask: { text: 'Which day?', replies: ['Monday'] } })).status).toBe(200)
    await expect(phone.locator(needs('awake'))).toHaveText('1', { timeout: 10_000 })
    await tap(cdp, phone, needs('awake'))
    await expect(sheet.getByTestId('phone-bot-question-text')).toHaveText('Which day?')
    expect((await api('POST', `/v1/checklists/${checklistId}/items/2/answer`, { text: 'Tuesday' })).status).toBe(200)
    await tap(cdp, phone, '[data-testid="phone-bot-reply"]')
    await expect(sheet.getByTestId('phone-bot-answer-problem')).toBeVisible({ timeout: 10_000 })
    expect(readConfig(userDataDir).checklists.find((cl: any) => cl.id === checklistId).items[1].answer.text).toBe('Tuesday')
    await tap(cdp, phone, '[data-testid="phone-bot-questions-close"]')

    // a view-only device: the rows, no wake, the routes refuse it
    await page.locator('[title^="Settings"]').first().click()
    await page.getByTestId('settings-category-phone').click()
    await page.getByTestId('phone-pair-watch').click()
    const watchCode = (await page.getByTestId('phone-pair-code-mac').textContent())!.replace(/\D/g, '')
    await page.keyboard.press('Escape')
    const { phone: watch, cdp: watchCdp } = await openPhone(app, `${base}/`, 't741-watch', false)
    await watch.getByTestId('phone-pair-code').fill(watchCode)
    await watch.getByTestId('phone-pair-submit').click()
    expect(await watch.evaluate(async () => (await (await fetch('/api/phone/me')).json()).role)).toBe('watch')
    await watch.goto(`${base}/`)
    await expect(watch.locator(botRow('awake'))).toBeVisible({ timeout: 15_000 })
    expect((await api('POST', '/v1/bots', { name: 'later', command: agentFor('later') })).status).toBe(201)
    await tap(watchCdp, watch, '[data-testid="phone-settings-button"]')
    await tap(watchCdp, watch, '[data-testid="phone-setting-asleep-bots"]')
    await tap(watchCdp, watch, '[data-testid="phone-settings-button"]')
    await expect(watch.locator(botRow('later'))).toHaveAttribute('data-asleep', 'true', { timeout: 10_000 })
    await expect(watch.locator(botRow('later')).getByTestId('phone-bot-sub')).toHaveText('Asleep')
    await tap(watchCdp, watch, botRow('later'))
    await expect(watch.getByTestId('phone-bot-problem')).toBeVisible()
    const refused = await watch.evaluate(async ({ id }) => {
        const post = (route: string, body: unknown) => fetch(route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.status)
        return [await post('/api/phone/bots/later/open', {}), await post('/api/phone/checklist-items/answer', { checklistId: id, itemId: 'x', text: 'y' })]
    }, { id: checklistId })
    expect(refused).toEqual([403, 403])
    await watch.waitForTimeout(1000)
    expect(botSessions(userDataDir, 'later')).toHaveLength(0)

    // «Show Bots» off on the Mac: no group
    expect((await api('PATCH', '/v1/settings', { showBots: false })).status).toBe(200)
    await expect(phone.getByTestId('phone-bots')).toHaveCount(0, { timeout: 10_000 })
    expect(await fromPhone(phone, 'GET', '/api/phone/bots/sleepy/questions')).toEqual([404, 'unknown_bot'])
    expect(await fromPhone(phone, 'POST', '/api/phone/bots/sleepy/open')).toEqual([404, 'unknown_bot'])
})

test('T1789 phone: remote bots by Mac, folded questions, existing chat only and no remote reads outside the list', async () => {
    const home = tempDir('climanger-t1789-')
    const status = path.join(home, 'status.json')
    fs.writeFileSync(status, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'studio.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    const project = path.join(home, 'Forest')
    fs.mkdirSync(project)
    const dir = path.join(home, 'claude', 'projects', claudeProjectSlug(project))
    fs.mkdirSync(dir, { recursive: true })
    const sessions = ['Lake trail', 'Forest notes'].map((name, i) => {
        const conv = `00000000-0000-4000-8000-00000000178${i}`
        const transcript = path.join(dir, conv + '.jsonl')
        fs.writeFileSync(transcript, '')
        return { id: 'trail-' + i, name, cliToolName: 'claude', cliSessionId: conv, cliCommand: `node ${MOCK} --transcript ${transcript}` }
    })
    ctx = await launchAppWithWorkspaces([{ id: 'forest', path: project, name: 'Forest', sessions }], {
        settings: { phone: { enabled: true, port: 0 }, showHomeWorkspace: false, showSessionStatus: true },
        env: { CLIMANAGER_HOME: path.join(home, 'app'), CLAUDE_CONFIG_DIR: path.join(home, 'claude'), CLIMANAGER_PHONE_TAILSCALE_STATUS: status }
    })
    const { app, page } = ctx
    await expect.poll(() => page.evaluate(() => window.api.getPhoneState().then(s => s.running))).toBe(true)
    const base = `http://127.0.0.1:${(await page.evaluate(() => window.api.getPhoneState())).port}/`
    const { phone, cdp } = await openPhone(app, base, 't1789')
    await phone.addInitScript(() => {
        localStorage.setItem('phone-chat-settings', JSON.stringify({ showAsleepBots: true }))
        const read = window.fetch.bind(window)
        window.fetch = async (...args) => {
            const res = await read(...args)
            const url = new URL(res.url)
            if (url.pathname.startsWith('/api/phone/bots/')) sessionStorage.setItem('botAction', url.pathname)
            if (url.pathname !== '/api/phone/sessions') return res
            const list = await res.json()
            const remote = url.searchParams.get('remoteBots') === '1'
            sessionStorage.setItem('lastList', remote ? 'remote' : 'local')
            if (!remote) return Response.json(list)
            if (sessionStorage.getItem('apiOff')) return Response.json({ ...list, remoteBotsApiOff: true })
            list.remoteBots = ['Trail guide', 'Trail guide', 'Weather', 'Photos', 'Plants', 'Weekend', 'Field notes', 'Maps'].map((displayName, i) => ({
                name: i < 2 ? 'guide' : 'bot-' + i, displayName, hostName: i === 1 ? 'Studio' : 'Mini', hostId: i === 1 ? 'studio' : 'mini',
                sessionId: i < 2 ? 'trail-' + i : null, state: i < 2 ? (i ? 'waiting' : 'working') : undefined,
                unavailable: i < 2 ? undefined : i === 2 ? 'not_shown' : i === 3 ? 'offline' : 'asleep',
                needsYou: i === 1 ? 2 : 0, todo: 0
            }))
            if (sessionStorage.getItem('mixed')) {
                list.bots = [{ name: 'guide', sessionId: null, needsYou: 1, todo: 0 }]
                list.remoteBotProblems = [{ hostId: 'desk', hostName: 'Desk', reason: 'offline' }]
            }
            return Response.json(list)
        }
    })
    const toggle = '[data-testid="phone-bots-toggle"]'
    const group = phone.getByTestId('phone-bots')
    const rows = group.getByTestId('phone-bot-row')
    const capture = async (name: string) => {
        const folder = process.env.T1789_SHOTS
        if (!folder) return
        fs.mkdirSync(folder, { recursive: true })
        await phone.waitForTimeout(220)
        await phone.screenshot({ path: path.join(folder, name + '.png'), scale: 'css' })
    }
    for (const theme of ['dark', 'light']) {
        for (const width of [344, 390]) {
            await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: width === 344 ? 758 : 844, deviceScaleFactor: 1, mobile: true })
            await phone.evaluate(value => localStorage.setItem('phone-theme', value), theme)
            await phone.reload()
            await expect(rows).toHaveCount(8)
            await expect(phone.locator('html')).toHaveAttribute('data-phone-theme', theme)
            await expect(rows.nth(0)).toContainText('Mini')
            await expect(rows.nth(1)).toContainText('Studio')
            await expect(rows.nth(2)).toContainText('Not shown here')
            await expect(rows.nth(3)).toContainText('Offline')
            await expect(rows.nth(4)).toContainText('Asleep')
            for (const i of [2, 3, 4]) await expect(rows.nth(i)).toBeDisabled()
            await expect(group.getByTestId('phone-bot-needs')).toHaveCount(0)
            expect(await group.evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0)
            await capture(`${theme}-${width}-bots`)
            await tap(cdp, phone, toggle)
            await expect(rows).toHaveCount(0)
            await phone.reload()
            await expect(phone.locator(toggle)).toHaveAttribute('aria-expanded', 'false')
            await expect(group.locator('[data-bots-view="bots"] [aria-label="2 waiting"]')).toHaveText('2')
            await capture(`${theme}-${width}-fold`)
            await tap(cdp, phone, toggle)
            await expect(rows).toHaveCount(8)
        }
    }
    await phone.evaluate(() => sessionStorage.setItem('apiOff', 'true'))
    await phone.reload()
    await expect(group.locator('.phone-bot-problem')).toHaveText(['This Mac’s Control API is off, so bots on other Macs are not read.'])
    await capture('api-off')
    await phone.evaluate(() => {
        sessionStorage.removeItem('apiOff')
        sessionStorage.setItem('mixed', 'true')
    })
    await phone.reload()
    await expect(rows).toHaveCount(9)
    await expect(group.locator('.phone-bot-problem')).toHaveText(['Desk — Offline'])
    await expect(group.locator('[data-bots-view="bots"] [aria-label="3 waiting"]')).toHaveText('3')
    await tap(cdp, phone, toggle)
    await expect(group.locator('[data-bots-view="bots"] [aria-label="3 waiting"]')).toHaveText('3')
    await tap(cdp, phone, toggle)
    await capture('mixed')
    await rowsStandStill(phone)
    await tap(cdp, phone, botRow('guide') + '[data-host-id="studio"]')
    await expect(phone).toHaveURL(base + '?session=trail-1&view=chat')
    await expect(phone.getByTestId('phone-lens-chat')).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(() => phone.evaluate(() => sessionStorage.getItem('lastList'))).toBe('local')
    await tap(cdp, phone, '[data-testid="phone-menu-button"]')
    await expect(rows).toHaveCount(9)
    await rowsStandStill(phone)
    await tap(cdp, phone, botRow('guide') + '[data-host-id="mini"]')
    await expect(phone).toHaveURL(base + '?session=trail-0&view=chat')
    expect(await phone.evaluate(() => sessionStorage.getItem('botAction'))).toBeNull()
})

test('T2020 app, phone, REST and MCP keep two different decisions separate', async () => {
    const home = tempDir('t2020-home-')
    const fake = fakeAgentShell(tempDir('t2020-shell-'))
    const statusFile = path.join(home, 'status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'test.example.com.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    ctx = await launchAppWithWorkspaces([{ id: 'ws', name: 'Release', path: tempDir('t2020-work-'), sessions: [{ id: 'local', name: 'Local' }] }], {
        settings: { controlApi: { enabled: true, port: 0 }, phone: { enabled: true, port: 0 }, showHomeWorkspace: false },
        env: { CLIMANAGER_HOME: home, CLAUDE_CONFIG_DIR: tempDir('t2020-agent-'), CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile, ...fake.env }
    })
    const { app, page } = ctx
    await expect.poll(() => fs.existsSync(path.join(home, 'control-api.json'))).toBe(true)
    const api = apiFor(home)
    await expectFakeAgents(api, 'local', fake.bin)
    await expect.poll(() => page.evaluate(() => window.api.getPhoneState().then(s => s.running))).toBe(true)
    const { phone } = await openPhone(app, `http://127.0.0.1:${(await page.evaluate(() => window.api.getPhoneState())).port}/`, 't2020')
    expect((await api('POST', '/v1/bots', { name: 'review', command: path.join(fake.bin, 'claude') })).status).toBe(201)
    for (const source of ['app', 'phone', 'REST', 'MCP']) {
        const items = ['Deploy API', 'Drop old production table'].map(text => ({ text, assignee: 'bot:review' }))
        const made = await api('POST', '/v1/checklists', { title: source, items })
        expect(made.status).toBe(201)
        const { id, items: [first, second] } = made.json.checklist
        const route = `/v1/checklists/${id}`
        for (const n of [1, 2]) expect((await api('POST', `${route}/items/${n}`, { ask: { text: 'Proceed?', replies: ['Yes', 'No'] } })).status).toBe(200)
        const answer = async (n: number, itemId: string, text: string) => {
            if (source === 'app') {
                expect((await page.evaluate(a => window.api.answerChecklistItem(a.id, a.itemId, a.text), { id, itemId, text })).ok).toBe(true)
            } else if (source === 'phone') {
                expect((await fromPhone(phone, 'POST', '/api/phone/checklist-items/answer', { checklistId: id, itemId, text }))[0]).toBe(200)
            } else if (source === 'REST') {
                expect((await api('POST', `${route}/items/${n}/answer`, { text })).status).toBe(200)
            } else {
                const result = await api('POST', '/mcp', { jsonrpc: '2.0', id: n, method: 'tools/call', params: {
                    name: 'checklist_answer', arguments: { checklist: id, item: n, text }
                } })
                expect(result.json.result.content).toBeTruthy()
                expect(result.json.result.isError).not.toBe(true)
            }
        }
        if (source === 'app') {
            const ask = (await api('GET', route)).json.checklist.items[0].ask
            const mark = await page.evaluate(a => window.api.answerChecklistItem(a.id, a.itemId, 'In session', a.askId, 'record'), { id, itemId: first.id, askId: ask.id })
            expect(mark.ok).toBe(true)
            const marked = (await api('GET', route)).json.checklist.items
            expect(marked[0].answer).toMatchObject({ recordedInSession: true, wake: null })
            expect(marked[1].answer).toBeNull()
            const reopened = await page.evaluate(async a => {
                const list = (await window.api.getChecklists()).find(c => c.id === a.id)!
                return window.api.reopenChecklistQuestion(a.id, a.itemId, list.items[0].answer!.id!)
            }, { id, itemId: first.id })
            expect(reopened.ok).toBe(true)
            expect((await api('GET', route)).json.checklist.items[0]).toMatchObject({ ask, status: 'needs_you', answer: null })
        }
        await answer(1, first.id, 'Yes')
        const next = (await api('GET', route)).json.checklist.items[1]
        expect.soft(next, source).toMatchObject({ status: 'needs_you', answer: null })
        if (next.status !== 'needs_you') continue
        await answer(2, second.id, 'No')
        expect((await api('GET', route)).json.checklist.items.map((item: { answer: { text: string } }) => item.answer.text)).toEqual(['Yes', 'No'])
    }
})

test('T2053 phone List switches between bots and leads on a view-only device', async () => {
    const home = tempDir('climanger-t2053-')
    const status = path.join(home, 'status.json')
    fs.writeFileSync(status, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'studio.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    ctx = await launchAppWithWorkspaces([{ id: 'studio', name: 'Studio', path: home, sessions: [
        { id: 'trip', role: 'lead', name: 'Trip planning' },
        { id: 'inn', name: 'Lodging' },
        { id: 'film', role: 'lead', name: 'Film', cliToolName: 'claude' }
    ] }], {
        settings: { phone: { enabled: true, port: 0 }, showHomeWorkspace: false, showSessionStatus: true },
        config: { sessionRelations: [{ from: 'trip', to: 'inn', kind: 'opened', at: 1 }] },
        env: { CLIMANAGER_HOME: path.join(home, 'app'), CLIMANAGER_PHONE_TAILSCALE_STATUS: status }
    })
    const { app, page } = ctx
    await expect.poll(() => page.evaluate(() => window.api.getPhoneState().then(s => s.running))).toBe(true)
    const base = `http://127.0.0.1:${(await page.evaluate(() => window.api.getPhoneState())).port}/`
    await page.locator('[title^="Settings"]').first().click()
    await page.getByTestId('settings-category-phone').click()
    await page.getByTestId('phone-pair-watch').click()
    const watchCode = (await page.getByTestId('phone-pair-code-mac').textContent())!.replace(/\D/g, '')
    await page.keyboard.press('Escape')
    const { phone, cdp } = await openPhone(app, base, 't2053', false)
    await phone.getByTestId('phone-pair-code').fill(watchCode)
    await phone.getByTestId('phone-pair-submit').click()
    await expect.poll(() => phone.evaluate(async () => (await (await fetch('/api/phone/me')).json()).role)).toBe('watch')
    await phone.goto(base)
    await phone.addInitScript(() => {
        const read = window.fetch.bind(window)
        window.fetch = async (...args) => {
            const res = await read(...args)
            const route = new URL(res.url).pathname
            if (route === '/api/phone/me') return Response.json({ ...await res.json(), macName: sessionStorage.noMac ? undefined : 'Studio' })
            if (route !== '/api/phone/sessions') return res
            const data = await res.json()
            data.sessions.find((s: { id: string }) => s.id === 'trip').state = 'waiting'
            if (sessionStorage.noLeads) data.leads = []
            if (!sessionStorage.noBots) {
                data.bots = [{ name: 'atlas', sessionId: null, needsYou: 2, todo: 4 }]
                data.remoteBots = [{ name: 'brook', displayName: 'The very long name of the planning assistant', hostId: 'north', hostName: 'The long name of a remote computer', sessionId: null, needsYou: 10, todo: 0, unavailable: 'asleep' }]
            }
            return Response.json(data)
        }
    })
    const section = phone.getByTestId('phone-bots')
    const bots = '[data-bots-view="bots"]'
    const leads = '[data-bots-view="leads"]'
    const toggle = '[data-testid="phone-bots-toggle"]'
    const lead = '[data-phone-lead="trip"]'
    for (const theme of ['light', 'dark']) {
        for (const width of [344, 390]) {
            const shot = async (view: string) => {
                if (!process.env.T2053_SHOTS || (process.env.T2053_LEADS_ONLY && view !== 'leads')) return
                await phone.waitForTimeout(200)
                await phone.screenshot({ path: path.join(process.env.T2053_SHOTS, `phone-${view}-${width}-${theme}.png`), scale: 'css' })
            }
            await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 780, deviceScaleFactor: 1, mobile: true })
            await phone.evaluate(value => localStorage.setItem('phone-theme', value), theme)
            await phone.reload()
            await expect(section.getByTestId('phone-bot-row')).toHaveCount(2)
            if (process.env.T2053_BEFORE) {
                await shot('before')
                continue
            }
            await expect(section.locator('.phone-bot-sub .phone-host-tag')).toHaveText(['Studio', 'The long name of a remote computer'])
            await expect(section.locator(bots)).toHaveText('Bots12')
            await expect(section.locator(leads)).toContainText('1')
            expect(await section.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
            for (const target of [bots, leads, toggle]) expect((await section.locator(target).boundingBox())!.height).toBeGreaterThanOrEqual(44)
            await shot('bots')
            await tap(cdp, phone, leads)
            await expect(section.locator(lead)).toContainText('1 below')
            await expect(section.locator(leads)).toHaveText('Leads1')
            await expect(section.locator(bots)).toContainText('12')
            await shot('leads')
            await tap(cdp, phone, toggle)
            await expect(section.locator(lead)).toBeHidden()
            await expect(section.locator(leads)).toContainText('1')
            await phone.reload()
            await expect(section.locator(leads)).toHaveAttribute('aria-pressed', 'true')
            await tap(cdp, phone, toggle)
            await tap(cdp, phone, bots)
        }
    }
    await expect(section.locator(leads)).toBeVisible({ timeout: 1500 })
    await phone.evaluate(() => { sessionStorage.noMac = '1' })
    await phone.reload()
    await expect(section.getByTestId('phone-bot-row')).toHaveCount(2)
    await expect(section.locator('.phone-host-tag')).toHaveCount(1)
    await phone.evaluate(() => { sessionStorage.noLeads = '1' })
    await phone.reload()
    await tap(cdp, phone, leads)
    await expect(section).toContainText('No leads yet')
    await expect.soft(section).toContainText('On the Mac: session menu › Role › Lead', { timeout: 1000 })
    await tap(cdp, phone, bots)
    await phone.evaluate(() => { delete sessionStorage.noLeads; sessionStorage.noBots = '1' })
    await phone.reload()
    await tap(cdp, phone, leads)
    await tap(cdp, phone, lead)
    await expect(phone).toHaveURL(base)
    await phone.waitForTimeout(550)
    await tap(cdp, phone, lead)
    await expect(phone).toHaveURL(base + '?session=trip&view=terminal')

    const driver = await openPhone(app, base, 't2053-drive')
    await tap(driver.cdp, driver.phone, leads)
    await driver.phone.waitForTimeout(550)
    await tap(driver.cdp, driver.phone, '[data-phone-lead="film"]')
    await expect(driver.phone).toHaveURL(base + '?session=film&view=chat')
    const composer = driver.phone.getByTestId('chat-composer')
    await expect(composer).toBeVisible()
    await driver.phone.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
    await expect(composer).not.toBeFocused({ timeout: 1000 })
})

test('T2053 Mac status off keeps bot questions on both devices and leaves phone dots and lead counts on', async () => {
    const home = tempDir('climanger-t2053-status-')
    const status = path.join(home, 'status.json')
    fs.writeFileSync(status, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'studio.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    const atlas = path.join(home, 'bots', 'atlas')
    fs.mkdirSync(atlas, { recursive: true })
    fs.writeFileSync(path.join(atlas, 'SOUL.md'), 'Atlas')
    const agent = `node ${path.join(REPO_ROOT, 'scripts/mock-cli/agent-mock.cjs')} --box --work-ms 2500`
    ctx = await launchAppWithWorkspaces([
        { id: 'studio', name: 'Studio', sessions: [{ id: 'home', name: 'Home' }, { id: 'plan', name: 'Plan', role: 'lead', cliToolName: 'claude', initialCommand: agent }] },
        { id: 'atlas-home', name: 'Atlas', path: atlas, sessions: [{ id: 'bot', name: 'Atlas', bot: 'atlas' }] }
    ], {
        settings: { showSessionStatus: false, markUnseenDone: false, showHomeWorkspace: false, phone: { enabled: true, port: 0 }, controlApi: { enabled: true, port: 0 } },
        env: { CLIMANAGER_HOME: home, CLIMANAGER_PHONE_TAILSCALE_STATUS: status }
    })
    const { app, page } = ctx
    await setMainWindowSeen(ctx, true)
    await expect.poll(() => page.evaluate(() => window.api.getPhoneState().then(s => s.running))).toBe(true)
    await expect.poll(() => fs.existsSync(path.join(home, 'control-api.json'))).toBe(true)
    const api = apiFor(home)
    const list = await api('POST', '/v1/checklists', { title: 'Plan', items: [{ text: 'Pick a day', assignee: 'bot:atlas' }] })
    expect((await api('POST', `/v1/checklists/${list.json.checklist.id}/items/1`, { ask: { text: 'Which day?' } })).status).toBe(200)
    await page.locator('[data-session-item="home"]').first().click()
    const base = `http://127.0.0.1:${(await page.evaluate(() => window.api.getPhoneState())).port}/`
    const { phone, cdp } = await openPhone(app, base, 't2053-status')
    await expect.poll(() => termText(page, 'plan'), { timeout: 15000 }).toContain('❯')
    await writeToTerminal(page, 'plan', 'ASK\r')
    await expect(phone.locator('[data-status-pill="waiting"]')).toHaveAttribute('data-count', '1', { timeout: 15000 })

    const bots = '[data-bots-view="bots"]'
    const leads = '[data-bots-view="leads"]'
    const sidebar = page.locator('[data-sidebar-bots]')
    await expect(sidebar.locator('[data-sidebar-bot-needs]')).toHaveText('1')
    await expect(sidebar.locator(leads)).toHaveText('Leads')
    await sidebar.locator(leads).click()
    await expect(sidebar.locator('[data-sidebar-lead="plan"]')).toBeVisible()
    await expect(sidebar.locator('[data-session-status]')).toHaveCount(0)
    await expect.soft(sidebar.locator(bots)).toHaveText('Bots1', { timeout: 1000 })

    const group = phone.getByTestId('phone-bots')
    await expect.soft(group.locator(botRow('atlas') + ' .phone-dot')).toBeVisible({ timeout: 1000 })
    await expect.soft(group.locator(leads)).toHaveText('Leads1', { timeout: 1000 })
    await tap(cdp, phone, leads)
    await expect.soft(group.locator('[data-phone-lead="plan"] .phone-dot-waiting')).toBeVisible({ timeout: 1000 })
    await expect.soft(group.locator(bots)).toHaveText('Bots1', { timeout: 1000 })
})
