import { test, expect, type CDPSession, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow, termText, waitForBufferText, writeToTerminal, REPO_ROOT, type LaunchResult } from './helpers'

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const OWNER = 'owner-t522@example.com'
const PAIRS = 30
const LABEL = process.env.METRICS_LABEL ?? 'current'
const OUT = process.env.T522_OUT ?? path.join(__dirname, 'results', LABEL)
const slug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')

type Agent = 'claude' | 'codex'
type Result = 'pass' | 'fail' | 'n/a'
interface Row { case: string; result: Result; ms: number; note?: string; shot?: string }

const question = (n: number): string => `Question ${n}: what is part ${n}?`
const answerText = (n: number): string => n === 0
    ? ['Answer 0 with a table.', '', '| file | lines |', '| --- | --- |', '| a.ts | 12 |', '| b.ts | 30 |'].join('\n')
    : [`Answer ${n}.`, '', ...Array.from({ length: 4 }, (_, row) => `- point ${row} of part ${n}`)].join('\n')

function claudeHistory(file: string, cwd: string): void {
    let counter = 0
    let parent: string | null = null
    const lines: string[] = []
    const record = (fields: Record<string, unknown>): void => {
        const uuid = `52200000-0000-4000-8000-${String(++counter).padStart(12, '0')}`
        lines.push(JSON.stringify({ uuid, parentUuid: parent, timestamp: new Date(Date.UTC(2026, 11, 17, 1, 0, counter)).toISOString(), sessionId: 's', cwd, ...fields }))
        parent = uuid
    }
    for (let n = 0; n < PAIRS; n++) {
        record({ type: 'user', message: { role: 'user', content: question(n) } })
        record({ type: 'assistant', message: { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: answerText(n) }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } } })
    }
    fs.writeFileSync(file, `${lines.join('\n')}\n`)
}

function codexHistory(file: string, cwd: string, id: string): void {
    let second = 0
    const at = (): string => new Date(Date.UTC(2026, 11, 17, 1, 0, ++second)).toISOString()
    const lines: unknown[] = [{ timestamp: at(), type: 'session_meta', payload: { id, cwd, source: 'cli', originator: 'codex_cli_rs' } }]
    for (let n = 0; n < PAIRS; n++) {
        const turn = `h${n}`
        lines.push({ timestamp: at(), type: 'event_msg', payload: { type: 'task_started', turn_id: turn } })
        lines.push({ timestamp: at(), type: 'event_msg', payload: { type: 'user_message', message: question(n), kind: 'plain' } })
        lines.push({ timestamp: at(), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: question(n) }] } })
        lines.push({ timestamp: at(), type: 'event_msg', payload: { type: 'agent_message', message: answerText(n), phase: 'final_answer' } })
        lines.push({ timestamp: at(), type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: answerText(n) }], phase: 'final_answer' } })
        lines.push({ timestamp: at(), type: 'event_msg', payload: { type: 'task_complete', turn_id: turn } })
    }
    fs.writeFileSync(file, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`)
}

function userTexts(agent: Agent, file: string): string[] {
    const texts: string[] = []
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
        if (!line) continue
        let record: { type?: string; message?: { content?: unknown }; payload?: { type?: string; message?: unknown } }
        try { record = JSON.parse(line) } catch { continue }
        if (agent === 'claude' && record.type === 'user') {
            const content = record.message?.content
            if (typeof content === 'string') texts.push(content)
            else if (Array.isArray(content)) texts.push(content.map((part: { text?: string }) => part.text ?? '').join('\n'))
        }
        if (agent === 'codex' && record.type === 'event_msg' && record.payload?.type === 'user_message' && typeof record.payload.message === 'string') texts.push(record.payload.message)
    }
    return texts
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
    }, { url, partition: 't522-phone', owner: OWNER })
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

let result: LaunchResult | null = null
const temps: string[] = []
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
    for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

for (const agent of ['claude', 'codex'] as const) {
    for (const screen of ['mac', 'phone'] as const) {
        test(`T522 ${agent} × ${screen}: history, send, multi-line, draft, queue, Stop, cards, slash, error`, async () => {
            test.setTimeout(300_000)
            const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `t522-${agent}-${screen}-`)))
            temps.push(home)
            const project = path.join(home, 'project')
            fs.mkdirSync(project)
            const claudeDir = path.join(home, 'claude')
            const codexDir = path.join(home, 'codex')
            const conversation = agent === 'claude' ? '00000000-0000-4000-8000-00000000522a' : '00000000-0000-4000-8000-00000000522b'
            const file = agent === 'claude'
                ? path.join(claudeDir, 'projects', slug(project), `${conversation}.jsonl`)
                : path.join(codexDir, 'sessions', '2026', '12', '17', `rollout-2026-12-17T10-00-00-${conversation}.jsonl`)
            fs.mkdirSync(path.dirname(file), { recursive: true })
            if (agent === 'claude') claudeHistory(file, project)
            else codexHistory(file, project, conversation)
            const statusFile = path.join(home, 'tailscale-status.json')
            fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
            const id = `t522-${agent}`
            const name = `T522 ${agent}`
            const command = agent === 'claude'
                ? `node ${MOCK} --transcript ${file} --work-ms 5000 --continue`
                : `node ${MOCK} --agent codex --transcript ${file} --work-ms 5000`
            result = await launchAppWithWorkspaces(
                [{ id: `w-${id}`, name: `T522 ${agent} project`, path: project, sessions: [{ id, name, cliSessionId: conversation, cliToolName: agent, cliCommand: command }] }],
                {
                    settings: { phone: { enabled: true, port: 0 }, showHomeWorkspace: false },
                    env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: codexDir, CLIMANAGER_HOME: path.join(home, 'climanager'), CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile }
                }
            )
            const { app, page } = result
            await resizeMainWindow(app, 1280, 860)
            await page.getByText(name, { exact: true }).first().click()
            await waitForBufferText(page, id, agent === 'claude' ? 'Claude Code (mock)' : 'OpenAI Codex (mock)', 30_000)
            await page.getByTestId('view-toggle-chat').click()

            let surface: Page = page
            let cdp: CDPSession | null = null
            if (screen === 'phone') {
                await expect.poll(() => page.evaluate(() => window.api.getPhoneState().then((s) => s.running)), { timeout: 15_000 }).toBe(true)
                const port = (await page.evaluate(() => window.api.getPhoneState())).port
                const opened = await openPhone(app, `http://127.0.0.1:${port}/`)
                surface = opened.phone
                cdp = opened.cdp
                const row = surface.locator(`[data-testid="phone-session-row"][data-session-id="${id}"]`)
                await expect(row).toBeVisible({ timeout: 15_000 })
                await tap(cdp, surface, row)
            }
            const root = (): Locator => screen === 'mac'
                ? page.locator(`[data-testid="chat-view"][data-session-id="${id}"]:visible`).locator(':scope > .chat-main')
                : surface.locator('[data-testid="chat-view"]').first()
            const composer = (): Locator => root().getByTestId('chat-composer')
            const press = async (target: Locator): Promise<void> => {
                if (cdp) await tap(cdp, surface, target)
                else await target.first().click()
            }
            const send = async (text: string): Promise<void> => {
                await composer().fill(text)
                if (screen === 'mac') await composer().press('Enter')
                else await press(root().getByTestId('chat-send'))
            }
            const answer = (words: string): Locator => root().locator('[data-testid="chat-answer"]', { hasText: words }).first()
            const working = (): Locator => root().getByTestId('chat-working')
            const idle = async (): Promise<void> => { await expect(working()).toHaveCount(0, { timeout: 20_000 }) }
            await expect(composer()).toBeVisible({ timeout: 20_000 })

            const rows: Row[] = []
            fs.mkdirSync(OUT, { recursive: true })
            const report = path.join(OUT, `t522-${agent}-${screen}.json`)
            const flush = (): void => fs.writeFileSync(report, JSON.stringify({ schema: 1, agent, screen, rows }, null, 2) + '\n')
            const runCase = async (caseName: string, body: () => Promise<string | void>): Promise<void> => {
                const t0 = Date.now()
                const shot = path.join(OUT, `t522-${agent}-${screen}-${caseName}.png`)
                try {
                    const note = await body()
                    const na = typeof note === 'string' && note.startsWith('n/a')
                    if (!na) await surface.screenshot({ path: shot }).catch(() => undefined)
                    rows.push({ case: caseName, result: na ? 'n/a' : 'pass', ms: Date.now() - t0, ...(note ? { note } : {}), ...(na ? {} : { shot }) })
                } catch (error) {
                    await surface.screenshot({ path: shot }).catch(() => undefined)
                    const note = String((error as Error).message ?? error).replace(/\x1b\[[0-9;]*m/g, '').split('\n').filter((l) => l.trim()).slice(0, 5).join(' | ')
                    rows.push({ case: caseName, result: 'fail', ms: Date.now() - t0, note, shot })
                    const tail = (await termText(page, id)).split('\n').filter((l) => l.trim()).slice(-6).join('\n')
                    if (/Esc to cancel|esc to cancel|Enter to confirm|Question \d\/\d|Approaching rate limits/.test(tail)) {
                        await writeToTerminal(page, id, '\x1b')
                        await page.waitForTimeout(800)
                    }
                    await writeToTerminal(page, id, '\x15')
                    await expect(working()).toHaveCount(0, { timeout: 20_000 }).catch(() => undefined)
                }
                flush()
            }

            await runCase('long-history', async () => {
                const turns = root().locator('[data-testid="chat-turn"]')
                if (screen === 'mac') {
                    await expect(turns).toHaveCount(PAIRS * 2, { timeout: 20_000 })
                } else {
                    await expect(turns).toHaveCount(20, { timeout: 20_000 })
                    await press(root().getByTestId('chat-show-earlier'))
                    await expect(turns).toHaveCount(40, { timeout: 15_000 })
                }
                await expect(root().locator('[data-testid="chat-turn"][data-role="user"]', { hasText: question(PAIRS - 1) }).first()).toBeAttached()
                if (screen === 'mac') await expect(root().locator('.chat-md table th').first()).toHaveText('file')
            })

            await runCase('idle-send', async () => {
                await idle()
                await send(`T522 hello ${agent} ${screen}`)
                await waitForBufferText(page, id, `ANSWER[1]: T522 hello ${agent} ${screen}`, 15_000)
                await expect(answer(`Echo: T522 hello ${agent} ${screen}`)).toBeVisible({ timeout: 20_000 })
                await expect.poll(() => userTexts(agent, file).filter((t) => t.includes(`T522 hello ${agent} ${screen}`)).length, { timeout: 10_000 }).toBe(1)
            })

            await runCase('multi-line', async () => {
                await idle()
                await send('T522 line A\nT522 line B')
                await expect.poll(() => userTexts(agent, file).filter((t) => t.includes('T522 line A') && t.includes('T522 line B')).length, { timeout: 20_000 }).toBe(1)
                await expect(answer('T522 line A')).toBeVisible({ timeout: 20_000 })
            })

            await runCase('terminal-draft-refused', async () => {
                await idle()
                await writeToTerminal(page, id, 'half typed')
                await page.waitForTimeout(500)
                const answersBefore = (await termText(page, id)).split('ANSWER[').length
                await send('T522 should not mix')
                if (agent === 'claude') {
                    await expect(root().getByTestId('chat-input-busy-draft')).toHaveText('half typed', { timeout: 10_000 })
                } else {
                    await expect(root().getByTestId('chat-composer-note')).toContainText('already has text', { timeout: 10_000 })
                    await expect(root().getByTestId('chat-input-busy-draft')).toHaveCount(0)
                }
                await expect(composer()).toHaveValue('T522 should not mix', { timeout: 5_000 })
                await page.waitForTimeout(1500)
                const screenNow = await termText(page, id)
                expect(screenNow).toContain('half typed')
                expect(screenNow).not.toContain('T522 should not mix')
                expect(screenNow.split('ANSWER[').length).toBe(answersBefore)
                expect(userTexts(agent, file).some((t) => t.includes('T522 should not mix'))).toBe(false)
                if (agent === 'claude') await press(root().getByTestId('chat-input-busy-dismiss'))
                await writeToTerminal(page, id, '\x15')
                await composer().fill('')
                return agent === 'codex' ? 'Codex: the refusal note only, no draft preview or Clear (ConversationService.blockedReason gives a draft to Claude only)' : undefined
            })

            await runCase('queue-and-send-now', async () => {
                await idle()
                await send('T522 work one')
                await expect(working()).toBeVisible({ timeout: 10_000 })
                await send('T522 queued two')
                await send('T522 queued three')
                const queued = root().getByTestId('chat-queued-item')
                await expect(queued).toHaveCount(2, { timeout: 5_000 })
                await press(queued.filter({ hasText: 'T522 queued three' }).getByTestId('chat-queued-send-now'))
                await waitForBufferText(page, id, 'HELD: T522 queued three', 10_000)
                await waitForBufferText(page, id, ': T522 queued two', 30_000)
                await expect(queued).toHaveCount(0, { timeout: 30_000 })
                await expect(answer('Echo: T522 queued two')).toBeVisible({ timeout: 30_000 })
                const order = userTexts(agent, file).filter((t) => t.startsWith('T522 work one') || t.startsWith('T522 queued'))
                expect(order).toEqual(['T522 work one', 'T522 queued three', 'T522 queued two'])
            })

            await runCase('stop', async () => {
                await idle()
                await send('T522 to be stopped')
                await expect(working()).toBeVisible({ timeout: 10_000 })
                const before = (await termText(page, id)).split('INTERRUPTED').length
                await press(root().getByTestId('chat-stop'))
                await expect.poll(async () => (await termText(page, id)).split('INTERRUPTED').length, { timeout: 10_000 }).toBe(before + 1)
                await expect(working()).toHaveCount(0, { timeout: 10_000 })
                await composer().fill('')
            })

            await runCase('question-card', async () => {
                await idle()
                const card = root().getByTestId('chat-prompt-card')
                const customAnswer = async (text: string): Promise<void> => {
                    if (screen === 'phone') {
                        // These two mocks offer a single choice with an optional custom answer.
                        await expect(card.getByTestId('chat-prompt-custom-input')).toHaveCount(0)
                        await expect(composer()).toHaveAttribute('placeholder', 'Tap an option, or type your answer')
                        await expect(composer()).toHaveValue('')
                        await send(text)
                        await expect(composer()).toHaveValue('')
                    } else {
                        await card.getByTestId('chat-prompt-custom-input').fill(text)
                        await press(card.getByTestId('chat-prompt-custom-send'))
                    }
                }
                if (agent === 'claude') {
                    await send('QUESTION')
                    await expect(card).toHaveAttribute('data-kind', 'question', { timeout: 10_000 })
                    await customAnswer('초록')
                    await waitForBufferText(page, id, 'CHOSE: custom 초록', 10_000)
                } else {
                    await send('ASKCX')
                    await expect(card.getByTestId('chat-prompt-question')).toHaveText('Which color?', { timeout: 10_000 })
                    await press(card.getByTestId('chat-prompt-option').filter({ hasText: /Blue/ }))
                    await expect(card.getByTestId('chat-prompt-question')).toHaveText('Which size?', { timeout: 10_000 })
                    await customAnswer('Medium please')
                    await waitForBufferText(page, id, 'CHOSE: ask color=Blue; size=None of the above (note: Medium please)', 10_000)
                }
                await expect(card).toHaveCount(0, { timeout: 10_000 })
            })

            await runCase('permission-card', async () => {
                await idle()
                const card = root().getByTestId('chat-prompt-card')
                await send(agent === 'claude' ? 'ASK' : 'APPROVE')
                await expect(card).toBeVisible({ timeout: 10_000 })
                await expect(card).toHaveAttribute('data-answerable', 'true')
                const kind = await card.getAttribute('data-kind')
                await press(card.locator('[data-testid="chat-prompt-option"][data-index="0"]'))
                await waitForBufferText(page, id, agent === 'claude' ? 'CHOSE: Yes' : 'CHOSE: option y', 10_000)
                await expect(card).toHaveCount(0, { timeout: 10_000 })
                return `card kind ${kind}`
            })

            await runCase('slash-menu', async () => {
                await idle()
                await composer().fill('/')
                await expect(root().getByTestId('chat-complete')).toBeVisible({ timeout: 10_000 })
                await expect.poll(() => root().getByTestId('chat-complete-row').count(), { timeout: 10_000 }).toBeGreaterThan(0)
                await composer().fill('')
                await expect(root().getByTestId('chat-complete')).toHaveCount(0, { timeout: 5_000 })
            })

            await runCase('error-turn', async () => {
                if (agent === 'claude') return 'n/a in this spec — chat-mock has no Claude API-error turn; covered by T164 (Mac) and T210 (phone list) with seeded transcripts'
                await idle()
                await send('LIMIT')
                await waitForBufferText(page, id, 'Approaching rate limits', 10_000)
                await expect(root().locator('[data-testid="chat-notice"][data-source="error"]').last()).toContainText('Turn failed', { timeout: 15_000 })
                await writeToTerminal(page, id, '\x1b')
            })

            test.info().annotations.push({ type: 't522', description: JSON.stringify(rows.map((r) => `${r.case}:${r.result}`)) })
            expect.soft(rows.filter((r) => r.result === 'fail').map((r) => `${r.case}: ${r.note}`)).toEqual([])
        })
    }
}
