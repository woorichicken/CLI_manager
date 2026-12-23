import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'
import { chat, mockAgent, resize, showChat } from './fixtures/starred'

/**
 * T904 — Settings › Chat «Show progress reports» (f2a0aafe): what Codex says between its steps. Off, the default: inside
 * the folded work, as before. On: words between the work blocks, on the Mac and on a phone; not the answer («Copy
 * answer» leaves them out). The settings API sets it and the open window follows.
 * `T904_SHOTS=<dir>`, `T904_LABEL`; `T904_BEFORE=1` only takes screens (an old build through CLIMANAGER_TEST_APP_ROOT).
 */

const SHOTS = process.env.T904_SHOTS ?? ''
const LABEL = process.env.T904_LABEL ?? 'after'
const OWNER = 'owner@example.com'
const CODEX = '90400000-0000-4000-8000-00000000a001'
const CODEX_ID = '00000000-0000-4000-8000-000000090401'
const REPORTS = ['I am reading the build script first.', 'The cache key ignores the lockfile, so an old bundle is reused. I am changing the key.']

let result: LaunchResult | null = null
let home = ''
test.beforeEach(() => { home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t904-'))) })
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
    fs.rmSync(home, { recursive: true, force: true })
})

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(300)
    await page.screenshot({ path: path.join(SHOTS, `t904-${LABEL}-${name}.png`) })
}

function rollout(file: string, cwd: string): void {
    const at = (s: number): string => new Date(Date.UTC(2026, 11, 22, 2, 0, s)).toISOString()
    const event = (s: number, payload: object) => ({ timestamp: at(s), type: 'event_msg', payload })
    const exec = (s: number, id: string, cmd: string, output: string) => [
        { timestamp: at(s), type: 'response_item', payload: { type: 'custom_tool_call', name: 'exec', call_id: id, status: 'completed', input: `text(await tools.exec_command({cmd:"${cmd}",max_output_tokens:1500}));\n` } },
        { timestamp: at(s + 1), type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: id, output } }
    ]
    const records = [
        { timestamp: at(0), type: 'session_meta', payload: { id: CODEX_ID, cwd, source: 'cli', originator: 'codex_cli_rs' } },
        event(1, { type: 'task_started', turn_id: 't1' }),
        event(1, { type: 'user_message', message: 'Why does the site show the old build?', kind: 'plain' }),
        event(3, { type: 'agent_message', message: REPORTS[0], phase: 'commentary' }),
        ...exec(5, 'c1', 'cat scripts/build.sh', 'KEY=$(date +%F)'),
        ...exec(9, 'c2', 'git log -3', 'abc bump deps'),
        event(20, { type: 'agent_message', message: REPORTS[1], phase: 'commentary' }),
        ...exec(24, 'c3', 'pnpm build', 'built in 9s'),
        event(40, { type: 'agent_message', message: 'Fixed. The cache key now includes the lockfile, so a new dependency makes a new build.', phase: 'final_answer' }),
        event(41, { type: 'task_complete', turn_id: 't1', duration_ms: 40_000 })
    ]
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, records.map((record) => JSON.stringify(record)).join('\n') + '\n')
}

test('T904 progress reports: inside the work by default, between it when on — Mac, settings API and phone', async () => {
    test.setTimeout(150_000)
    const project = path.join(home, 'project')
    const codexDir = path.join(home, 'codex')
    const clim = path.join(home, 'clim')
    fs.mkdirSync(project)
    const file = path.join(codexDir, 'sessions', '2026', '12', '22', `rollout-2026-12-22T11-00-00-${CODEX_ID}.jsonl`)
    rollout(file, project)
    const status = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(status, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    result = await launchAppWithWorkspaces([{
        id: 'w-t904', name: 'site', path: project,
        sessions: [{ id: CODEX, name: 'Old build', cliSessionId: CODEX_ID, cliToolName: 'codex', cliCommand: mockAgent(path.join(home, 'bin'), file, 'codex') }]
    }], {
        env: { CLAUDE_CONFIG_DIR: path.join(home, 'claude'), CODEX_HOME: codexDir, CLIMANAGER_HOME: clim, CLIMANAGER_PHONE_TAILSCALE_STATUS: status },
        settings: { controlApi: { enabled: true, port: 0 }, phone: { enabled: true, port: 0 } }
    })
    const { app, page } = result
    await resize(app, 1200, 800)
    await showChat(page, CODEX)
    const reports = chat(page).getByTestId('chat-report')
    const work = chat(page).getByTestId('chat-work-block')

    // ① off: one folded block, the words inside it
    await expect(work).toHaveCount(1)
    await expect(reports).toHaveCount(0)
    await expect(chat(page).getByText(REPORTS[0])).toHaveCount(0)
    await shot(page, 'chat-off')
    if (process.env.T904_BEFORE) return

    // ② Settings › Chat
    await page.keyboard.press('Meta+,')
    await page.getByTestId('settings-category-chat').click()
    const toggle = page.getByTestId('chat-setting-progress-reports')
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await toggle.scrollIntoViewIfNeeded()
    await toggle.click()
    await shot(page, 'settings')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(reports).toHaveText(REPORTS)
    await expect(work).toHaveCount(2)
    // the turn's length is not said twice; the answer is still the answer
    await expect(work.getByText(/Worked for/)).toHaveCount(0)
    await expect(chat(page).getByTestId('chat-answer')).toHaveCount(1)
    const order = await chat(page).locator('[data-testid="chat-report"], [data-testid="chat-work-block"], [data-testid="chat-answer"]').evaluateAll((all) => all.map((el) => el.getAttribute('data-testid')))
    expect(order).toEqual(['chat-report', 'chat-work-block', 'chat-report', 'chat-work-block', 'chat-answer'])
    await shot(page, 'chat-on')

    // ③ the phone follows
    const port = (await page.evaluate(() => window.api.getPhoneState())).port
    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow, session }, o) => {
        session.fromPartition('t904-phone').webRequest.onBeforeSendHeaders((details, callback) => callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } }))
        const win = new BrowserWindow({ width: 390, height: 844, useContentSize: true, show: false, webPreferences: { partition: 't904-phone', backgroundThrottling: false } })
        void win.loadURL(o.url)
    }, { url: `http://127.0.0.1:${port}/?session=${CODEX}&view=chat`, owner: OWNER })
    const phone = await opened
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true })
    await expect(phone.getByTestId('chat-report')).toHaveText(REPORTS, { timeout: 20_000 })
    await shot(phone, 'phone-on')

    // ④ the settings API turns it off; the open chat follows
    const { url, token } = JSON.parse(fs.readFileSync(path.join(clim, 'control-api.json'), 'utf8')) as { url: string; token: string }
    const answer = await fetch(`${url}/v1/settings`, { method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ showProgressReports: false }) })
    expect(answer.status, await answer.text()).toBe(200)
    await expect(reports).toHaveCount(0)
    await expect(work).toHaveCount(1)
})
