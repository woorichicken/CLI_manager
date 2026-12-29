import { test, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult, REPO_ROOT, resizeMainWindow, waitForBufferText } from './helpers'

/**
 * T2029 — decision 0042 in the app: the chips of the Chat and of a phone page on screen are the list of the Mac that was
 * chosen, and this Mac's own again once it is chosen, with no reload.
 */

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const SESSION = 't2029-claude'
const SESSION_ID = '00000000-0000-4000-8000-000000002029'
const OWNER = 'owner-t2029@example.com'
const PORT = 42029
const ME = 'mac-book-t2029'
const DESK = 'mac-desk-t2029'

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
    }, { url, partition: 't2029-phone', owner: OWNER })
    const phone = await opened
    await phone.waitForLoadState('domcontentloaded')
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await phone.reload()
    await phone.waitForLoadState('domcontentloaded')
    return phone
}

test('T2029 the Chat and a phone show the list this Mac uses, and its own again', async () => {
    test.setTimeout(150_000)
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t2029-')))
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
        [{ id: 'w-t2029', name: 'T2029 project', path: project, sessions: [{ id: SESSION, name: 'T2029 Claude', cliSessionId: SESSION_ID, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript} --work-ms 300 --mode-row none` }] }],
        {
            settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 }, phone: { enabled: true, port: PORT }, chat: { showQuickReplies: true, quickReplies: ['mine'], quickReplyColors: { mine: 'red' } } },
            userDataFiles: { 'host-catalog/store.json': JSON.stringify({ v: 1, store: { me: { id: ME, name: 'Book' }, seq: 0, macs: [], rows: [] } }) },
            config: { macGroup: { me: ME, group: { id: 'group-t2029', rows: [{ id: ME, name: 'Book', version: 1, at: 5, by: ME }, { id: DESK, name: 'Desk', version: 1, at: 7, by: ME }] } }, quickReplySource: { id: DESK, list: { quickReplies: ['from Desk', 'ship it'], quickReplyColors: { 'ship it': 'green' } } } },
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
    await page.getByText('T2029 Claude', { exact: true }).first().click()
    await page.getByTestId('view-toggle-chat').click()
    const chat = page.locator('[data-testid="chat-view"][data-session-id]:visible')
    await expect(chat.getByTestId('chat-composer')).toBeVisible()
    const phone = await openPhone(app, `http://127.0.0.1:${PORT}/?session=${SESSION}&view=chat`)
    await expect(phone.getByTestId('chat-composer')).toBeVisible({ timeout: 15_000 })

    await expect.poll(() => chips(chat)).toEqual(['from Desk', 'ship it'])
    await expect(chat.getByTestId('chat-quick-replies').getByRole('button', { name: 'ship it' })).toHaveAttribute('data-color', 'green')
    await expect.poll(() => chips(phone)).toEqual(['from Desk', 'ship it'])
    expect((await api('GET', '/v1/quick-replies')).json).toMatchObject({ from: { name: 'Desk' }, quickReplies: [{ text: 'from Desk' }, { text: 'ship it' }] })
    expect(savedSettings(userDataDir).chat.quickReplies, 'what an older app would show').toEqual(['mine'])

    expect((await api('PATCH', '/v1/quick-reply-source', { from: null })).status).toBe(200)
    await expect.poll(() => chips(chat)).toEqual(['mine'])
    await expect.poll(() => chips(phone), { message: 'a phone page on screen follows with no reload', timeout: 15_000 }).toEqual(['mine'])
    expect(savedSettings(userDataDir).chat).toEqual({ showQuickReplies: true, quickReplies: ['mine'], quickReplyColors: { mine: 'red' } })
})
