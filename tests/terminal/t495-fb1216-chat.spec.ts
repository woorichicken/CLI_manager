import { test, expect, type CDPSession, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult, REPO_ROOT, resizeMainWindow, termText, waitForBufferText } from './helpers'

/**
 * T495 — fb-1216 in the app.
 *
 * 4611b9d2 «질문이 GUI 에서 렌더링이 안됨»: a session whose terminal shows a real Claude Code 2.1.348 two-question screen
 * (fixtures/prompts/claude-2.1.348-ask-two-tabs-q1.txt, shown by an executable named «claude») — the Chat's card names
 * the question, not the key hint, and carries the question tabs.
 * 09f06926 · 956b3abb «오류는 GUI 에서도 빨간색으로»: a turn that ended on an API error (Claude's `isApiErrorMessage`
 * record) is drawn as Codex's «Turn failed» notice — red — on the Mac and on the phone; the answer before it is not.
 * 2f12b02b «내용이 있을때 색깔이 다른게 좋을듯함»: the phone's memo button is yellow on a session with a memo, as the
 * Mac's is, and plain on one without.
 *
 * Checks are soft so an old build (CLIMANAGER_TEST_APP_ROOT) runs to the end for its «before» captures:
 * T495_SHOTS=<dir> + T495_LABEL.
 */

const LABEL = process.env.T495_LABEL ?? 'after'
const OWNER = 'owner-t495@example.com'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const SHOW = path.join(REPO_ROOT, 'tests/terminal/fixtures/show-screen.cjs')
const PROMPTS = path.join(REPO_ROOT, 'tests/terminal/fixtures/prompts')
const TRANSCRIPTS = path.join(REPO_ROOT, 'tests/terminal/fixtures/transcripts')
const ASK_ID = 't495-ask-0000-4000-8000-000000000001'
const ERR_ID = 't495-err-0000-4000-8000-000000000002'
const ENOTFOUND = "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)"
const QUESTION = '지금 이 요청에 어떤 방향으로 답하면 좋을지 정해 주세요. 현재 작업 폴더에는 git 저장소가 없고, 앞선 대화에서 확인된 대상 파일도 없습니다. 그래서 회신 내용을 임의로 정하기보다, 원하시는 방향을 먼저 골라 주시면 그에 맞춰 진행하겠습니다.'
const MEMO_AMBER = 'rgb(161, 92, 7)' // phone light theme
const slug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')
const conversation = (n: number): string => `00000000-0000-4000-8000-0000000c495${n}`
const chat = (page: Page) => page.locator(`[data-testid="chat-view"][data-session-id]:visible`)

let result: LaunchResult | null = null
const tempDirs: string[] = []
test.afterEach(async () => {
    if (result) await closeApp(result).catch(() => result?.app.process().kill('SIGKILL'))
    result = null
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

async function shot(page: Page, name: string): Promise<void> {
    const dir = process.env.T495_SHOTS
    if (!dir) return
    fs.mkdirSync(dir, { recursive: true })
    await page.waitForTimeout(500)
    await page.screenshot({ path: path.join(dir, `${name}-${LABEL}.png`) })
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
    }, { url, partition: 't495-phone', owner: OWNER })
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
    const box = await page.locator(selector).first().boundingBox()
    expect(box, selector).not.toBeNull()
    const at = { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
    await page.waitForTimeout(60)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

test('T495 a 2.1.348 question is a card, an API error is red, the phone memo button shows a memo', async () => {
    test.setTimeout(180_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t495-'))
    tempDirs.push(home)
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const transcripts = path.join(claudeDir, 'projects', slug(project))
    fs.mkdirSync(transcripts, { recursive: true })
    fs.copyFileSync(path.join(TRANSCRIPTS, 'claude/tools.jsonl'), path.join(transcripts, `${conversation(1)}.jsonl`))
    const record = (uuid: string, parentUuid: string | null, type: 'user' | 'assistant', text: string, at: string, extra: Record<string, unknown> = {}): string =>
        JSON.stringify({ type, uuid, parentUuid, timestamp: at, message: { role: type, content: [{ type: 'text', text }], ...(type === 'assistant' ? { stop_reason: 'end_turn' } : {}) }, ...extra })
    const errFile = path.join(transcripts, `${conversation(2)}.jsonl`)
    fs.writeFileSync(errFile, [
        record('u1', null, 'user', 'Check the lane', '2026-12-13T03:00:00.000Z'),
        record('a1', 'u1', 'assistant', 'The lane is fine.', '2026-12-13T03:00:05.000Z'),
        record('u2', 'a1', 'user', 'Go on', '2026-12-13T03:01:00.000Z'),
        JSON.stringify({ type: 'assistant', uuid: 'e1', parentUuid: 'u2', timestamp: '2026-12-13T03:01:05.000Z', isApiErrorMessage: true, apiError: 'connection_failed', message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: ENOTFOUND }], stop_reason: 'stop_sequence' } })
    ].join('\n') + '\n')
    const screen = path.join(home, 'screen.txt')
    fs.writeFileSync(screen, fs.readFileSync(path.join(PROMPTS, 'claude-2.1.348-ask-two-tabs-q1.txt'), 'utf8').replace(/\s+$/, ''))
    const bin = path.join(home, 'bin')
    fs.mkdirSync(bin)
    const claude = path.join(bin, 'claude')
    fs.writeFileSync(claude, `#!/bin/sh\nexec node '${SHOW}' '${screen}'\n`, { mode: 0o755 })
    const statusFile = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    result = await launchAppWithWorkspaces(
        [{
            id: 'ws-t495',
            name: 'T495 project',
            path: project,
            sessions: [
                { id: ASK_ID, name: 'T495 Ask', cliSessionId: conversation(1), cliToolName: 'claude', cliCommand: `'${claude}'` },
                { id: ERR_ID, name: 'T495 Error', cliSessionId: conversation(2), cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${errFile} --continue`, memo: 'Ask about the lane later' }
            ]
        }],
        {
            settings: { phone: { enabled: true, port: 0 }, showHomeWorkspace: false },
            env: { CLAUDE_CONFIG_DIR: claudeDir, CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile, CLIMANAGER_HOME: path.join(home, 'climanager') }
        }
    )
    const { app, page } = result
    await resizeMainWindow(app, 1600, 900)

    // --- 4611b9d2: the 2.1.348 question is a card naming the question, with its tabs ---------------------------
    await page.getByText('T495 Ask', { exact: true }).first().click()
    await waitForBufferText(page, ASK_ID, 'to navigate', 20_000)
    await page.getByTestId('view-toggle-chat').click()
    const card = chat(page).getByTestId('chat-prompt-card')
    await expect(card).toBeVisible({ timeout: 15_000 })
    await shot(page, '4611b9d2-mac-card')
    await expect.soft(card.getByTestId('chat-prompt-question')).toHaveText(QUESTION)
    await expect.soft(card.getByTestId('chat-prompt-step')).toHaveCount(3)
    await expect.soft(card.getByTestId('chat-prompt-option')).toHaveCount(2)

    // --- 956b3abb · 09f06926: the API error is the red «Turn failed» notice -------------------------------------
    await page.getByText('T495 Error', { exact: true }).first().click()
    await expect.poll(async () => (await termText(page, ERR_ID)).includes('Claude Code (mock)'), { timeout: 30_000 }).toBe(true)
    await page.getByTestId('view-toggle-chat').click()
    await expect(chat(page).getByText(ENOTFOUND)).toBeVisible({ timeout: 15_000 })
    await shot(page, '956b3abb-mac-error')
    const error = chat(page).getByTestId('chat-api-error')
    await expect.soft(error).toHaveCount(1)
    await expect.soft(error).toContainText('Turn failed')
    await expect.soft(error).toHaveCSS('color', 'rgb(252, 165, 165)')
    await expect.soft(chat(page).getByText('The lane is fine.')).toHaveCSS('color', /^rgb\((?!252, 165, 165)/)

    // --- the phone: the same red notice; the memo button yellow where there is a memo --------------------------
    await expect.poll(() => page.evaluate(() => window.api.getPhoneState().then((s) => s.running)), { timeout: 15_000 }).toBe(true)
    const port = (await page.evaluate(() => window.api.getPhoneState())).port
    const { phone, cdp } = await openPhone(app, `http://127.0.0.1:${port}/`)
    const row = (id: string) => `[data-testid="phone-session-row"][data-session-id="${id}"]`
    await expect(phone.locator(row(ERR_ID))).toBeVisible({ timeout: 15_000 })
    await tap(cdp, phone, row(ERR_ID))
    await expect(phone.getByText(ENOTFOUND)).toBeVisible({ timeout: 15_000 })
    await expect(phone.locator('html')).toHaveAttribute('data-phone-theme', 'light')
    await expect.soft(phone.getByTestId('chat-api-error')).toHaveCSS('color', 'rgb(192, 31, 55)')
    const more = '[data-testid="phone-session-more"]'
    await expect(phone.locator(more).locator('.phone-session-more-dot')).toBeVisible()
    await tap(cdp, phone, more)
    const memo = phone.getByTestId('phone-memo-button')
    await expect(memo).toBeVisible()
    await shot(phone, '2f12b02b-phone-memo-on')
    await expect.soft(memo).toHaveAttribute('data-has-memo', 'true')
    await expect.soft(memo).toHaveCSS('color', MEMO_AMBER)
    await tap(cdp, phone, more)

    await phone.goBack()
    await expect(phone.locator(row(ASK_ID))).toBeVisible({ timeout: 15_000 })
    await tap(cdp, phone, row(ASK_ID))
    await expect(phone.locator(more)).toBeVisible()
    await expect(phone.locator(more).locator('.phone-session-more-dot')).toHaveCount(0)
    await tap(cdp, phone, more)
    await expect(phone.getByTestId('phone-memo-button')).toHaveAttribute('data-has-memo', 'false', { timeout: 15_000 })
    await shot(phone, '2f12b02b-phone-memo-off')
    await expect.soft(memo).not.toHaveCSS('color', MEMO_AMBER)
})
