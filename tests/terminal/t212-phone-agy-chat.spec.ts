import { test, expect, type CDPSession, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { rowsStandStill } from './fixtures/phone-rows'
import { createRequire } from 'module'
import type { DatabaseSync as DatabaseSyncType } from 'node:sqlite'
import { closeApp, launchAppWithWorkspaces, type LaunchResult, REPO_ROOT, resizeMainWindow, waitForBufferText } from './helpers'
import { chatAgentOf } from '../../src/shared/conversation'
import type { PhoneSession } from '../../src/shared/phone'
import { endWarning } from '../../src/renderer/src/phone/PhoneEndSheet'
import { sendOutcome } from '../../src/renderer/src/phone/docMessages'
import { dropletFor, nextSeen } from '../../src/renderer/src/phone/droplets'

/**
 * T212 — Antigravity CLI (agy) and OpenCode sessions on the phone page (phone-parity-1128).
 *
 * The Mac reads and drives Chat for agy (T178) and OpenCode (T195), while the phone server
 * previously checked only `claude` / `codex`. Here:
 *  - Unit: `chatAgentOf` parses all four ChatAgent values and rejects shells/unknowns;
 *    `endWarning`, `sendOutcome` (doc comment sheet), and `dropletFor` name/handle agy and OpenCode.
 *  - App + 390x844 touch phone (Tailscale owner header):
 *    - `/api/phone/sessions` reports `agent: 'agy'` and `agent: 'opencode'`;
 *    - opening each row shows the Chat tab (`phone-lens-chat`) active and renders the seeded turns;
 *    - sending from the phone Chat reaches the mock and its answer appears in Chat;
 *    - agy's `/` commands are listed (75c9209c — its built-ins, the same list as the Mac's) and the phone's
 *      composer opens the menu for a `/` opening the message; OpenCode's built-ins the same way;
 *    - unsupported controls stay absent (no `chat-fork`, read-only model chip,
 *      no question card on agy's `ASK` dialog and follow-up send refused as `asking a question`).
 */

const { DatabaseSync } = createRequire(__filename)('node:sqlite') as { DatabaseSync: typeof DatabaseSyncType }
const OWNER = 'owner-t212@example.com'
const AGY_MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/agy-mock.cjs')
const OC_MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/opencode-mock.cjs')
const AGY_SESSION_ID = 't212-agy-000-4000-8000-000000000001'
const OC_SESSION_ID = 't212-oc-0000-4000-8000-000000000002'
const RESUMED_AGY_ID = '00000000-0000-4000-8000-00000000212a'
const RESUMED_OC_ID = 'ses_t212resumed0000000000000'

test('T212 unit: chatAgentOf, endWarning, sendOutcome, and droplets handle agy and opencode', () => {
    expect(chatAgentOf('claude')).toBe('claude')
    expect(chatAgentOf('codex')).toBe('codex')
    expect(chatAgentOf('agy')).toBe('agy')
    expect(chatAgentOf('opencode')).toBe('opencode')
    for (const other of [undefined, null, '', 'zsh', 'bash', 'gemini']) {
        expect(chatAgentOf(other), String(other)).toBeNull()
    }

    expect(endWarning({ agent: 'agy', state: 'working' })).toBe('Antigravity is still working — it will be stopped.')
    expect(endWarning({ agent: 'agy', state: 'waiting' })).toBe('Antigravity is waiting for your answer — ending drops the question.')
    expect(endWarning({ agent: 'opencode', state: 'working' })).toBe('OpenCode is still working — it will be stopped.')
    expect(endWarning({ agent: 'opencode', state: 'waiting' })).toBe('OpenCode is waiting for your answer — ending drops the question.')

    expect(sendOutcome({ status: 'queued' }, { id: 's1', name: 'Agy', agent: 'agy' })).toEqual({
        kind: 'done',
        notice: 'Antigravity is working — it gets this when the turn ends.'
    })
    expect(sendOutcome({ status: 'queued' }, { id: 's2', name: 'OC', agent: 'opencode' })).toEqual({
        kind: 'done',
        notice: 'OpenCode is working — it gets this when the turn ends.'
    })

    for (const agent of ['agy', 'opencode'] as const) {
        const row = (state: PhoneSession['state']): PhoneSession => ({
            id: `s-${agent}`,
            name: `Session ${agent}`,
            workspaceId: 'w',
            workspaceName: 'W',
            agent,
            state
        })
        const seen = nextSeen(new Map(), [row('working')], 100_000)
        expect(dropletFor(seen, [row('idle')], null, 200_000)).toEqual({
            sessionId: `s-${agent}`,
            name: `Session ${agent}`,
            kind: 'finished'
        })
    }
})

let result: LaunchResult | null = null
const tempDirs: string[] = []
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

/** a 390x844 touch phone let in as `tailscale serve` lets the Mac's owner in */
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
        { url, partition: 't212-phone', owner: OWNER }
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

/** a short CDP touch on the middle of the element — a finger, not a mouse */
async function tap(cdp: CDPSession, page: Page, selector: string): Promise<void> {
    const box = await page.locator(selector).first().boundingBox()
    expect(box, selector).not.toBeNull()
    const at = { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
    await page.waitForTimeout(60)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

function sandbox() {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t212-')))
    tempDirs.push(root)
    const home = path.join(root, 'home')
    const bin = path.join(root, 'bin')
    const project = path.join(root, 'project')
    const agyHome = path.join(root, 'agy-data')
    const xdgData = path.join(root, 'xdg-data')
    for (const dir of [home, bin, project, agyHome, path.join(xdgData, 'opencode')]) fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(home, '.zshrc'), `export PATH=${JSON.stringify(bin)}:$PATH\n`)
    for (const [name, mock] of [
        ['agy', AGY_MOCK],
        ['opencode', OC_MOCK]
    ] as const) {
        const launcher = path.join(bin, name)
        fs.writeFileSync(launcher, `#!${process.execPath}\nrequire(${JSON.stringify(mock)})\n`)
        fs.chmodSync(launcher, 0o755)
    }
    const statusFile = path.join(root, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    return { root, home, bin, project, agyHome, xdgData, statusFile }
}

function seedAgyLedger(agyHome: string, id: string): void {
    const file = path.join(agyHome, 'brain', id, '.system_generated', 'logs', 'transcript_full.jsonl')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const rows = [
        { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-11-28T03:00:00Z', content: '<USER_REQUEST>\nList the files here\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nx\n</ADDITIONAL_METADATA>' },
        { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-11-28T03:00:01Z', model: 'gemini-3.8-flash-low', content: '', tool_calls: [{ name: 'run_command', args: { CommandLine: 'ls -la' } }] },
        { step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: '2026-11-28T03:00:02Z', content: 'Created At: 2026-11-28T12:00:02+09:00\nCompleted At: 2026-11-28T12:00:02+09:00\ntotal 0\nnotes.txt' },
        { step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-11-28T03:00:03Z', model: 'gemini-3.8-flash-low', content: 'There is one file, notes.txt.' }
    ]
    fs.writeFileSync(file, rows.map((row) => JSON.stringify(row)).join('\n') + '\n')
}

function seedOpencodeStore(xdgData: string, project: string, id: string): void {
    const db = new DatabaseSync(path.join(xdgData, 'opencode', 'opencode.db'))
    db.exec('PRAGMA journal_mode = WAL')
    db.exec(`
CREATE TABLE session_v2 (id text PRIMARY KEY, project_id text NOT NULL, parent_id text, slug text NOT NULL, directory text NOT NULL,
  title text, version text NOT NULL, revert text, model text, time_created integer NOT NULL, time_updated integer NOT NULL);
CREATE TABLE session_message (id text PRIMARY KEY, session_id text NOT NULL, type text NOT NULL, seq integer NOT NULL,
  time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL, UNIQUE(session_id, seq));`)
    const t = Date.parse('2026-11-28T03:00:00Z')
    db.prepare("INSERT INTO session_v2 (id, project_id, slug, directory, title, version, time_created, time_updated) VALUES (?, 'global', 's', ?, 'Listing the files', '2.4.3', ?, ?)").run(id, project, t, t + 9)
    const message = (msgId: string, type: string, seq: number, data: object) => db.prepare('INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)').run(msgId, id, type, seq, t + seq, t + seq, JSON.stringify(data))
    message('msg_t212a', 'user', 1, { text: 'List the files here', time: { created: t + 1 } })
    message('msg_t212b', 'assistant', 2, { finish: 'stop', model: { id: 'mock-model', providerID: 'mock' }, content: [{ type: 'text', text: 'There is one file, notes.txt.' }] })
    db.close()
}

test('T212 app: phone opens agy and OpenCode sessions in Chat, sends messages, and hides unsupported controls', async () => {
    test.setTimeout(180_000)
    const box = sandbox()
    seedAgyLedger(box.agyHome, RESUMED_AGY_ID)
    seedOpencodeStore(box.xdgData, box.project, RESUMED_OC_ID)

    result = await launchAppWithWorkspaces(
        [
            {
                id: 'ws-t212',
                name: 'T212 project',
                path: box.project,
                sessions: [
                    { id: AGY_SESSION_ID, name: 'T212 agy', cliSessionId: RESUMED_AGY_ID, cliToolName: 'agy', cliCommand: 'agy --model gemini-3.8-flash-low' },
                    { id: OC_SESSION_ID, name: 'T212 opencode', cliSessionId: RESUMED_OC_ID, cliToolName: 'opencode', cliCommand: 'opencode --standalone' }
                ]
            }
        ],
        {
            settings: { phone: { enabled: true, port: 0 }, showHomeWorkspace: false },
            env: {
                HOME: box.home,
                ZDOTDIR: box.home,
                PATH: `${box.bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
                SHELL: '/bin/zsh',
                ANTIGRAVITY_APP_DATA_DIR: box.agyHome,
                XDG_DATA_HOME: box.xdgData,
                AGY_MOCK_WORK_MS: '400',
                OPENCODE_MOCK_WORK_MS: '400',
                OPENCODE_MOCK_VERSION: '2',
                CLIMANAGER_AGY_SYNC_MS: '300',
                CLIMANAGER_OPENCODE_SYNC_MS: '300',
                CLIMANAGER_PHONE_TAILSCALE_STATUS: box.statusFile,
                CLIMANAGER_HOME: path.join(box.root, 'climanager')
            }
        }
    )
    const { app, page } = result
    await resizeMainWindow(app, 1280, 800)
    await expect.poll(() => page.evaluate(() => window.api.getPhoneState().then((s) => s.running)), { timeout: 15_000 }).toBe(true)
    const port = (await page.evaluate(() => window.api.getPhoneState())).port

    // wait for both resumed mocks on the Mac
    await waitForBufferText(page, AGY_SESSION_ID, 'Antigravity CLI (mock)', 30_000)
    await waitForBufferText(page, OC_SESSION_ID, 'OpenCode (mock)', 30_000)

    const { phone, cdp } = await openPhone(app, `http://127.0.0.1:${port}/`)
    const row = (id: string) => `[data-testid="phone-session-row"][data-session-id="${id}"]`
    await expect(phone.locator(row(AGY_SESSION_ID))).toBeVisible({ timeout: 15_000 })
    await expect(phone.locator(row(OC_SESSION_ID))).toBeVisible({ timeout: 15_000 })

    // --- /api/phone/sessions reports agent: 'agy' and 'opencode'; the `/` commands of both ---
    const sessions = await phone.evaluate(async () => ((await (await fetch('/api/phone/sessions')).json()) as { sessions: PhoneSession[] }).sessions)
    expect(sessions.find((s) => s.id === AGY_SESSION_ID)?.agent).toBe('agy')
    expect(sessions.find((s) => s.id === OC_SESSION_ID)?.agent).toBe('opencode')
    const agyCommands = await phone.evaluate(async (id) => (await (await fetch(`/api/phone/chat/${id}/commands`)).json()) as { commands: Array<{ name: string; source: string }> }, AGY_SESSION_ID)
    expect(agyCommands.commands.filter((command) => command.source === 'builtin').map((command) => command.name)).toEqual(expect.arrayContaining(['help', 'credits', 'projects']))
    const ocCommands = await phone.evaluate(async (id) => (await (await fetch(`/api/phone/chat/${id}/commands`)).json()) as { commands: Array<{ name: string; source: string }> }, OC_SESSION_ID)
    expect(ocCommands.commands.filter((command) => command.source === 'builtin').map((command) => command.name)).toEqual(expect.arrayContaining(['help', 'models', 'undo']))

    // --- agy on the phone: opens in Chat, seeded turn shown, send works, no fork / question card ---
    await tap(cdp, phone, row(AGY_SESSION_ID))
    await expect(phone.getByTestId('phone-session')).toHaveAttribute('data-lens', 'chat', { timeout: 10_000 })
    const agyChatTab = phone.getByTestId('phone-lens-chat')
    await expect(agyChatTab).toBeVisible()
    await expect(agyChatTab).toHaveAttribute('aria-pressed', 'true')

    const agyChat = phone.getByTestId('chat-view')
    await expect(agyChat.locator('[data-testid="chat-turn"][data-role="user"]').first()).toContainText('List the files here', { timeout: 15_000 })
    await expect(agyChat.locator('[data-testid="chat-answer"]', { hasText: 'There is one file, notes.txt.' })).toBeVisible()
    await expect(agyChat.getByTestId('chat-turn-agent').first()).toHaveText('Antigravity')
    // the turn-end line follows to the phone (fb-1205 ddb24d92): agy records when its last answer started, not how long
    await expect(agyChat.getByTestId('chat-turn-done').first()).toHaveText(/^last answer /)
    await expect(agyChat.getByTestId('chat-turn-done').first()).not.toContainText('Took')
    await expect(agyChat.getByTestId('chat-model-chip')).toHaveAttribute('data-readonly', 'true')
    await expect(agyChat.getByTestId('chat-fork')).toHaveCount(0)

    const agyComposer = agyChat.getByTestId('chat-composer')
    // the `/` menu opening the message (75c9209c); after words a built-in opens nothing (no skill here)
    await agyComposer.fill('/cred')
    await expect(agyChat.getByTestId('chat-complete-row').filter({ hasText: '/credits' })).toHaveCount(1, { timeout: 10_000 })
    await agyComposer.fill('hi /cred')
    await expect(agyChat.getByTestId('chat-complete')).toHaveCount(0)
    await agyComposer.fill('hello from phone agy')
    await tap(cdp, phone, '[data-testid="chat-send"]')
    await waitForBufferText(page, AGY_SESSION_ID, 'ANSWER[3]: hello from phone agy', 15_000)
    await expect(agyChat.locator('[data-testid="chat-answer"]', { hasText: 'ANSWER[3]: hello from phone agy' })).toBeVisible({ timeout: 15_000 })
    await expect(agyChat.getByTestId('chat-fork')).toHaveCount(0)

    // fork endpoint refuses agy even if called directly
    const agyFork = await phone.evaluate(
        async (id) =>
            (
                await fetch(`/api/phone/chat/${id}/fork`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ request: { scope: 'whole', message: '', quote: false } })
                })
            ).json(),
        AGY_SESSION_ID
    )
    expect(agyFork).toMatchObject({ status: 'rejected', reason: 'no_conversation' })

    // agy question: no card on phone either, follow-up send refused as asking a question
    await agyComposer.fill('ASK')
    await tap(cdp, phone, '[data-testid="chat-send"]')
    await waitForBufferText(page, AGY_SESSION_ID, 'Question 1/1: Which color do you like?', 15_000)
    await expect(agyChat.getByTestId('chat-prompt-card')).toHaveCount(0)
    await agyComposer.fill('blue please')
    await tap(cdp, phone, '[data-testid="chat-send"]')
    await expect(agyChat.getByTestId('chat-composer-note')).toContainText('asking a question', { timeout: 10_000 })

    // --- OpenCode on the phone: opens in Chat, seeded turn shown, send works, no fork -------------
    await tap(cdp, phone, '[data-testid="phone-menu-button"]')
    await expect(phone.locator(row(OC_SESSION_ID))).toBeVisible({ timeout: 10_000 })
    await rowsStandStill(phone)
    await tap(cdp, phone, row(OC_SESSION_ID))
    await expect(phone.getByTestId('phone-session')).toHaveAttribute('data-lens', 'chat', { timeout: 10_000 })
    await expect(phone.getByTestId('phone-lens-chat')).toBeVisible()
    await expect(phone.getByTestId('phone-lens-chat')).toHaveAttribute('aria-pressed', 'true')

    const ocChat = phone.getByTestId('chat-view')
    await expect(ocChat.locator('[data-testid="chat-turn"][data-role="user"]').first()).toContainText('List the files here', { timeout: 15_000 })
    await expect(ocChat.locator('[data-testid="chat-answer"]', { hasText: 'There is one file, notes.txt.' })).toBeVisible()
    await expect(ocChat.getByTestId('chat-turn-agent').first()).toHaveText('OpenCode')
    await expect(ocChat.getByTestId('chat-model-chip')).toHaveAttribute('data-readonly', 'true')
    await expect(ocChat.getByTestId('chat-fork')).toHaveCount(0)

    const ocComposer = ocChat.getByTestId('chat-composer')
    await ocComposer.fill('/mod')
    await expect(ocChat.getByTestId('chat-complete-row').filter({ hasText: '/models' })).toHaveCount(1, { timeout: 10_000 })
    await ocComposer.fill('hello from phone oc')
    await tap(cdp, phone, '[data-testid="chat-send"]')
    await waitForBufferText(page, OC_SESSION_ID, 'ANSWER[2]: hello from phone oc', 15_000)
    await expect(ocChat.locator('[data-testid="chat-answer"]', { hasText: 'ANSWER[2]: hello from phone oc' })).toBeVisible({ timeout: 15_000 })
    await expect(ocChat.getByTestId('chat-fork')).toHaveCount(0)
})
