import { test, expect, type CDPSession, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult, REPO_ROOT, resizeMainWindow, setMainWindowSeen, termText, writeToTerminal } from './helpers'

/**
 * T497 — mobile-ux-1217 on a 390×844 touch phone (CDP touch, scale 2) let in as the Mac's owner.
 *
 *  1. A waiting row answers its question from the list: the Chat card's one-tap choices under the question
 *     (`1. 빨강 · 2. 파랑 · 4. Chat about this` — the typed row left to the card), each a finger's 44px, inside the
 *     phone; a tap answers on the Mac (chat-mock prints `CHOSE: 파랑`) and the row stops waiting. A permission question
 *     gets no choices: the card shows the command it allows.
 *  2. The session header says the state in words on its own line, and «Reconnecting to the Mac…» stays in sight with
 *     a long name — a strip between the header and the chat, as the list says it: before, it was appended to the name and cut off
 *     (68 of 166 px shown — the capture's measure).
 *  3. Terminal → Chat on a question screen says nothing: before, «There is text you were writing in the terminal
 *     (more than one line)» came up, the menu read as a draft.
 *
 * Fails on the code before it (CLIMANAGER_TEST_APP_ROOT at that build): no choices, the mark out of sight, the notice.
 * `T497_SHOTS=<dir>` + `T497_LABEL` save 390 captures before the checks.
 */

const SHOTS = process.env.T497_SHOTS
const LABEL = process.env.T497_LABEL ?? 'after'
const OWNER = 'owner-t497@example.com'
const CHAT = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const slug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')
const conv = (n: number): string => `00000000-0000-4000-8000-0000000c497${n}`
const LONG = 's-t497-long'
const QUESTION = 's-t497-question'
const PERMISSION = 's-t497-permission'
const LONG_NAME = '결제 모듈 환불 반올림 버그 고치고 PR 설명 쓰기'

let result: LaunchResult | null = null
const tempDirs: string[] = []
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

async function launch(): Promise<{ ctx: LaunchResult; port: number }> {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t497-'))
    tempDirs.push(home)
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const tdir = path.join(claudeDir, 'projects', slug(project))
    fs.mkdirSync(tdir, { recursive: true })
    const files = [1, 2, 3].map((n) => path.join(tdir, `${conv(n)}.jsonl`))
    const at = '2026-12-17T09:00:00.000Z'
    fs.writeFileSync(files[0], [
        JSON.stringify({ type: 'user', uuid: 'u1', parentUuid: null, timestamp: at, message: { role: 'user', content: [{ type: 'text', text: '환불 버그 고쳐줘' }] } }),
        JSON.stringify({ type: 'assistant', uuid: 'a1', parentUuid: 'u1', timestamp: at, message: { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: '고쳤습니다.' }] } })
    ].join('\n') + '\n')
    fs.writeFileSync(files[1], '')
    fs.writeFileSync(files[2], '')
    const statusFile = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    result = await launchAppWithWorkspaces(
        [{
            id: 'ws-t497',
            name: 'T497 project',
            path: project,
            sessions: [
                { id: LONG, name: LONG_NAME, cliSessionId: conv(1), cliToolName: 'claude', cliCommand: `node ${CHAT} --transcript ${files[0]} --continue` },
                { id: QUESTION, name: 'T497 question', cliSessionId: conv(2), cliToolName: 'claude', cliCommand: `node ${CHAT} --transcript ${files[1]}` },
                { id: PERMISSION, name: 'T497 permission', cliSessionId: conv(3), cliToolName: 'claude', cliCommand: `node ${CHAT} --transcript ${files[2]}` }
            ]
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
    for (const id of [LONG, QUESTION, PERMISSION]) await expect.poll(async () => (await termText(ctx.page, id)).includes('Claude Code (mock)'), { timeout: 30_000 }).toBe(true)
    return { ctx, port }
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
    }, { url, partition: 't497-phone', owner: OWNER })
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

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(500)
    await page.screenshot({ path: path.join(SHOTS, `${LABEL}-${name}.png`) })
}

const row = (id: string) => `[data-testid="phone-session-row"][data-session-id="${id}"]`
const answers = (id: string) => `[data-testid="phone-row-answers"][data-session-id="${id}"]`

test('T497 app: a waiting row answers its question from the list, in one tap', async () => {
    test.setTimeout(180_000)
    const { ctx, port } = await launch()
    const { app, page } = ctx
    await writeToTerminal(page, QUESTION, 'QUESTION\r')
    await writeToTerminal(page, PERMISSION, 'ASK\r')
    const { phone, cdp } = await openPhone(app, `http://127.0.0.1:${port}/`)
    await expect(phone.locator(row(QUESTION))).toHaveAttribute('data-state', 'waiting', { timeout: 20_000 })
    await expect(phone.locator(row(PERMISSION))).toHaveAttribute('data-state', 'waiting', { timeout: 20_000 })
    await phone.waitForTimeout(1500)
    await shot(phone, 'list-answers')

    const choices = phone.locator(`${answers(QUESTION)} [data-testid="phone-row-answer"]`)
    await expect(choices).toHaveText(['1. 빨강', '2. 파랑', '4. Chat about this'], { timeout: 15_000 })
    for (const box of await choices.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON() as DOMRect))) {
        expect(box.height).toBeGreaterThanOrEqual(44)
        expect(box.right).toBeLessThanOrEqual(390)
    }
    // the choices sit under their own row, not over another
    const rowBox = (await phone.locator(row(QUESTION)).boundingBox())!
    const answersBox = (await phone.locator(answers(QUESTION)).boundingBox())!
    expect(answersBox.y).toBeGreaterThanOrEqual(rowBox.y + rowBox.height - 1)

    // the phone's own switch hides them (review 12-17: «choosable»), and brings them back
    await phone.getByTestId('phone-settings-button').click()
    await phone.getByTestId('phone-setting-row-answers').uncheck()
    await expect(phone.locator(answers(QUESTION))).toHaveCount(0)
    await expect(phone.locator(row(QUESTION))).toHaveAttribute('data-state', 'waiting')
    await shot(phone, 'list-answers-off')
    await phone.getByTestId('phone-setting-row-answers').check()
    await phone.getByTestId('phone-settings-button').click()
    await expect(choices).toHaveCount(3)
    await tapAt(cdp, phone, phone.locator(`${answers(QUESTION)} [data-testid="phone-row-answer"]`).nth(1))
    await expect.poll(() => termText(page, QUESTION), { timeout: 15_000 }).toContain('CHOSE: 파랑')
    await expect(phone.locator(row(QUESTION))).not.toHaveAttribute('data-state', 'waiting', { timeout: 15_000 })
    await expect(phone.locator(answers(QUESTION))).toHaveCount(0)

    // a permission question is the card's: it shows the command being allowed — no choices on its row
    await expect(phone.locator(row(PERMISSION))).toHaveAttribute('data-state', 'waiting')
    await expect(phone.locator(answers(PERMISSION))).toHaveCount(0)
    expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    expect(await termText(page, PERMISSION)).not.toContain('CHOSE:')
    // the phone stayed on its list: nothing opened
    await expect(phone.getByTestId('phone-session')).toHaveCount(0)
})

test('T497 app: the header says the state in words, and «Reconnecting» stays in sight with a long name', async () => {
    test.setTimeout(180_000)
    const { ctx, port } = await launch()
    const { app, page } = ctx
    await writeToTerminal(page, QUESTION, 'QUESTION\r')
    const { phone, cdp } = await openPhone(app, `http://127.0.0.1:${port}/`)
    await expect(phone.locator(row(QUESTION))).toHaveAttribute('data-state', 'waiting', { timeout: 20_000 })
    await tapAt(cdp, phone, phone.locator(row(QUESTION)))
    await expect(phone.getByTestId('phone-session')).toHaveAttribute('data-session-id', QUESTION, { timeout: 10_000 })
    await expect(phone.getByTestId('phone-header-status')).toHaveText('Needs you', { timeout: 10_000 })

    await tapAt(cdp, phone, phone.getByTestId('phone-menu-button'))
    // the settings menu opened in the drawer (86vw over a session) stays inside the drawer — on a borrowed Galaxy M15 it
    // ran off the left edge, cutting the Light/Dark switch and the checkboxes
    await tapAt(cdp, phone, phone.getByTestId('phone-settings-button'))
    const inDrawer = await phone.getByTestId('phone-settings-menu').evaluate((menu) => {
        const box = menu.getBoundingClientRect()
        const drawer = document.querySelector('[data-testid="phone-sidebar"]')!.getBoundingClientRect()
        const hit = document.elementFromPoint(box.left + 6, box.top + box.height / 2)
        return { left: box.left >= drawer.left, right: box.right <= drawer.right + 1, onTop: hit !== null && menu.contains(hit) }
    })
    expect(inDrawer).toEqual({ left: true, right: true, onTop: true })
    await shot(phone, 'drawer-settings')
    await tapAt(cdp, phone, phone.getByTestId('phone-settings-button'))
    await expect(phone.getByTestId('phone-settings-menu')).toHaveCount(0)
    await tapAt(cdp, phone, phone.locator(row(LONG)))
    await expect(phone.getByTestId('phone-session')).toHaveAttribute('data-session-id', LONG, { timeout: 10_000 })
    await expect(phone.getByTestId('phone-session-title')).toHaveText(LONG_NAME)

    // the other session's alert lies over the top for its 6 s (backlog: «다른 세션 알림이 Chat 첫 줄을 6초 덮는다»)
    if (await phone.getByTestId('phone-droplet-close').isVisible()) await tapAt(cdp, phone, phone.getByTestId('phone-droplet-close'))
    await expect(phone.getByTestId('phone-droplet')).toHaveCount(0)
    const scrollBox = async () => phone.getByTestId('chat-scroll').evaluate((el) => ({ top: el.getBoundingClientRect().top, height: el.clientHeight, scrollTop: el.scrollTop }))
    const beforeOffline = await scrollBox()
    await cdp.send('Network.enable')
    await cdp.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
    const mark = phone.getByTestId('phone-header-offline')
    await expect(mark).toBeVisible({ timeout: 15_000 })
    // the strip sits above the chat, not over it: the chat box starts under it (the find bar, the rename bar stay reachable)
    const shifted = await scrollBox()
    const stripBottom = await mark.evaluate((el) => el.getBoundingClientRect().bottom)
    expect(shifted.top).toBeGreaterThanOrEqual(stripBottom - 1)
    expect(shifted.top).toBeGreaterThan(beforeOffline.top)
    await shot(phone, 'header-offline')
    await expect(mark).toHaveText('Reconnecting to the Mac…')
    // in sight: the whole width under the header, its words not cut off (before: appended to the cut-off name)
    const fits = await mark.evaluate((el) => {
        const box = el.getBoundingClientRect()
        const header = document.querySelector('.phone-header')!.getBoundingClientRect()
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
        return { full: el.scrollWidth <= el.clientWidth + 1, under: box.top >= header.bottom - 1, wide: box.width >= 380, onTop: hit !== null && el.contains(hit) }
    })
    // onTop: not under anything (toBeVisible passes for an element under another)
    expect(fits).toEqual({ full: true, under: true, wide: true, onTop: true })
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
    await expect(mark).toHaveCount(0, { timeout: 20_000 })
})

test('T497 app: back to Chat from the terminal on a question screen says nothing about a draft', async () => {
    test.setTimeout(180_000)
    const { ctx, port } = await launch()
    const { app, page } = ctx
    await writeToTerminal(page, QUESTION, 'QUESTION\r')
    const { phone, cdp } = await openPhone(app, `http://127.0.0.1:${port}/`)
    await expect(phone.locator(row(QUESTION))).toHaveAttribute('data-state', 'waiting', { timeout: 20_000 })
    await tapAt(cdp, phone, phone.locator(row(QUESTION)))
    await expect(phone.getByTestId('chat-prompt-card')).toBeVisible({ timeout: 20_000 })
    await tapAt(cdp, phone, phone.getByTestId('phone-lens-terminal'))
    await expect(phone.getByTestId('phone-terminal')).toBeVisible({ timeout: 15_000 })
    await tapAt(cdp, phone, phone.getByTestId('phone-lens-chat'))
    await expect(phone.getByTestId('chat-prompt-card')).toBeVisible({ timeout: 15_000 })
    // read now and for 3 s: the notice lives 6 s, a retrying toHaveCount(0) would wait it out (and pass on the old code)
    const seen: string[] = []
    for (let i = 0; i < 12; i++) {
        seen.push((await phone.getByTestId('draft-handoff-notice').textContent({ timeout: 100 }).catch(() => null)) ?? '-')
        await phone.waitForTimeout(250)
    }
    await shot(phone, 'back-to-chat-on-question')
    expect(seen.filter((text) => text !== '-')).toEqual([])
    // the menu is still on the Mac's screen, nothing pressed
    expect(await termText(page, QUESTION)).not.toContain('CHOSE:')
})
