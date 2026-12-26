import { test, expect, type Page, type ElectronApplication, type Locator, type CDPSession } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow, REPO_ROOT } from './helpers'
import { inputHash } from '../../src/main/ApiInputLog'

const OWNER = 'owner-t1606@example.com'
const id = 'notice-test'
const conversation = '00000000-0000-4000-8000-000000001606'
const notice = '[Notice · until released] Use the shared test queue. (No reply needed — keep doing what you were doing.)'
const at = (second: number) => new Date(Date.UTC(2026, 11, 26, 9, 0, second)).toISOString()

function history(cwd: string): string {
    const lines: object[] = [{ timestamp: at(0), type: 'session_meta', payload: { id: conversation, cwd, source: 'cli', originator: 'codex_cli_rs' } }]
    for (const [i, text] of ['What passed?', notice, 'Any other updates?'].entries()) {
        const start = i * 10
        const answer = i === 0 ? 'Both tests passed.' : ''
        const event = (type: string, seconds: number, fields: object) => lines.push({ timestamp: at(start + seconds), type: 'event_msg', payload: { type, turn_id: String(i), ...fields } })
        event('task_started', 0, {})
        event('user_message', 1, { message: text })
        lines.push({ timestamp: at(start + 2), type: 'response_item', payload: { type: 'message', role: 'assistant', phase: 'final_answer', content: [{ type: 'output_text', text: answer }] } })
        event('task_complete', 3, { last_agent_message: answer || null })
    }
    return lines.map(line => JSON.stringify(line)).join('\n') + '\n'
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
    }, { url, partition: 't1606-phone', owner: OWNER })
    const phone = await opened
    await phone.waitForLoadState('domcontentloaded')
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await phone.reload()
    await phone.waitForLoadState('domcontentloaded')
    return { phone, cdp }
}

async function tap(cdp: CDPSession, page: Page, target: Locator): Promise<void> {
    await target.first().scrollIntoViewIfNeeded()
    const box = await target.first().boundingBox()
    expect(box).not.toBeNull()
    const at = { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
    await page.waitForTimeout(60)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

test('T1606 Mac, phone and API keep the last real answer and distinguish a silent notice from a silent reply', async () => {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't1606-')))
    const project = path.join(home, 'project')
    const file = path.join(home, 'codex', 'sessions', '2026', '12', '26', 'rollout-2026-12-26T18-00-00-' + conversation + '.jsonl')
    fs.mkdirSync(project)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, history(project))
    const statusFile = path.join(home, 'tailscale.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    const cliCommand = 'node ' + path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs') + ' --agent codex --transcript ' + file
    const result = await launchAppWithWorkspaces(
        [{ id: 'ws', name: 'Notice QA', path: project, sessions: [{ id, name: 'Notice test', cliSessionId: conversation, cliToolName: 'codex', cliCommand }] }],
        {
            settings: { controlApi: { enabled: true, port: 0 }, phone: { enabled: true, port: 0 }, showHomeWorkspace: false },
            env: { CLAUDE_CONFIG_DIR: path.join(home, 'claude'), CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim'), CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile },
            userDataFiles: { 'api-inputs.json': JSON.stringify({ version: 1, sessions: { [id]: [{ h: inputHash(notice), at: Date.parse(at(11)), client: 'notice' }] } }) }
        }
    )
    try {
        const { app, page } = result
        await resizeMainWindow(app, 1280, 840)
        await page.getByText('Notice test', { exact: true }).first().click()
        await page.getByTestId('view-toggle-chat').click()
        const check = async (surface: Page, screen: string) => {
            const root = surface.locator('[data-testid="chat-view"]:visible').first()
            await expect(root.getByTestId('chat-api-mark')).toContainText('Session notice')
            await expect(root.getByTestId('chat-answer')).toHaveText('Both tests passed.')
            await expect(root.getByTestId('chat-working')).toHaveCount(0)
            if (process.env.T1606_SHOTS) {
                await surface.waitForTimeout(400)
                await surface.screenshot({ path: path.join(process.env.T1606_SHOTS, screen + '-' + (process.env.T1606_LABEL ?? 'after') + '.png'), scale: 'css' })
            }
            const labels = await root.getByTestId('chat-no-reply').allTextContents()
            expect.soft(labels).toEqual([expect.stringMatching(/^Notice received · No reply · .+/), expect.stringMatching(/^Finished · No reply · .+/)])
        }
        await check(page, 'mac')
        const port = (await page.evaluate(() => window.api.getPhoneState())).port
        const { phone, cdp } = await openPhone(app, 'http://127.0.0.1:' + port + '/')
        const row = phone.locator('[data-testid="phone-session-row"][data-session-id="' + id + '"]')
        await expect(row).toBeVisible()
        await tap(cdp, phone, row)
        await check(phone, 'phone')
        await phone.close()
        const discovery = JSON.parse(fs.readFileSync(path.join(home, 'clim', 'control-api.json'), 'utf8'))
        expect(discovery.pid).toBe(app.process().pid)
        const response = await fetch(discovery.url + '/v1/sessions/' + id + '/turns', { headers: { Authorization: 'Bearer ' + discovery.token } })
        expect(response.status).toBe(200)
        const snapshot = await response.json()
        expect(snapshot).toMatchObject({ total: 4, working: false })
        expect(snapshot.turns.slice(-2)).toMatchObject([
            { role: 'user', via: { client: 'notice' }, done: { at: at(13), noReply: true } },
            { role: 'user', done: { at: at(23), noReply: true } }
        ])
    } finally {
        await closeApp(result)
        fs.rmSync(home, { recursive: true, force: true })
    }
})
