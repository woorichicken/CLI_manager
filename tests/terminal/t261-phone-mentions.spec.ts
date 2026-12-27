import { test, expect, type CDPSession, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult, REPO_ROOT, resizeMainWindow, termText } from './helpers'
import type { SessionRelation } from '../../src/shared/types'

/**
 * T261 — `@` in the phone's Chat box, in the app (phone gap ①, decision 0010 amended 2026-12-03). CDP touch 390×844,
 * scale 3, let in as the Mac's owner (T211's way).
 *
 *  Sessions: the phone's «Sessions» group lists the same sessions in the same order as the Mac's Chat `@` for the
 *  same session (Below first, then the recently viewed, then sessions never viewed in two workspaces — the order
 *  the renderer loads them in; never itself, never an answer thread). Picking one leaves `<name>
 *  (climanager://session/<8>) ` in the box, painted as one session piece, and sends nothing; Send carries the link
 *  (chat-mock's ANSWER).
 *  Files: `@notes` lists names under the session's folder, relative, `.env`·key files never (`.env.example` is);
 *  picking one puts `@<path>` in the box and grants nothing — the phone's file route still answers `not_mentioned`.
 *
 *  Plugins (decision 0016 amended 2026-12-23): `&` lists the rows of the plugin that took it, a pick is sent; `@` keeps
 *  the others' group; a plugin turned on at the Mac shows once the page is visible again.
 *
 * T261_SHOTS=<dir> + T261_LABEL save 390 captures before the checks; T261_BEFORE=1 only takes them (the old build:
 * the review's «before»).
 */

const BEFORE = process.env.T261_BEFORE === '1'
const LABEL = process.env.T261_LABEL ?? 'run'
const OWNER = 'owner-t261@example.com'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const CLAUDE_ID = '00000000-0000-4000-8000-00000000c261'
const ME = '261a0001-0000-4000-8000-000000000001'
const KID = '261b0002-0000-4000-8000-000000000002'
const THREAD = '261c0003-0000-4000-8000-000000000003'
const NEVER_A = '261d0004-0000-4000-8000-000000000004'
const ZETA_ONE = '261e0005-0000-4000-8000-000000000005'
const ZETA_TWO = '261f0006-0000-4000-8000-000000000006'
const RELATIONS: SessionRelation[] = [
    { from: ME, to: KID, kind: 'opened', at: 1 },
    { from: ME, to: THREAD, kind: 'opened', at: 2, anchor: { turnTs: '2026-12-03T00:00:00.000Z' } }
]
const slug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')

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

async function shot(page: Page, name: string): Promise<void> {
    const dir = process.env.T261_SHOTS
    if (!dir) return
    fs.mkdirSync(dir, { recursive: true })
    await page.waitForTimeout(500)
    await page.screenshot({ path: path.join(dir, `${name}-${LABEL}.png`) })
}

/** a 390×844 touch phone let in as `tailscale serve` lets the Mac's owner in */
async function openPhone(app: ElectronApplication, url: string): Promise<{ phone: Page; cdp: CDPSession }> {
    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow, session }, o) => {
        const jar = session.fromPartition(o.partition)
        jar.webRequest.onBeforeSendHeaders((details, callback) => {
            callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } })
        })
        const win = new BrowserWindow({ width: 390, height: 844, useContentSize: true, show: false, webPreferences: { partition: o.partition, backgroundThrottling: false } })
        void win.loadURL(o.url)
    }, { url, partition: 't261-phone', owner: OWNER })
    const phone = await opened
    await phone.waitForLoadState('domcontentloaded')
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await phone.reload()
    await phone.waitForLoadState('domcontentloaded')
    return { phone, cdp }
}

/** a short CDP touch on the middle of the element — a finger, not a mouse */
async function tap(cdp: CDPSession, page: Page, selector: string): Promise<void> {
    const box = await page.locator(selector).first().boundingBox()
    expect(box, selector).not.toBeNull()
    const at = { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
    await page.waitForTimeout(60)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

/** this test's session rows in a `@` menu, top to bottom (the app may add one of its own) */
const mentioned = (scope: Page, root: string): Promise<string[]> =>
    scope
        .locator(`${root} [data-testid="chat-complete"] [data-kind="session"]`)
        .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-session-mention') ?? '').filter((id) => id.startsWith('261')))
const fileRows = (scope: Page, root: string): Promise<string[]> =>
    scope.locator(`${root} [data-testid="chat-complete"] [data-kind="file"]`).evaluateAll((rows) => rows.map((row) => (row.textContent ?? '').trim()))

test('T261 phone @: the Mac’s Sessions group and order, a picked link is sent; file names only, .env never, nothing granted', async () => {
    test.setTimeout(240_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t261-'))
    tempDirs.push(home)
    const project = path.join(home, 'project')
    const zeta = path.join(home, 'zeta')
    for (const dir of [project, path.join(project, 'src'), zeta]) fs.mkdirSync(dir, { recursive: true })
    for (const file of ['notes-alpha.md', 'src/notes-beta.ts', '.env', '.env.local', '.env.example', 'id_rsa', 'notes.pem']) fs.writeFileSync(path.join(project, file), 'x')
    const claudeDir = path.join(home, 'claude')
    const transcript = path.join(claudeDir, 'projects', slug(project), `${CLAUDE_ID}.jsonl`)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.writeFileSync(transcript, '')
    const statusFile = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    result = await launchAppWithWorkspaces(
        [
            {
                id: 'w-t261',
                name: 'T261 project',
                path: project,
                sessions: [
                    { id: ME, name: 'T261 Claude', cliSessionId: CLAUDE_ID, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript} --work-ms 300` },
                    { id: KID, name: 'T261 kid' },
                    { id: THREAD, name: 'T261 Claude · thread' },
                    { id: NEVER_A, name: 'T261 never viewed' }
                ]
            },
            { id: 'w-zeta', name: 'Zeta workspace', path: zeta, sessions: [{ id: ZETA_ONE, name: 'T261 zeta one' }, { id: ZETA_TWO, name: 'T261 zeta two' }] }
        ],
        {
            settings: { phone: { enabled: true, port: 0 }, showHomeWorkspace: false },
            // zeta two was looked at most recently: it comes before the sessions never viewed
            config: { sessionRelations: RELATIONS, recentSessions: [ZETA_TWO] },
            env: { CLAUDE_CONFIG_DIR: claudeDir, CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile, CLIMANAGER_HOME: path.join(home, 'climanager'), CODEX_HOME: path.join(home, 'codex') }
        }
    )
    const { app, page } = result
    await resizeMainWindow(app, 1280, 800)
    await expect.poll(() => page.evaluate(() => window.api.getPhoneState().then((s) => s.running)), { timeout: 15_000 }).toBe(true)
    const port = (await page.evaluate(() => window.api.getPhoneState())).port
    await expect.poll(async () => (await termText(page, ME)).includes('Claude Code (mock)'), { timeout: 30_000 }).toBe(true)

    // --- the Mac's `@` for the same session: what the phone must match --------------------------------------------
    let mac: string[] = []
    if (!BEFORE) {
        await page.getByText('T261 Claude', { exact: true }).first().click()
        await page.getByTestId('view-toggle-chat').click()
        const macRoot = '[data-testid="chat-view"][data-session-id]:visible'
        const macBox = page.locator(macRoot).getByTestId('chat-composer')
        await expect(macBox).toBeVisible({ timeout: 15_000 })
        await macBox.focus()
        await page.keyboard.type('@')
        await expect.poll(() => mentioned(page, macRoot), { timeout: 10_000 }).toEqual([KID, ZETA_TWO, NEVER_A, ZETA_ONE])
        mac = await mentioned(page, macRoot)
        await macBox.fill('')
    }

    // --- the phone ---------------------------------------------------------------------------------------------------
    const { phone, cdp } = await openPhone(app, `http://127.0.0.1:${port}/`)
    const row = `[data-testid="phone-session-row"][data-session-id="${ME}"]`
    await expect(phone.locator(row)).toBeVisible({ timeout: 15_000 })
    await tap(cdp, phone, row)
    const box = phone.getByTestId('chat-composer')
    await expect(box).toBeVisible({ timeout: 15_000 })
    const menu = phone.getByTestId('chat-complete')

    await box.focus()
    await phone.keyboard.type('@')
    await shot(phone, 'P1-at-390')
    if (BEFORE) {
        await box.fill('@notes')
        await shot(phone, 'P2-at-notes-390')
        return
    }

    // the same group, the same order, as the Mac's
    await expect.poll(() => mentioned(phone, 'body'), { timeout: 10_000 }).toEqual(mac)
    await expect(menu.getByTestId('chat-complete-group').first()).toHaveText('Sessions')
    const firstRow = menu.locator('[data-kind="session"]').first()
    await expect(firstRow).toContainText('Below')
    await expect(firstRow).toContainText('T261 project')
    // the menu sits inside the phone's width
    const menuBox = (await menu.boundingBox())!
    expect(menuBox.x).toBeGreaterThanOrEqual(0)
    expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(390.5)

    // a query filters; picking leaves the name and link, painted as one session piece, and sends nothing
    await box.fill('see @zeta')
    await expect.poll(() => mentioned(phone, 'body')).toEqual([ZETA_TWO, ZETA_ONE])
    await box.fill('see @kid')
    await expect.poll(() => mentioned(phone, 'body')).toEqual([KID])
    await shot(phone, 'P3-at-kid-390')
    await tap(cdp, phone, `[data-testid="chat-complete"] [data-session-mention="${KID}"]`)
    await expect(box).toHaveValue('see T261 kid (climanager://session/261b0002) ')
    await expect(menu).toBeHidden()
    await expect
        .poll(() => phone.getByTestId('chat-composer-token').evaluateAll((spans) => spans.map((s) => [s.getAttribute('data-kind'), s.textContent])))
        .toContainEqual(['session', 'T261 kid (climanager://session/261b0002)'])
    await shot(phone, 'P4-picked-390')
    await phone.waitForTimeout(600)
    expect(await termText(page, ME)).not.toContain('ANSWER[1]')

    // Send carries the link
    await box.focus()
    await phone.keyboard.type('please')
    await tap(cdp, phone, '[data-testid="chat-send"]')
    await expect.poll(() => termText(page, ME), { timeout: 15_000 }).toContain('ANSWER[1]: see T261 kid (climanager://session/261b0002) please')

    // --- files: names only, the protected list never ---------------------------------------------------------------
    await box.fill('@notes')
    await expect.poll(() => fileRows(phone, 'body'), { timeout: 10_000 }).toEqual(['notes-alpha.md', 'src/notes-beta.ts'])
    // no session is named «notes»: the menu is the file names alone (a group title shows only beside sessions)
    expect(await mentioned(phone, 'body')).toEqual([])
    await shot(phone, 'P5-at-notes-390')
    await box.fill('@env')
    await expect.poll(() => fileRows(phone, 'body'), { timeout: 10_000 }).toEqual(['.env.example'])
    await shot(phone, 'P6-at-env-390')
    await box.fill('@id_rsa')
    await phone.waitForTimeout(800)
    expect(await fileRows(phone, 'body')).toEqual([])

    // picking a file puts it in the box and grants nothing: not sent, the file route still says not_mentioned
    await box.fill('@notes-al')
    await expect.poll(() => fileRows(phone, 'body'), { timeout: 10_000 }).toEqual(['notes-alpha.md'])
    await tap(cdp, phone, '[data-testid="chat-complete"] [data-kind="file"]')
    await expect(box).toHaveValue('@notes-alpha.md ')
    const asked = await phone.evaluate(async ({ id, file }) => {
        const res = await fetch(`/api/phone/file?session=${encodeURIComponent(id)}&path=${encodeURIComponent(file)}`, { credentials: 'same-origin' })
        return { status: res.status, body: (await res.json()) as { reason?: string } }
    }, { id: ME, file: path.join(project, 'notes-alpha.md') })
    expect(asked.body.reason).toBe('not_mentioned')
})

test('T261 phone plugin menus: `&` lists the Mac’s plugin rows, a pick is sent; a plugin turned on later shows when the page is back', async () => {
    test.setTimeout(240_000)
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t261p-')))
    tempDirs.push(home)
    const project = path.join(home, 'project')
    fs.mkdirSync(project, { recursive: true })
    fs.writeFileSync(path.join(project, 'review-notes.txt'), 'x')
    const plugin = (id: string, trigger?: string): Record<string, unknown> => {
        const dir = path.join(home, 'plugins', id)
        fs.cpSync(path.join(REPO_ROOT, 'tests/fixtures/plugins/hello-todos'), dir, { recursive: true })
        const file = path.join(dir, 'climanager-plugin.json')
        const manifest = JSON.parse(fs.readFileSync(file, 'utf8'))
        fs.writeFileSync(file, JSON.stringify({ ...manifest, id, name: id, mentions: { title: `Group ${id}`, ...(trigger ? { trigger } : {}) } }))
        return { id, source: { kind: 'folder' }, dir, enabled: true, installedAt: 1 }
    }
    const amp = plugin('amp-todos', '&')
    // it calls all its rows by one id
    const ampServer = path.join(home, 'plugins', 'amp-todos', 'server.js')
    fs.writeFileSync(ampServer, fs.readFileSync(ampServer, 'utf8').replace('({ id: todo.id, label', "({ id: 'same', label"))
    const claudeDir = path.join(home, 'claude')
    const transcript = path.join(claudeDir, 'projects', slug(project), `${CLAUDE_ID}.jsonl`)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.writeFileSync(transcript, '')
    const statusFile = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    result = await launchAppWithWorkspaces(
        [{ id: 'w-t261p', name: 'T261 project', path: project, sessions: [{ id: ME, name: 'T261 Claude', cliSessionId: CLAUDE_ID, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript} --work-ms 300` }] }],
        {
            settings: { phone: { enabled: true, port: 0 }, showHomeWorkspace: false },
            config: { plugins: { enabled: true, list: [amp, plugin('at-todos'), { ...plugin('late-todos', '%'), enabled: false }] } },
            env: { CLAUDE_CONFIG_DIR: claudeDir, CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile, CLIMANAGER_HOME: path.join(home, 'climanager'), CODEX_HOME: path.join(home, 'codex') }
        }
    )
    const { app, page } = result
    await expect.poll(() => page.evaluate(() => window.api.getPhoneState().then((s) => s.running)), { timeout: 15_000 }).toBe(true)
    const port = (await page.evaluate(() => window.api.getPhoneState())).port
    await expect.poll(async () => (await termText(page, ME)).includes('Claude Code (mock)'), { timeout: 30_000 }).toBe(true)
    await expect.poll(() => page.evaluate(() => window.api.pluginMentionTriggers()), { timeout: 15_000 }).toEqual(['&'])

    const { phone, cdp } = await openPhone(app, `http://127.0.0.1:${port}/`)
    const row = `[data-testid="phone-session-row"][data-session-id="${ME}"]`
    await expect(phone.locator(row)).toBeVisible({ timeout: 15_000 })
    await tap(cdp, phone, row)
    const box = phone.getByTestId('chat-composer')
    await expect(box).toBeVisible({ timeout: 15_000 })
    const menu = phone.getByTestId('chat-complete')
    const rows = (): Promise<string[]> =>
        menu.locator('[data-testid="chat-complete-row"]').evaluateAll((list) => list.map((el) => `${el.getAttribute('data-kind')}:${el.getAttribute('data-plugin-mention') ?? ''}`))

    await box.focus()
    await phone.keyboard.type('&re')
    await shot(phone, 'P7-amp-390')
    if (BEFORE) return
    await expect.poll(rows, { timeout: 10_000 }).toEqual(['plugin:amp-todos', 'plugin:amp-todos'])
    await expect(menu.getByTestId('chat-complete-group')).toHaveText(['Group amp-todos'])
    const menuBox = (await menu.boundingBox())!
    expect(menuBox.x).toBeGreaterThanOrEqual(0)
    expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(390.5)

    await tap(cdp, phone, '[data-testid="chat-complete"] [data-plugin-mention="amp-todos"]')
    await expect(box).toHaveValue('[todo t1] Write the release notes ')
    await expect(menu).toBeHidden()
    await shot(phone, 'P8-amp-picked-390')
    await phone.waitForTimeout(600)
    expect(await termText(page, ME)).not.toContain('ANSWER[1]')
    await tap(cdp, phone, '[data-testid="chat-send"]')
    await expect.poll(() => termText(page, ME), { timeout: 15_000 }).toContain('ANSWER[1]: [todo t1] Write the release notes')

    // the second of two rows the plugin gave one id is the one the keyboard picks
    await box.fill('&re')
    await expect.poll(rows, { timeout: 10_000 }).toEqual(['plugin:amp-todos', 'plugin:amp-todos'])
    await box.press('ArrowDown')
    await box.press('Enter')
    await expect(box).toHaveValue('[todo t2] Review the plugin PR ')

    // `@` keeps the other plugin's group, above the files
    await box.fill('@review')
    await expect.poll(rows, { timeout: 10_000 }).toEqual(['plugin:at-todos', 'file:'])

    // `%` opens nothing until its plugin is on; then coming back to the page is enough
    await box.fill('%re')
    await phone.waitForTimeout(800)
    await expect(menu).toBeHidden()
    await page.evaluate(() => window.api.setPluginEnabled('late-todos', true))
    await expect.poll(() => page.evaluate(() => window.api.pluginMentionTriggers()), { timeout: 15_000 }).toEqual(['&', '%'])
    await phone.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await expect.poll(rows, { timeout: 10_000 }).toEqual(['plugin:late-todos', 'plugin:late-todos'])
})
