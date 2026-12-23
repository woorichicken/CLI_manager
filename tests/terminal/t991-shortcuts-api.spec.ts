import { test, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult, REPO_ROOT, resizeMainWindow, waitForBufferText } from './helpers'

/**
 * T991 — quick replies and shortcuts changed through the Control API in the app: the open Chat, the open Settings window
 * (with what the person typed there) and a phone page on screen all follow without a reload, and Save in that window
 * puts nothing back.
 */

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const SESSION = 't991-claude'
const SESSION_ID = '00000000-0000-4000-8000-00000000c991'
const OWNER = 'owner-t991@example.com'
const PORT = 47991

let result: LaunchResult | null = null
let home = ''
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
    if (home) fs.rmSync(home, { recursive: true, force: true })
    home = ''
})

const savedSettings = (userDataDir: string): Record<string, any> => JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8')).settings
const chips = (root: Page | Locator): Promise<string[]> =>
    root.getByTestId('chat-quick-replies').getByRole('button').allTextContents().then((texts) => texts.map((text) => text.trim())).catch(() => [])

async function openPhone(app: ElectronApplication, url: string): Promise<Page> {
    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow, session }, o) => {
        session.fromPartition(o.partition).webRequest.onBeforeSendHeaders((details, callback) => {
            callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } })
        })
        const win = new BrowserWindow({ width: 390, height: 844, useContentSize: true, show: false, webPreferences: { partition: o.partition, backgroundThrottling: false } })
        void win.loadURL(o.url)
    }, { url, partition: 't991-phone', owner: OWNER })
    const phone = await opened
    await phone.waitForLoadState('domcontentloaded')
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await phone.reload()
    await phone.waitForLoadState('domcontentloaded')
    return phone
}

test('T991 the Chat, the open Settings window and a phone on screen follow the API; unsaved edits stay', async () => {
    test.setTimeout(150_000)
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t991-')))
    const project = path.join(home, 'project')
    const manager = path.join(home, 'manager')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const transcript = path.join(claudeDir, 'projects', project.replace(/[^a-zA-Z0-9]/g, '-'), `${SESSION_ID}.jsonl`)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.writeFileSync(transcript, '')
    const statusFile = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    result = await launchAppWithWorkspaces(
        [{ id: 'w-t991', name: 'T991 project', path: project, sessions: [{ id: SESSION, name: 'T991 Claude', cliSessionId: SESSION_ID, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript} --work-ms 300 --mode-row none` }] }],
        {
            settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 }, phone: { enabled: true, port: PORT }, chat: { dictationLog: false } },
            env: { CLIMANAGER_HOME: manager, CODEX_HOME: path.join(home, 'codex'), CLAUDE_CONFIG_DIR: claudeDir, CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile }
        }
    )
    const { app, page, userDataDir } = result
    await resizeMainWindow(app, 1280, 860)
    const discovery = path.join(manager, 'control-api.json')
    await expect.poll(() => fs.existsSync(discovery), { timeout: 15_000 }).toBe(true)
    const { url, token } = JSON.parse(fs.readFileSync(discovery, 'utf8')) as { url: string; token: string }
    const api = async (method: string, route: string, body?: unknown): Promise<{ status: number; json: any }> => {
        const res = await fetch(url + route, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
        return { status: res.status, json: await res.json() }
    }

    await waitForBufferText(page, SESSION, 'Claude Code (mock)', 20_000)
    await page.getByText('T991 Claude', { exact: true }).first().click()
    await page.getByTestId('view-toggle-chat').click()
    const chat = page.locator('[data-testid="chat-view"][data-session-id]:visible')
    await expect(chat.getByTestId('chat-composer')).toBeVisible()
    const phone = await openPhone(app, `http://127.0.0.1:${PORT}/?session=${SESSION}&view=chat`)
    await expect(phone.getByTestId('chat-composer')).toBeVisible({ timeout: 15_000 })
    expect(await chips(phone), 'no list saved on this Mac: the phone shows none').toEqual([])

    const settings = page.locator('.w-\\[800px\\]')
    await page.locator('button[title^="Settings"]').first().click()
    await settings.getByTestId('settings-category-chat').click()
    const editor = settings.getByTestId('quick-reply-editor')
    if (!(await editor.isVisible())) await settings.getByTestId('chat-setting-quick-replies').click()
    await expect(editor).toBeVisible()
    const rows = (): Promise<string[]> => editor.locator('input[data-testid^="quick-reply-text-"]').evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value))
    expect(await rows()).toEqual(['continue', 'yes', 'no', 'retry'])
    await editor.getByTestId('quick-reply-add').click()
    await page.keyboard.type('typed here')

    // --- Quick replies: the window keeps the unsaved row and its caret, the phone shows the new list -------------
    const added = await api('POST', '/v1/quick-replies', { text: '계속 진행', color: 'green', index: 0 })
    expect(added.status, JSON.stringify(added.json)).toBe(201)
    await expect.poll(rows, 'the open Settings window follows, with the unsaved row').toEqual(['계속 진행', 'continue', 'yes', 'no', 'retry', 'typed here'])
    await expect(editor.getByTestId('quick-reply-text-5'), 'the caret stays in the row').toBeFocused()
    await page.keyboard.type('!')
    expect((await rows())[5]).toBe('typed here!')
    await expect.poll(() => chips(phone), { message: 'a phone page on screen follows with no reload', timeout: 15_000 }).toEqual(['계속 진행', 'continue', 'yes', 'no', 'retry'])

    // --- The Chat switch is open; a locked field beside it refuses the whole patch ------------------------------
    const mixed = await api('PATCH', '/v1/settings', { chat: { showQuickReplies: true, dictationLog: true } })
    expect(mixed).toMatchObject({ status: 403, json: { error: { code: 'setting_locked', key: 'chat.dictationLog' } } })
    expect(savedSettings(userDataDir).chat.showQuickReplies).toBeUndefined()
    expect((await api('PATCH', '/v1/settings', { chat: { showQuickReplies: true } })).status).toBe(200)
    await expect.poll(() => chips(chat), 'the Chat behind Settings shows the chips').toEqual(['계속 진행', 'continue', 'yes', 'no', 'retry'])

    // --- Shortcuts: one recorded in the window and not saved, another set by the API ------------------------------
    await settings.getByTestId('settings-category-keyboard').click()
    const keysOf = (label: string): Locator => settings.locator('div.justify-between.py-2', { has: page.getByText(label, { exact: true }) }).getByRole('button')
    await keysOf('Close Other Tabs').click()
    await page.keyboard.press('Meta+Shift+U')
    await expect(keysOf('Close Other Tabs')).toContainText('U')
    expect((await api('PATCH', '/v1/keyboard-shortcuts/toggleSidebar', { modifiers: ['mod', 'alt'], code: 'y' })).status).toBe(200)
    await expect(keysOf('Toggle Sidebar'), 'the open window shows the API\'s keys').toContainText('Y')
    await expect(keysOf('Close Other Tabs'), 'the recorded keys stay').toContainText('U')

    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(settings).toHaveCount(0)
    await expect.poll(() => savedSettings(userDataDir).chat.quickReplies).toEqual(['계속 진행', 'continue', 'yes', 'no', 'retry', 'typed here!'])
    expect(savedSettings(userDataDir).chat).toMatchObject({ quickReplyColors: { '계속 진행': 'green' }, showQuickReplies: true, dictationLog: false })
    expect(savedSettings(userDataDir).keyboard.shortcuts).toMatchObject({ toggleSidebar: { code: 'y' }, closeOtherTabs: { code: 'u' } })

    // --- The new keys work at once, in the window that was open --------------------------------------------------
    const sidebar = page.getByText('T991 project', { exact: true }).first()
    await expect(sidebar).toBeVisible()
    expect((await api('PATCH', '/v1/keyboard-shortcuts/toggleSidebar', { modifiers: ['mod', 'shift'], code: 'y' })).status).toBe(200)
    await page.waitForTimeout(300)
    await page.keyboard.press('Meta+Shift+Y')
    await expect(sidebar).toBeHidden()
    await page.keyboard.press('Meta+Shift+Y')
    await expect(sidebar).toBeVisible()
    expect((await api('DELETE', '/v1/keyboard-shortcuts/toggleSidebar')).json.shortcut.changed).toBe(false)
    await page.waitForTimeout(300)
    await page.keyboard.press('Meta+b')
    await expect(sidebar).toBeHidden()
})
