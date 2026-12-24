import { test, expect, type CDPSession, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult, REPO_ROOT, resizeMainWindow, waitForBufferText } from './helpers'
import type { SessionRelation } from '../../src/shared/types'

/**
 * T318 — fb-1204b on the phone (CDP touch, scale 3, let in as the Mac's owner — T247's way).
 *
 *  - c6d99ee3 «두래그&내릴수도 있었으면»: the Related sheet has a handle; pulled down far by it (or its head) the sheet
 *    closes — as ✕ does: the session stays, one Back no longer has a sheet to close. A short slow pull goes back, and
 *    the rows and ✕ still take a tap. A flick closes. End session (팀장 decision: the same hook) pulled down is
 *    Cancel — the session stays on the Mac and in the list.
 *  - f5f1634e at the phone's width (344, the report's): the chat's row under the message box has no chip over
 *    another; when it does not fit it scrolls sideways under a finger, and that pan does not open the drawer.
 * Touches are CDP `Input.dispatchTouchEvent` — a finger, not synthesized pointer events (the browser's own gesture
 * handling decides, as on a phone). A swipe carries its own `timestamp`s: each CDP call takes 30–45 ms on a loaded
 * Mac mini, so a 4 × 8 ms flick arrived as 64 px in ~150 ms (0.41–0.49 px/ms, under the 0.5 a flick needs) and the
 * sheet stayed open on every run (T533, fb-1217-chat W4). T318_SHOTS=<folder> + T318_LABEL keep captures before the checks.
 */

const LABEL = process.env.T318_LABEL ?? 'after'
const OWNER = 'owner-t318@example.com'
const PORT = 47948
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const slug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')
const CONVERSATION = '00000000-0000-4000-8000-0000000d3181'

const LEAD = 't318-lead-00-4000-8000-000000000001'
const WORKER = 't318-worker-4000-8000-000000000002'
const HELPER = 't318-helper-4000-8000-000000000003'
const SPARE = 't318-spare-0-4000-8000-000000000004'
const DOOMED = 't318-doomed-4000-8000-000000000005'
const RELATIONS: SessionRelation[] = [
    { from: LEAD, to: WORKER, kind: 'opened', at: 1 },
    { from: LEAD, to: HELPER, kind: 'opened', at: 2 }
]

let result: LaunchResult | null = null
const tempDirs: string[] = []
test.afterEach(async () => {
    if (result) {
        const done = result
        result = null
        const closed = await Promise.race([closeApp(done).then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 20_000))])
        if (!closed) {
            done.app.process().kill('SIGKILL')
            fs.rmSync(done.userDataDir, { recursive: true, force: true })
        }
    }
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

async function shot(page: Page, report: string, name: string): Promise<void> {
    const dir = process.env.T318_SHOTS
    if (!dir) return
    fs.mkdirSync(path.join(dir, report), { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(dir, report, `${LABEL}-${name}.png`) })
}

async function openPhone(app: ElectronApplication, url: string, partition: string, width = 390, height = 844): Promise<{ phone: Page; cdp: CDPSession }> {
    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow, session }, o) => {
        const jar = session.fromPartition(o.partition)
        jar.webRequest.onBeforeSendHeaders((details, callback) => {
            callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } })
        })
        const win = new BrowserWindow({ width: o.width, height: o.height, useContentSize: true, show: false, webPreferences: { partition: o.partition, backgroundThrottling: false } })
        void win.loadURL(o.url)
    }, { url, partition, owner: OWNER, width, height })
    const phone = await opened
    await phone.waitForLoadState('domcontentloaded')
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 3, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await phone.reload()
    await phone.waitForLoadState('domcontentloaded')
    return { phone, cdp }
}

async function centre(page: Page, selector: string): Promise<{ x: number; y: number }> {
    const box = await page.locator(selector).first().boundingBox()
    expect(box, selector).not.toBeNull()
    return { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 }
}

async function tap(cdp: CDPSession, page: Page, selector: string): Promise<void> {
    const at = await centre(page, selector)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
    await page.waitForTimeout(60)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

/** a finger from `from`, moved by (dx, dy) in `steps` moves `stepMs` apart, then lifted */
async function swipe(cdp: CDPSession, page: Page, from: { x: number; y: number }, dx: number, dy: number, steps: number, stepMs: number): Promise<void> {
    const start = Date.now() / 1000
    const at = (step: number): { timestamp: number } => ({ timestamp: start + (step * stepMs) / 1000 })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from], ...at(0) })
    for (let i = 1; i <= steps; i++) {
        await page.waitForTimeout(stepMs)
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from.x + (dx * i) / steps, y: from.y + (dy * i) / steps }], ...at(i) })
    }
    await page.waitForTimeout(stepMs)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [], ...at(steps + 1) })
}

async function launch(): Promise<{ app: ElectronApplication; page: Page; base: string; userDataDir: string }> {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t318-'))
    tempDirs.push(home)
    const project = path.join(home, 'project')
    fs.mkdirSync(project, { recursive: true })
    const claudeDir = path.join(home, 'claude')
    const transcript = path.join(claudeDir, 'projects', slug(project), `${CONVERSATION}.jsonl`)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.writeFileSync(transcript, '')
    const statusFile = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    result = await launchAppWithWorkspaces(
        [{ id: 'ws-t318', name: 'T318 project', path: project, sessions: [
            { id: LEAD, name: 'T318 lead', cliSessionId: CONVERSATION, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript} --work-ms 300` },
            { id: WORKER, name: 'T318 worker' }, { id: HELPER, name: 'T318 helper' }, { id: SPARE, name: 'T318 spare' }, { id: DOOMED, name: 'T318 doomed' }
        ] }],
        {
            settings: { phone: { enabled: true, port: PORT }, showHomeWorkspace: false },
            config: { sessionRelations: RELATIONS },
            env: { CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile, CLIMANAGER_HOME: path.join(home, 'climanager'), CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex') }
        }
    )
    const { app, page, userDataDir } = result
    await resizeMainWindow(app, 1280, 800)
    const state = await page.evaluate(() => window.api.getPhoneState())
    expect(state.running).toBe(true)
    return { app, page, base: `http://127.0.0.1:${state.port}`, userDataDir }
}

const storedIds = (userDataDir: string): string[] => {
    const config = JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8')) as { workspaces: Array<{ sessions: Array<{ id: string }> }> }
    return config.workspaces.flatMap((w) => w.sessions.map((s) => s.id))
}

test('T318 c6d99ee3: the Related sheet and End session close when pulled down; a short pull goes back', async () => {
    test.setTimeout(180_000)
    const { app, base, userDataDir } = await launch()
    const { phone, cdp } = await openPhone(app, `${base}/?session=${LEAD}&view=terminal`, 't318-sheet')
    await expect(phone.locator(`[data-testid="phone-session"][data-session-id="${LEAD}"]`)).toBeVisible({ timeout: 15_000 })
    const sheet = phone.getByTestId('phone-related-sheet')

    await tap(cdp, phone, '[data-testid="phone-session-more"]')
    await tap(cdp, phone, '[data-testid="phone-related-button"]')
    await expect(sheet).toBeVisible()
    await expect(phone.getByTestId('phone-related-row')).toHaveCount(2, { timeout: 10_000 })
    await shot(phone, 'c6d99ee3', 'related-390')
    const handle = sheet.locator('.phone-sheet-handle')
    await expect.soft(handle).toBeVisible()
    await expect(handle).toBeVisible()
    const sheetBox = (await sheet.boundingBox())!

    // a short slow pull by the head: the sheet follows, then goes back; still open, still tappable
    const head = await centre(phone, '#phone-related-title')
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [head] })
    for (let i = 1; i <= 6; i++) {
        await phone.waitForTimeout(60)
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: head.x, y: head.y + i * 7 }] })
    }
    // mid-pull the sheet sits lower, by about the pull
    const mid = (await sheet.boundingBox())!
    expect(mid.y - sheetBox.y).toBeGreaterThan(30)
    await phone.waitForTimeout(150)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await phone.waitForTimeout(400)
    await expect(sheet).toBeVisible()
    expect(Math.abs((await sheet.boundingBox())!.y - sheetBox.y)).toBeLessThanOrEqual(1)

    // a far pull by the handle: closed, the session as it was
    await swipe(cdp, phone, await centre(phone, '.phone-related-sheet .phone-sheet-handle'), 0, 260, 10, 30)
    await expect(sheet).toHaveCount(0, { timeout: 3_000 })
    await expect(phone.locator(`[data-testid="phone-session"][data-session-id="${LEAD}"]`)).toBeVisible()
    // its history entry went with it (one onClose): Back now leaves the session, not a sheet
    expect(new URL(phone.url()).searchParams.get('session')).toBe(LEAD)

    // a flick by the head: short and fast — closed
    await tap(cdp, phone, '[data-testid="phone-session-more"]')
    await tap(cdp, phone, '[data-testid="phone-related-button"]')
    await expect(sheet).toBeVisible()
    await expect(phone.getByTestId('phone-related-row')).toHaveCount(2, { timeout: 10_000 })
    await swipe(cdp, phone, await centre(phone, '#phone-related-title'), 0, 64, 4, 8)
    await expect(sheet).toHaveCount(0, { timeout: 3_000 })

    // ✕ and a row still take a tap (the head is the grab area)
    await tap(cdp, phone, '[data-testid="phone-session-more"]')
    await tap(cdp, phone, '[data-testid="phone-related-button"]')
    await expect(sheet).toBeVisible()
    await tap(cdp, phone, '[data-testid="phone-related-close"]')
    await expect(sheet).toHaveCount(0)
    await tap(cdp, phone, '[data-testid="phone-session-more"]')
    await tap(cdp, phone, '[data-testid="phone-related-button"]')
    await expect(phone.getByTestId('phone-related-row')).toHaveCount(2, { timeout: 10_000 })
    await tap(cdp, phone, `[data-related-row="${WORKER}"]`)
    await expect(sheet).toHaveCount(0)
    await expect(phone.locator(`[data-testid="phone-session"][data-session-id="${WORKER}"]`)).toBeVisible({ timeout: 10_000 })

    // End session pulled down: Cancel — nothing ends
    await phone.goto(`${base}/`)
    const more = `[data-testid="phone-row-more"][data-session-id="${SPARE}"]`
    await expect(phone.locator(more)).toBeVisible({ timeout: 15_000 })
    await tap(cdp, phone, more)
    await tap(cdp, phone, '[data-testid="phone-row-menu-end"]')
    const end = phone.getByTestId('phone-end-sheet')
    await expect(end).toBeVisible()
    await expect(end.locator('.phone-sheet-handle')).toBeVisible()
    await shot(phone, 'c6d99ee3', 'end-390')
    await swipe(cdp, phone, await centre(phone, '#phone-end-title'), 0, 220, 10, 30)
    await expect(end).toHaveCount(0, { timeout: 3_000 })
    await phone.waitForTimeout(800)
    expect(storedIds(userDataDir)).toContain(SPARE)
    await expect(phone.locator(`[data-testid="phone-session-row"][data-session-id="${SPARE}"]`)).toBeVisible()
    // and its buttons still take a tap after a short pull that went back
    await tap(cdp, phone, more)
    await tap(cdp, phone, '[data-testid="phone-row-menu-end"]')
    await expect(end).toBeVisible()
    await swipe(cdp, phone, await centre(phone, '#phone-end-title'), 0, 30, 6, 60)
    await phone.waitForTimeout(400)
    await expect(end).toBeVisible()
    await tap(cdp, phone, '[data-testid="phone-end-cancel"]')
    await expect(end).toHaveCount(0)
    expect(storedIds(userDataDir)).toContain(SPARE)

    // End on its way (held 3s): a pull, the scrim and Cancel do not close it — it would read as cancelled while the
    // session ends (PR #292 review); then it ends and the sheet goes
    let release: () => void = () => {}
    const held = new Promise<void>((resolve) => { release = resolve })
    await phone.route('**/api/phone/end/**', async (route) => {
        await held
        await route.continue()
    })
    const doomed = `[data-testid="phone-row-more"][data-session-id="${DOOMED}"]`
    await tap(cdp, phone, doomed)
    await tap(cdp, phone, '[data-testid="phone-row-menu-end"]')
    await expect(end).toBeVisible()
    const resting = (await end.boundingBox())!
    await tap(cdp, phone, '[data-testid="phone-end-confirm"]')
    await expect(phone.getByTestId('phone-end-confirm')).toHaveText('Ending…')
    await expect(phone.getByTestId('phone-end-cancel')).toBeDisabled()
    await swipe(cdp, phone, await centre(phone, '#phone-end-title'), 0, 220, 10, 30)
    await phone.waitForTimeout(400)
    await expect(end).toBeVisible()
    expect(Math.abs((await end.boundingBox())!.y - resting.y), 'the sheet did not move').toBeLessThanOrEqual(1)
    const scrimAt = await centre(phone, '.phone-end-scrim')
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: scrimAt.x, y: 40 }] })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await phone.waitForTimeout(300)
    await expect(end).toBeVisible()
    release()
    await expect(end).toHaveCount(0, { timeout: 10_000 })
    await expect.poll(() => storedIds(userDataDir), { timeout: 10_000 }).not.toContain(DOOMED)
    await phone.unroute('**/api/phone/end/**')
})

test('T318 f5f1634e at 344: the chat\'s row has no chip over another and pans sideways without opening the drawer', async () => {
    test.setTimeout(180_000)
    const { app, page, base } = await launch()
    // an answer: the model and context chips are in the row
    await waitForBufferText(page, LEAD, 'Claude Code (mock)', 20_000)
    const { phone, cdp } = await openPhone(app, `${base}/?session=${LEAD}&view=chat`, 't318-row', 344, 746)
    const view = phone.locator(`[data-testid="chat-view"][data-session-id="${LEAD}"]`)
    const composer = view.getByTestId('chat-composer')
    await expect(composer).toBeVisible({ timeout: 20_000 })
    await composer.fill('hello from the phone')
    await tap(cdp, phone, `[data-testid="chat-view"][data-session-id="${LEAD}"] [data-testid="chat-send"]`)
    await waitForBufferText(page, LEAD, 'ANSWER[1]: hello from the phone', 15_000)
    await expect(view.getByTestId('chat-model-chip')).toBeVisible({ timeout: 15_000 })
    // the answer's usage may come most of a second after the model: the row is measured with both
    await expect(view.getByTestId('chat-context-chip')).toBeVisible({ timeout: 15_000 })
    await shot(phone, 'f5f1634e', 'phone-344')
    const row = view.locator('.chat-composer-status')
    const measure = () => row.evaluate((el) => {
        const chips = Array.from(el.querySelectorAll<HTMLElement>('.chat-meta-chip, .chat-chip')).map((c) => c.getBoundingClientRect()).filter((b) => b.width > 0)
        let clash = 0
        for (let i = 0; i < chips.length; i++) for (let j = i + 1; j < chips.length; j++) {
            const a = chips[i], b = chips[j]
            const inside = (x: DOMRect, y: DOMRect) => x.left <= y.left + 1 && x.right >= y.right - 1
            if (!inside(a, b) && !inside(b, a) && a.left < b.right - 1 && b.left < a.right - 1) clash++
        }
        return { clash, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, scrollLeft: el.scrollLeft }
    })
    const before = await measure()
    expect(before.clash).toBe(0)
    // at 344 the row (attach · mode · Mine · model · ctx) does not fit: it scrolls under a finger
    expect(before.scrollWidth).toBeGreaterThan(before.clientWidth)
    const box = (await row.boundingBox())!
    // a finger from the row's right part to the left: the row scrolls, the drawer stays shut
    await swipe(cdp, phone, { x: box.x + box.width - 20, y: box.y + box.height / 2 }, -160, 0, 8, 20)
    await phone.waitForTimeout(400)
    expect((await measure()).scrollLeft).toBeGreaterThan(0)
    expect(await phone.locator('[data-drawer]').first().getAttribute('data-drawer')).toBe('closed')
    await expect(phone.getByTestId('phone-scrim')).toHaveCount(0)
    // and back from the row's left part to the right: the row returns, the drawer still shut
    await swipe(cdp, phone, { x: box.x + 30, y: box.y + box.height / 2 }, 200, 0, 8, 20)
    await phone.waitForTimeout(400)
    expect((await measure()).scrollLeft).toBe(0)
    expect(await phone.locator('[data-drawer]').first().getAttribute('data-drawer')).toBe('closed')
})
