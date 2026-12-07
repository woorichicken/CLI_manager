import { test, expect, type CDPSession, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, resizeMainWindow, termText, waitForBufferText } from './helpers'

/**
 * T394 — a skill on the second line of an agy Chat message (75c9209c r2, fb-1206b): the report's `/pitch-deck` stood
 * on the message's second line and got neither the menu nor the blue word. agy 1.5.25 runs a skill there (and after
 * words) — measured 2026-12-07 in print mode and in its TUI (typed mid-line, pasted on a second line), each reading the skill's SKILL.md —
 * so the menu opens with the skills only (no built-in), picking types `/pitch-deck `, the word is painted, and the
 * send takes both lines to agy as one paste. The same on the phone (390, touch), which draws the same composer.
 *
 * agy is scripts/mock-cli/agy-mock.cjs (T381's sandbox); it asks for bracketed paste as agy does and prints a pasted
 * line break as ⏎. Checks are soft so an older build runs to the end and leaves its «before» captures:
 * T394_SHOTS=<folder> keeps r2-<T394_LABEL>-second-line-menu.png and r2-<T394_LABEL>-picked-blue.png (1200×800) and
 * the phone's r2-<T394_LABEL>-phone-*.png, each taken before its checks.
 */

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/agy-mock.cjs')
const RESUMED_ID = '00000000-0000-4000-8000-0000000039a4'
const SESSION_ID = 't394-agy'
const OWNER = 'owner-t394@example.com'
const SHOTS = process.env.T394_SHOTS
const LABEL = process.env.T394_LABEL ?? 'after'

let result: LaunchResult | null = null
let root: string | null = null
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
    if (root) fs.rmSync(root, { recursive: true, force: true })
    root = null
})

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(SHOTS, `r2-${LABEL}-${name}.png`) })
}

function skill(folder: string, name: string, description: string): void {
    fs.mkdirSync(folder, { recursive: true })
    fs.writeFileSync(path.join(folder, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\nbody\n`)
}

function sandbox() {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't394-')))
    const home = path.join(root, 'home')
    const bin = path.join(root, 'bin')
    const project = path.join(root, 'project')
    const agyHome = path.join(root, 'agy-data')
    for (const dir of [home, bin, project, agyHome]) fs.mkdirSync(dir, { recursive: true })
    fs.mkdirSync(path.join(project, '.git'))
    fs.writeFileSync(path.join(home, '.zshrc'), `export PATH=${JSON.stringify(bin)}:$PATH\n`)
    const launcher = path.join(bin, 'agy')
    fs.writeFileSync(launcher, `#!${process.execPath}\nrequire(${JSON.stringify(MOCK)})\n`)
    fs.chmodSync(launcher, 0o755)
    skill(path.join(home, '.gemini', 'config', 'skills', 'pitch-deck'), 'pitch-deck', 'Make a pitch deck from notes')
    skill(path.join(project, '.agents', 'skills', 'project-skill'), 'project-skill', 'A skill of this project')
    const ledger = path.join(agyHome, 'brain', RESUMED_ID, '.system_generated', 'logs', 'transcript_full.jsonl')
    fs.mkdirSync(path.dirname(ledger), { recursive: true })
    const rows = [
        { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-07T03:00:00Z', content: '<USER_REQUEST>\nhello\n</USER_REQUEST>' },
        { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-07T03:00:01Z', model: 'gemini-3.8-flash-low', content: 'Hello there.' }
    ]
    fs.writeFileSync(ledger, rows.map((row) => JSON.stringify(row)).join('\n') + '\n')
    const statusFile = path.join(root, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    return { root, home, bin, project, agyHome, statusFile }
}

/** a 390x844 touch phone let in as `tailscale serve` lets the Mac's owner in (T212's) */
async function openPhone(app: ElectronApplication, url: string): Promise<{ phone: Page; cdp: CDPSession }> {
    const opened = app.waitForEvent('window')
    await app.evaluate(
        ({ BrowserWindow, session }, o) => {
            const jar = session.fromPartition(o.partition)
            jar.webRequest.onBeforeSendHeaders((details, callback) => {
                callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } })
            })
            const win = new BrowserWindow({ width: 390, height: 844, useContentSize: true, show: false, webPreferences: { partition: o.partition, backgroundThrottling: false } })
            void win.loadURL(o.url)
        },
        { url, partition: 't394-phone', owner: OWNER }
    )
    const phone = await opened
    await phone.waitForLoadState('domcontentloaded')
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await phone.reload()
    await phone.waitForLoadState('domcontentloaded')
    return { phone, cdp }
}

async function tap(cdp: CDPSession, page: Page, locator: Locator): Promise<void> {
    const box = await locator.first().boundingBox()
    expect(box).not.toBeNull()
    const at = { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
    await page.waitForTimeout(60)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

/** The rule shared by the Mac and the phone: the second-line `/pit` menu, the pick, the paint. */
async function secondLineSkill(page: Page, view: Locator, name: string, pick: () => Promise<void>): Promise<void> {
    const composer = view.getByTestId('chat-composer')
    const menu = view.getByTestId('chat-complete')
    const rows = menu.getByTestId('chat-complete-row')
    await composer.fill('hello there\n/pit')
    await page.waitForTimeout(700)
    await shot(page, `${name}second-line-menu`)
    await expect.soft(menu, 'the second line opens the menu').toBeVisible({ timeout: 10_000 })
    await expect.soft(rows, 'skills only: /pitch-deck').toHaveCount(1)
    await expect.soft(rows.first()).toContainText('/pitch-deck')
    // after a line break with no query: skills, no built-in
    await composer.fill('hello there\n/')
    await page.waitForTimeout(400)
    await expect.soft(rows.filter({ hasText: '/project-skill' }), 'a project skill on the second line').toHaveCount(1)
    for (const builtin of ['/help', '/credits']) await expect.soft(rows.filter({ hasText: builtin }), builtin).toHaveCount(0)

    await composer.fill('hello there\n/pit')
    await page.waitForTimeout(400)
    // no menu (an older build): Enter would send, so the same words are typed for its «picked» capture
    if ((await rows.count()) > 0) await pick()
    else await composer.fill('hello there\n/pitch-deck ')
    await page.waitForTimeout(300)
    await shot(page, `${name}picked-blue`)
    await expect.soft(composer, 'picking types `/pitch-deck `').toHaveValue('hello there\n/pitch-deck ')
    await expect.soft(menu).toHaveCount(0)
    await expect.soft(composer).toHaveAttribute('data-command', 'true')
    await expect.soft(view.locator('[data-testid="chat-composer-token"][data-kind="command"]'), 'the picked skill is painted').toHaveText('/pitch-deck')
}

test('T394 agy: a skill on the second line gets the skills-only menu and the blue word, and is sent as typed', async () => {
    test.setTimeout(180_000)
    const box = sandbox()
    result = await launchAppWithWorkspaces(
        [{
            id: 'w-t394',
            name: 'T394 project',
            path: box.project,
            sessions: [{ id: SESSION_ID, name: 'T394 agy', cliSessionId: RESUMED_ID, cliToolName: 'agy', cliCommand: 'agy' }]
        }],
        {
            settings: { phone: { enabled: true, port: 0 }, showHomeWorkspace: false },
            env: {
                HOME: box.home,
                ZDOTDIR: box.home,
                PATH: `${box.bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
                SHELL: '/bin/zsh',
                ANTIGRAVITY_APP_DATA_DIR: box.agyHome,
                AGY_MOCK_WORK_MS: '300',
                CLIMANAGER_AGY_SYNC_MS: '300',
                CLIMANAGER_PHONE_TAILSCALE_STATUS: box.statusFile,
                CLIMANAGER_HOME: path.join(box.root, 'climanager')
            }
        }
    )
    const { app, page } = result
    await resizeMainWindow(app, 1200, 800)
    await page.getByText('T394 agy', { exact: true }).first().click()
    await waitForBufferText(page, SESSION_ID, 'Antigravity CLI (mock)', 30_000)
    await page.getByTestId('view-toggle-chat').click()
    const view = page.locator(`[data-testid="chat-view"][data-session-id]:visible`)
    await expect(view.locator('[data-testid="chat-answer"]', { hasText: 'Hello there.' })).toBeVisible({ timeout: 15_000 })
    const composer = view.getByTestId('chat-composer')

    // --- the Mac: second line ----------------------------------------------------------------------
    await secondLineSkill(page, view, '', () => composer.press('Enter'))
    expect.soft(await termText(page, SESSION_ID), 'picking sent nothing').not.toContain('ANSWER[')

    // after words on the first line too; a built-in there is words (no menu, no paint)
    await composer.fill('please run /pit')
    await page.waitForTimeout(400)
    await expect.soft(view.getByTestId('chat-complete-row'), 'after words: /pitch-deck').toHaveCount(1)
    await composer.fill('please run /cre')
    await page.waitForTimeout(400)
    await expect.soft(view.getByTestId('chat-complete'), 'a built-in mid-message opens nothing').toHaveCount(0)
    await composer.fill('please /help me')
    await page.waitForTimeout(300)
    await expect.soft(view.locator('[data-testid="chat-composer-token"][data-kind="command"]'), 'a built-in mid-message is not painted').toHaveCount(0)

    // the send: both lines reach agy as one prompt
    await composer.fill('hello there\n/pitch-deck from my notes')
    await composer.press('Enter')
    // `]: ` and not the number: on an older build the pick's Enter already sent a prompt
    await waitForBufferText(page, SESSION_ID, ']: hello there⏎/pitch-deck from my notes', 15_000)
    expect.soft(await termText(page, SESSION_ID)).toContain('ANSWER[2]: hello there⏎/pitch-deck from my notes')
    await expect.soft(view.locator('[data-testid="chat-turn"][data-role="user"]').last()).toContainText('/pitch-deck from my notes', { timeout: 15_000 })

    // --- the phone: the same composer -------------------------------------------------------------
    await expect.poll(() => page.evaluate(() => window.api.getPhoneState().then((s) => s.running)), { timeout: 15_000 }).toBe(true)
    const port = (await page.evaluate(() => window.api.getPhoneState())).port
    const { phone, cdp } = await openPhone(app, `http://127.0.0.1:${port}/`)
    const row = phone.locator(`[data-testid="phone-session-row"][data-session-id="${SESSION_ID}"]`)
    await expect(row).toBeVisible({ timeout: 15_000 })
    await tap(cdp, phone, row)
    await expect(phone.getByTestId('phone-session')).toHaveAttribute('data-lens', 'chat', { timeout: 10_000 })
    const phoneView = phone.getByTestId('chat-view')
    await expect(phoneView.locator('[data-testid="chat-answer"]', { hasText: 'Hello there.' })).toBeVisible({ timeout: 15_000 })
    await secondLineSkill(phone, phoneView, 'phone-', () => tap(cdp, phone, phoneView.getByTestId('chat-complete-row')))
})
