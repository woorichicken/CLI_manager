import { test, expect, _electron as electron, type CDPSession, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow, termText, writeToTerminal, APP_ROOT, type LaunchResult } from './helpers'


const REAL = process.env.REAL_CHAT === '1'
const AGENTS = (process.env.REAL_CHAT_AGENTS ?? 'claude,codex').split(',').map((a) => a.trim()).filter((a) => a === 'claude' || a === 'codex') as Array<'claude' | 'codex'>
const AGENT_MS = Number(process.env.T521_AGENT_MS ?? 420_000)
const LABEL = process.env.METRICS_LABEL ?? 'current'
const OUT = process.env.T521_OUT ?? path.join(__dirname, 'results', LABEL)
const OWNER = 'owner-t521@example.com'
const ANSWER_MS = 90_000

const BIN = { claude: process.env.T521_CLAUDE_BIN || 'claude', codex: process.env.T521_CODEX_BIN || 'codex' }
const quoted = (file: string): string => /^[\w./-]+$/.test(file) ? file : `'${file.replace(/'/g, `'\\''`)}'`
const CODEX_NO_DAEMON = process.env.T521_CODEX_NO_DAEMON === '1'
const CODEX_QUESTIONS = process.env.T521_CODEX_QUESTIONS === '1'
const COMMAND = {
    claude: `${quoted(BIN.claude)} --model haiku --setting-sources project --permission-mode default --strict-mcp-config`,
    codex: [quoted(BIN.codex), CODEX_NO_DAEMON && '--no-daemon', CODEX_QUESTIONS && '--enable default_mode_request_user_input', '-c model_reasoning_effort=low -a on-request -s read-only'].filter(Boolean).join(' ')
}

function helpLine(agent: 'claude' | 'codex', flag: string): string {
    try {
        const text = execFileSync(BIN[agent], ['--help'], { encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'] })
        const lines = text.split('\n')
        const at = lines.findIndex((line) => line.trim().startsWith(flag))
        return at < 0 ? `${flag}: not in --help` : `--help line ${at + 1}: ${lines[at].trim()} — ${(lines[at + 1] ?? '').trim()}`
    } catch (error) {
        return `--help failed: ${String((error as Error).message ?? error).split('\n')[0]}`
    }
}

function codexHome(): string {
    const signedIn = (dir: string | undefined): dir is string => Boolean(dir) && fs.existsSync(path.join(dir!, 'auth.json'))
    if (signedIn(process.env.T521_CODEX_HOME)) return process.env.T521_CODEX_HOME
    if (signedIn(process.env.CODEX_HOME)) return process.env.CODEX_HOME
    return path.join(os.homedir(), '.codex')
}

const PROBE_CODEX = (bin: string): string => [
    `printf 'T521-ENV HOME=%s CODEX_HOME=%s AUTH=%s\\n' "$HOME" "\${CODEX_HOME:-unset}" "$([ -f "\${CODEX_HOME:-$HOME/.codex}/auth.json" ] && echo yes || echo no)"`,
    `${bin} login status 2>&1 | grep -oE 'Logged in using [A-Za-z]+|Not logged in' | head -1 | sed 's/^/T521-LOGIN /'`
].join('; ')
const PROBE_CLAUDE = `printf 'T521-ENV HOME=%s CLAUDE_CONFIG_DIR=%s\\n' "$HOME" "\${CLAUDE_CONFIG_DIR:-unset}"`

function versionOf(agent: 'claude' | 'codex'): string {
    try {
        return execFileSync(BIN[agent], ['--version'], { encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'] }).trim().split('\n')[0]
    } catch (error) {
        return `unknown (${String((error as Error).message).split('\n')[0]})`
    }
}

for (const key of Object.keys(process.env)) {
    if (key === 'CLAUDECODE' || key === 'CLAUDE_PID' || key === 'CLAUDE_EFFORT' || key === 'CLIMANAGER_SESSION_ID') delete process.env[key]
    else if (key.startsWith('CLAUDE_CODE_') && key !== 'CLAUDE_CODE_OAUTH_TOKEN') delete process.env[key]
}

test.skip(!REAL, 'opt-in: REAL_CHAT=1 (runs the signed-in claude and codex, spends tokens)')

type Result = 'pass' | 'fail' | 'blocked' | 'unverified'
interface Row { agent: string; case: string; result: Result; ms: number; calls: number; note?: string; shot?: string; tail?: string }

function claudeUserTexts(cwd: string): string[] {
    const dir = path.join(os.homedir(), '.claude', 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'))
    if (!fs.existsSync(dir)) return []
    const texts: string[] = []
    for (const file of fs.readdirSync(dir).filter((name) => name.endsWith('.jsonl'))) {
        for (const line of fs.readFileSync(path.join(dir, file), 'utf8').split('\n')) {
            if (!line) continue
            let record: { type?: string; isMeta?: boolean; isSidechain?: boolean; message?: { role?: string; content?: unknown } }
            try { record = JSON.parse(line) } catch { continue }
            if (record.type !== 'user' || record.isMeta || record.isSidechain) continue
            const content = record.message?.content
            if (typeof content === 'string') texts.push(content)
            else if (Array.isArray(content)) {
                const text = content.filter((part: { type?: string; text?: string }) => part.type === 'text' && part.text).map((part: { text: string }) => part.text).join('\n')
                if (text) texts.push(text)
            }
        }
    }
    return texts
}

function codexRollouts(cwd: string): string[] {
    const base = path.join(os.homedir(), '.codex', 'sessions')
    const files: string[] = []
    for (const back of [0, 1]) {
        const d = new Date(Date.now() - back * 86_400_000)
        const dir = path.join(base, String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0'))
        if (!fs.existsSync(dir)) continue
        for (const name of fs.readdirSync(dir).filter((n) => n.endsWith('.jsonl'))) {
            const file = path.join(dir, name)
            const first = fs.readFileSync(file, 'utf8').split('\n')[0]
            try { if ((JSON.parse(first) as { payload?: { cwd?: string } }).payload?.cwd === cwd) files.push(file) } catch { continue }
        }
    }
    return files
}

function codexUserTexts(cwd: string): string[] {
    const texts: string[] = []
    for (const file of codexRollouts(cwd)) {
        const events: string[] = []
        const items: string[] = []
        for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
            if (!line) continue
            let record: { type?: string; payload?: { type?: string; role?: string; message?: unknown; content?: Array<{ type?: string; text?: string }> } }
            try { record = JSON.parse(line) } catch { continue }
            const payload = record.payload
            if (record.type === 'event_msg' && payload?.type === 'user_message' && typeof payload.message === 'string') events.push(payload.message)
            if (record.type === 'response_item' && payload?.type === 'message' && payload.role === 'user') {
                const text = (payload.content ?? []).filter((part) => part.type === 'input_text' && part.text).map((part) => part.text).join('\n')
                if (text && !text.trimStart().startsWith('<')) items.push(text)
            }
        }
        texts.push(...(events.length ? events : items))
    }
    return texts
}

const userTexts = (agent: 'claude' | 'codex', cwd: string): string[] => agent === 'claude' ? claudeUserTexts(cwd) : codexUserTexts(cwd)
const turnsWith = (agent: 'claude' | 'codex', cwd: string, marker: string): number => userTexts(agent, cwd).filter((text) => text.includes(marker)).length

async function openPhone(app: ElectronApplication, url: string): Promise<{ phone: Page; cdp: CDPSession }> {
    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow, session }, o) => {
        const jar = session.fromPartition(o.partition)
        jar.webRequest.onBeforeSendHeaders((details, callback) => {
            callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } })
        })
        const win = new BrowserWindow({ width: 390, height: 844, useContentSize: true, show: false, webPreferences: { partition: o.partition, backgroundThrottling: false } })
        void win.loadURL(o.url)
    }, { url, partition: 't521-phone', owner: OWNER })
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

const UPDATE_OFFER = /Update now|Update available|new version of Codex|Updating Codex|npm install -g/i
const SIGN_IN = /Sign in with|Finish signing in|Welcome to Codex|Not logged in|Invalid API key|Please run \/login|Select login method/i

async function pickYes(page: Page, id: string, tail: string): Promise<void> {
    const numbered = tail.match(/(\d)\.\s*Yes/)
    if (numbered) {
        await writeToTerminal(page, id, numbered[1])
        return
    }
    const lines = tail.split('\n')
    const cursor = lines.findIndex((line) => /^\s*[❯›>]\s/.test(line))
    const yes = lines.findIndex((line) => /^\s*[❯›>]?\s*Yes\b/.test(line))
    if (cursor < 0 || yes < 0) throw new Error(`trust menu not read\n${tail}`)
    const key = yes > cursor ? '\x1b[B' : '\x1b[A'
    for (let i = 0; i < Math.abs(yes - cursor); i++) {
        await writeToTerminal(page, id, key)
        await page.waitForTimeout(300)
    }
    const after = (await termText(page, id)).split('\n').filter((l) => l.trim()).slice(-25).join('\n')
    if (!/^\s*[❯›>]\s*Yes\b/m.test(after)) throw new Error(`the cursor did not reach Yes\n${after}`)
    await writeToTerminal(page, id, '\r')
}

async function getReady(page: Page, id: string, agent: 'claude' | 'codex'): Promise<string | null> {
    const ready = agent === 'claude' ? /Claude Code v\d/ : /OpenAI Codex/
    for (let round = 0; round < 6; round++) {
        await expect.poll(async () => /trust|Update|Claude Code v\d|OpenAI Codex|Sign in|login/i.test(await termText(page, id)), { timeout: 60_000 }).toBe(true)
        await page.waitForTimeout(2500)
        const screen = await termText(page, id)
        const tail = screen.split('\n').filter((l) => l.trim()).slice(-25).join('\n')
        if (SIGN_IN.test(tail)) return `sign-in screen — nothing pressed\n${tail}`
        if (UPDATE_OFFER.test(tail)) {
            const skip = tail.match(/^\s*[❯›>]?\s*(\d)\.\s*Skip\s*$/m)
            if (!skip) return `update offer without a plain «Skip» row on screen — nothing pressed\n${tail}`
            await writeToTerminal(page, id, skip[1])
            await page.waitForTimeout(2500)
            const after = (await termText(page, id)).split('\n').filter((l) => l.trim()).slice(-25).join('\n')
            if (UPDATE_OFFER.test(after)) return `update offer still on screen after «${skip[1]}. Skip» — nothing more pressed\n${after}`
            continue
        }
        if (/trust/i.test(tail) && /Yes/.test(tail)) {
            try { await pickYes(page, id, tail) } catch (error) { return String((error as Error).message) }
        }
        else if (ready.test(screen)) { await page.waitForTimeout(3000); return null }
        else return `unknown start-up screen\n${tail}`
        await page.waitForTimeout(2500)
    }
    return `start-up screens did not end\n${(await termText(page, id)).split('\n').filter((l) => l.trim()).slice(-25).join('\n')}`
}

const temps: string[] = []
test.afterAll(() => { for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true }) })

for (const agent of AGENTS) {
    test(`T521 real ${agent}: the Chat matrix`, async () => {
        test.setTimeout(AGENT_MS + 120_000)
        const started = Date.now()
        const deadline = started + AGENT_MS
        const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `t521-${agent}-`)))
        const home = fs.mkdtempSync(path.join(os.tmpdir(), `t521-home-${agent}-`))
        temps.push(cwd, home)
        const statusFile = path.join(home, 'tailscale-status.json')
        fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
        const env: Record<string, string> = {
            CLIMANAGER_HOME: path.join(home, 'climanager'),
            CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile,
            ...(agent === 'codex' ? { CODEX_HOME: codexHome() } : {})
        }
        const id = `t521-${agent}`
        const name = `T521 ${agent}`
        const rows: Row[] = []
        let calls = 0
        const version = versionOf(agent)
        const help = agent === 'codex' && CODEX_NO_DAEMON ? helpLine('codex', '--no-daemon') : undefined
        let probe = ''
        let startScreen = ''
        fs.mkdirSync(OUT, { recursive: true })
        const flush = () => fs.writeFileSync(path.join(OUT, `t521-${agent}.json`), JSON.stringify({
            schema: 1, agent, command: COMMAND[agent], bin: BIN[agent], version, help, noDaemon: agent === 'codex' ? CODEX_NO_DAEMON : undefined, questions: agent === 'codex' ? CODEX_QUESTIONS : undefined, startScreen, runner: { codexHome: agent === 'codex' ? env.CODEX_HOME : undefined, authJson: agent === 'codex' ? fs.existsSync(path.join(env.CODEX_HOME, 'auth.json')) : undefined }, appShell: probe, startedAt: new Date(started).toISOString(), calls, rows
        }, null, 2) + '\n')

        let ctx: LaunchResult | null = await launchAppWithWorkspaces(
            [{ id: `w-${id}`, name: `T521 ${agent} work`, path: cwd, sessions: [{ id, name, cwd, initialCommand: COMMAND[agent] }, { id: `${id}-env`, name: `${name} env`, cwd, initialCommand: agent === 'codex' ? PROBE_CODEX(quoted(BIN.codex)) : PROBE_CLAUDE }] }],
            { settings: { controlApi: { enabled: true, port: 0 }, phone: { enabled: true, port: 0 }, showHomeWorkspace: false }, env }
        )
        let page = ctx.page
        let app = ctx.app
        const userDataDir = ctx.userDataDir
        let relaunched: ElectronApplication | null = null

        const chat = () => page.locator(`[data-testid="chat-view"][data-session-id="${id}"]:visible`)
        const main = () => chat().locator(':scope > .chat-main')
        const composer = () => main().getByTestId('chat-composer')
        const answer = (marker: string) => main().locator('[data-testid="chat-answer"]', { hasText: marker })
        const working = () => main().getByTestId('chat-working')
        const tail = async () => (await termText(page, id).catch(() => '')).split('\n').filter((l) => l.trim()).slice(-20).join('\n')
        const savedSession = () => {
            const config = JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8')) as { workspaces: Array<{ sessions: Array<{ id: string; cliSessionId?: string; cliToolName?: string; cliCommand?: string }> }> }
            return config.workspaces.flatMap((w) => w.sessions).find((s) => s.id === id)
        }
        async function send(text: string): Promise<void> {
            await composer().fill(text)
            await composer().press('Enter')
            calls++
        }
        async function expectAnswer(marker: string, scope: Locator = main()): Promise<void> {
            await expect(scope.locator('[data-testid="chat-answer"]', { hasText: marker }).first()).toBeVisible({ timeout: ANSWER_MS })
        }
        async function runCase(caseName: string, body: () => Promise<string | void>): Promise<void> {
            const t0 = Date.now()
            if (t0 > deadline) {
                rows.push({ agent, case: caseName, result: 'unverified', ms: 0, calls: 0, note: 'time cap reached before this case' })
                flush()
                return
            }
            const before = calls
            const shot = path.join(OUT, `t521-${agent}-${caseName}.png`)
            const previous = rows.at(-1)
            if (previous && caseName !== 'restart-resume' && !(await composer().isVisible().catch(() => false))) {
                await page.screenshot({ path: shot }).catch(() => undefined)
                rows.push({ agent, case: caseName, result: 'blocked', ms: Date.now() - t0, calls: 0, shot, note: `no Chat for this session after «${previous.case}» (${previous.result}) — not run`, tail: await tail() })
                flush()
                return
            }
            if (previous && await working().count().catch(() => 0) > 0) {
                const idle = await expect(working()).toHaveCount(0, { timeout: 30_000 }).then(() => true, () => false)
                if (!idle) {
                    await page.screenshot({ path: shot }).catch(() => undefined)
                    rows.push({ agent, case: caseName, result: 'blocked', ms: Date.now() - t0, calls: 0, shot, note: `Chat still shows working 30 s after «${previous.case}» (${previous.result}) — not run`, tail: await tail() })
                    flush()
                    return
                }
            }
            try {
                const note = await body()
                await page.screenshot({ path: shot }).catch(() => undefined)
                rows.push({ agent, case: caseName, result: 'pass', ms: Date.now() - t0, calls: calls - before, shot, ...(note ? { note } : {}) })
            } catch (error) {
                await page.screenshot({ path: shot }).catch(() => undefined)
                const message = String((error as Error).message ?? error).split('\n').filter((l) => l.trim()).slice(0, 6).join(' | ')
                const screenTail = await tail()
                let recovered = ''
                if (/esc to cancel|Do you want to proceed|Enter to confirm/i.test(screenTail)) {
                    await writeToTerminal(page, id, '\x1b').catch(() => undefined)
                    await page.waitForTimeout(1500)
                    if (/esc to cancel|Do you want to proceed|Enter to confirm/i.test(await tail())) {
                        await writeToTerminal(page, id, '\x1b').catch(() => undefined)
                        await page.waitForTimeout(1500)
                    }
                    recovered = ' | after the failure a dialog was left on screen: Esc pressed so the next case starts clean'
                }
                rows.push({ agent, case: caseName, result: 'fail', ms: Date.now() - t0, calls: calls - before, shot, note: message + recovered, tail: screenTail })
            }
            flush()
        }

        try {
            await resizeMainWindow(app, 1280, 860)
            await expect.poll(async () => /T521-ENV/.test(await termText(page, `${id}-env`)) && (agent === 'claude' || /T521-LOGIN|\$ $|% $/m.test(await termText(page, `${id}-env`))), { timeout: 30_000 }).toBe(true).catch(() => undefined)
            await page.waitForTimeout(agent === 'codex' ? 4000 : 500)
            probe = (await termText(page, `${id}-env`)).split('\n').filter((line) => /^T521-(ENV|LOGIN) /.test(line)).join(' | ')
            flush()
            await page.getByText(name, { exact: true }).first().click()
            const blocked = await getReady(page, id, agent)
            startScreen = (await termText(page, id).catch(() => '')).split('\n').filter((l) => l.trim()).slice(-30).join('\n')
            fs.writeFileSync(path.join(OUT, `t521-${agent}-start-screen.txt`), startScreen + '\n')
            flush()
            if (blocked) {
                rows.push({ agent, case: 'start-up', result: 'unverified', ms: Date.now() - started, calls: 0, note: blocked.split('\n')[0], tail: blocked })
                flush()
                test.skip(true, `${agent} did not reach its input box: ${blocked.split('\n')[0]}`)
                return
            }

            await runCase('bind-and-first-send', async () => {
                await expect(page.getByTestId('view-toggle')).toBeVisible({ timeout: 45_000 })
                await page.getByTestId('view-toggle-chat').click()
                await expect(composer()).toBeVisible({ timeout: 10_000 })
                await send('What is 17 times 3? Reply with exactly ALPHA- followed by the number, nothing else.')
                try {
                    await expectAnswer('ALPHA-51')
                } catch (error) {
                    const unsent = await main().getByTestId('chat-unsent-item').allTextContents().catch(() => [])
                    const notes = await main().getByTestId('chat-composer-note').allTextContents().catch(() => [])
                    const bubbles = await main().getByTestId('chat-sent-bubble').count().catch(() => 0)
                    const box = await composer().inputValue().catch(() => '')
                    throw new Error(`no answer — Chat shows: unsent=${JSON.stringify(unsent)} notes=${JSON.stringify(notes)} sentBubbles=${bubbles} composer=${JSON.stringify(box.slice(0, 60))} · user turns with ALPHA in the record=${turnsWith(agent, cwd, 'ALPHA-')} | ${String((error as Error).message).split('\n')[0]}`)
                }
                await expect.poll(() => turnsWith(agent, cwd, 'ALPHA-'), { timeout: 15_000 }).toBe(1)
                await expect.poll(() => savedSession()?.cliSessionId ?? '', { timeout: 20_000 }).not.toBe('')
                return `cliToolName=${savedSession()?.cliToolName} cliCommand=${savedSession()?.cliCommand}`
            })

            await runCase('terminal-draft-clear-and-send', async () => {
                await expect(working()).toHaveCount(0, { timeout: 30_000 })
                await writeToTerminal(page, id, 'half typed')
                await page.waitForTimeout(800)
                await composer().fill('Reply with exactly ECHO- followed by 13 plus 13, nothing else.')
                await composer().press('Enter')
                if (agent === 'codex') {
                    await expect(main().getByTestId('chat-composer-note')).toContainText('already has text', { timeout: 10_000 })
                    await expect(main().getByTestId('chat-input-busy-draft')).toHaveCount(0)
                    expect(turnsWith(agent, cwd, 'ECHO-')).toBe(0)
                    await writeToTerminal(page, id, '\x15')
                    await page.waitForTimeout(800)
                    await composer().press('Enter')
                } else {
                    await expect(main().getByTestId('chat-input-busy-draft')).toHaveText('half typed', { timeout: 10_000 })
                    expect(turnsWith(agent, cwd, 'ECHO-')).toBe(0)
                    await main().getByTestId('chat-input-busy-clear').click()
                    await expect(main().getByTestId('chat-input-busy')).toHaveAttribute('data-state', 'confirm')
                    await main().getByTestId('chat-input-busy-confirm').click()
                }
                calls++
                await expectAnswer('ECHO-26')
                await expect.poll(() => turnsWith(agent, cwd, 'ECHO-'), { timeout: 15_000 }).toBe(1)
                expect(userTexts(agent, cwd).some((text) => text.includes('half typed'))).toBe(false)
            })

            await runCase('multi-line-send', async () => {
                await expect(working()).toHaveCount(0, { timeout: 30_000 })
                await send('Line one: compute 6 times 7.\nLine two: reply with exactly BRAVO- followed by the result, nothing else.')
                await expectAnswer('BRAVO-42')
                await expect.poll(() => userTexts(agent, cwd).filter((t) => t.includes('Line one') && t.includes('Line two')).length, { timeout: 15_000 }).toBe(1)
            })


            await runCase('queue-while-working', async () => {
                await expect(working()).toHaveCount(0, { timeout: 30_000 })
                await send('Write the numbers from 1 to 300, one number per line, then the word QDONE. No other text.')
                await expect(working()).toBeVisible({ timeout: 20_000 })
                await send('Reply with exactly CHARLIE- followed by 9 times 9, nothing else.')
                const queued = await main().getByTestId('chat-queued').isVisible().catch(() => false)
                await expectAnswer('CHARLIE-81')
                await expect.poll(() => turnsWith(agent, cwd, 'CHARLIE-'), { timeout: 15_000 }).toBe(1)
                const order = userTexts(agent, cwd)
                expect(order.findIndex((t) => t.includes('QDONE'))).toBeLessThan(order.findIndex((t) => t.includes('CHARLIE-')))
                return queued ? 'held in the queue, delivered after the turn' : 'not shown as queued (the first turn may have ended first)'
            })

            await runCase('stop', async () => {
                await expect(working()).toHaveCount(0, { timeout: 60_000 })
                await send('Write the numbers from 1 to 900, one number per line, then the word SDONE. No other text.')
                await expect(working()).toBeVisible({ timeout: 20_000 })
                await page.waitForTimeout(2500)
                await main().getByTestId('chat-stop').click({ timeout: 10_000 })
                await expect(working()).toHaveCount(0, { timeout: 20_000 })
                await page.waitForTimeout(1500)
                const returned = await composer().inputValue()
                await composer().fill('')
                await send('Reply with exactly DELTA- followed by 8 times 8, nothing else.')
                await expectAnswer('DELTA-64')
                await expect.poll(() => turnsWith(agent, cwd, 'DELTA-'), { timeout: 15_000 }).toBe(1)
                return `composer after Stop: ${returned ? JSON.stringify(returned.slice(0, 40)) : 'empty'}`
            })

            await runCase('permission-card', async () => {
                await expect(working()).toHaveCount(0, { timeout: 60_000 })
                const file = path.join(cwd, 't521-perm.txt')
                await send(agent === 'claude'
                    ? 'Use the Bash tool to run exactly this command: echo $((40+2)) > t521-perm.txt ; then reply with exactly PERM-DONE.'
                    : 'Run exactly this shell command: sh -c \'echo $((40+2)) > t521-perm.txt\' ; then reply with exactly PERM-DONE.')
                const card = main().getByTestId('chat-prompt-card')
                await expect(card).toBeVisible({ timeout: 45_000 })
                const kind = await card.getAttribute('data-kind')
                const answerable = await card.getAttribute('data-answerable')
                const question = await card.getByTestId('chat-prompt-question').textContent().catch(() => '')
                if (answerable === 'false') {
                    await card.getByTestId('chat-prompt-terminal').click()
                    await writeToTerminal(page, id, '\r')
                    await page.getByTestId('view-toggle-chat').click()
                } else await card.locator('[data-testid="chat-prompt-option"]').first().click()
                calls++
                await expect.poll(() => fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : '', { timeout: 60_000 }).toBe('42')
                await expectAnswer('PERM-DONE')
                return `card kind=${kind} answerable=${answerable} question=${JSON.stringify(question)}`
            })

            await runCase('question-card', async () => {
                if (agent === 'codex' && !CODEX_QUESTIONS) return 'n/a — Codex asks only behind --enable default_mode_request_user_input (mock T113 covers the card; T521_CODEX_QUESTIONS=1 runs it)'
                await expect(working()).toHaveCount(0, { timeout: 60_000 })
                await send(agent === 'claude'
                    ? 'Use the AskUserQuestion tool to ask me exactly one question, "Which colour?", with two options: Red and Blue. After I answer, reply with exactly COLOR- followed by my answer in capitals.'
                    : 'Use the request_user_input tool to ask me exactly one question, "Which colour?", with two options: Red and Blue. Do not run any command. After I answer, reply with exactly COLOR- followed by my answer in capitals.')
                const card = main().getByTestId('chat-prompt-card')
                await expect(card).toBeVisible({ timeout: 45_000 })
                const kind = await card.getAttribute('data-kind')
                await card.locator('[data-testid="chat-prompt-option"]', { hasText: 'Blue' }).first().click()
                calls++
                await expectAnswer('COLOR-BLUE')
                return `card kind=${kind}`
            })

            await runCase('phone-same-chat', async () => {
                await expect(working()).toHaveCount(0, { timeout: 60_000 })
                await expect.poll(() => page.evaluate(() => window.api.getPhoneState().then((s) => s.running)), { timeout: 15_000 }).toBe(true)
                const port = (await page.evaluate(() => window.api.getPhoneState())).port
                const { phone, cdp } = await openPhone(app, `http://127.0.0.1:${port}/`)
                try {
                    const row = phone.locator(`[data-testid="phone-session-row"][data-session-id="${id}"]`)
                    await expect(row).toBeVisible({ timeout: 15_000 })
                    await tap(cdp, phone, row)
                    const box = phone.getByTestId('chat-composer')
                    await expect(box).toBeVisible({ timeout: 15_000 })
                    await expect(phone.locator('[data-testid="chat-answer"]', { hasText: 'ALPHA-51' }).first()).toBeAttached({ timeout: 15_000 })
                    await box.fill('Reply with exactly HOTEL- followed by 3 times 7, nothing else.')
                    await tap(cdp, phone, phone.getByTestId('chat-send'))
                    calls++
                    await expect(phone.locator('[data-testid="chat-answer"]', { hasText: 'HOTEL-21' }).first()).toBeVisible({ timeout: ANSWER_MS })
                    await expectAnswer('HOTEL-21')
                    await expect.poll(() => turnsWith(agent, cwd, 'HOTEL-'), { timeout: 15_000 }).toBe(1)
                    await phone.screenshot({ path: path.join(OUT, `t521-${agent}-phone-390.png`) }).catch(() => undefined)
                } finally {
                    await phone.close().catch(() => undefined)
                }
            })

            await runCase('reply-in-thread', async () => {
                await expect(working()).toHaveCount(0, { timeout: 60_000 })
                const reply = main().locator('[data-testid="chat-turn"][data-role="assistant"]').last()
                await reply.hover()
                await reply.getByTestId('chat-fork').click()
                await expect(page.getByTestId('chat-fork-notice')).toHaveAttribute('data-state', 'forked', { timeout: 90_000 })
                await reply.getByTestId('chat-thread-chip').click()
                const panel = page.getByTestId('chat-thread-panel')
                await expect(panel).toBeVisible({ timeout: 10_000 })
                const child = await panel.getAttribute('data-session-id')
                const panelBox = panel.getByTestId('chat-composer')
                await expect(panelBox).toBeVisible({ timeout: 60_000 })
                await expect.poll(async () => (await termText(page, child!)).length > 0 && /Claude Code v\d|OpenAI Codex|›|❯/.test(await termText(page, child!)), { timeout: 60_000 }).toBe(true)
                await page.waitForTimeout(3000)
                await panelBox.fill('Reply with exactly THREAD- followed by 2 times 11, nothing else.')
                await panelBox.press('Enter')
                calls++
                await expectAnswer('THREAD-22', panel)
                await panel.getByTestId('chat-thread-panel-close').click()
                return `thread session ${child}`
            })

            await runCase('restart-resume', async () => {
                await expect(working()).toHaveCount(0, { timeout: 60_000 })
                const before = savedSession()?.cliSessionId
                expect(before).toBeTruthy()
                await app.close()
                relaunched = await electron.launch({
                    args: [path.join(APP_ROOT, 'out/main/index.js')],
                    env: { ...process.env, CLIMANGER_TEST_USERDATA: userDataDir, CLIMANGER_TERM_DEBUG: '1', CLIMANGER_TEST_HEADLESS: '1', ...env } as Record<string, string>
                })
                app = relaunched
                page = await relaunched.firstWindow()
                await page.waitForFunction(() => Boolean((window as unknown as { __termDebug?: unknown }).__termDebug), undefined, { timeout: 30_000 })
                await resizeMainWindow(app, 1280, 860)
                await page.getByText(name, { exact: true }).first().click()
                const blockedAgain = await getReady(page, id, agent)
                const typed = (await termText(page, id).catch(() => '')).split('\n').map((l) => l.trim()).filter((l) => agent === 'codex' ? /\bcodex\b.*\bresume\b/.test(l) : /\bclaude\b.*--resume/.test(l)).pop() ?? '(no resume line on screen)'
                if (blockedAgain) throw new Error(`after the relaunch (typed: ${typed}): ${blockedAgain.split('\n')[0]}`)
                await expect(page.getByTestId('view-toggle')).toBeVisible({ timeout: 45_000 })
                if (await page.getByTestId('view-toggle').getAttribute('data-mode') !== 'chat') await page.getByTestId('view-toggle-chat').click()
                await expect(answer('ALPHA-51').first()).toBeAttached({ timeout: 30_000 })
                await send('Reply with exactly INDIA- followed by 4 times 4, nothing else.')
                await expectAnswer('INDIA-16')
                await expect.poll(() => turnsWith(agent, cwd, 'INDIA-'), { timeout: 15_000 }).toBe(1)
                expect(savedSession()?.cliSessionId).toBe(before)
                return `stored ${savedSession()?.cliCommand} · typed on relaunch: ${typed}`
            })
            await runCase('quoted-busy-hint-stays-idle', async () => {
                await expect(working()).toHaveCount(0, { timeout: 30_000 })
                await send('Reply with exactly this sentence and nothing else: The terminal hint says esc to interrupt.')
                await expectAnswer('esc to interrupt')
                await expect(working()).toHaveCount(0, { timeout: 15_000 })
                await send('Reply with exactly GOLF- followed by 5 times 5, nothing else.')
                const queued = await main().getByTestId('chat-queued').isVisible().catch(() => false)
                await expectAnswer('GOLF-25')
                await expect.poll(() => turnsWith(agent, cwd, 'GOLF-'), { timeout: 15_000 }).toBe(1)
                return queued ? 'GOLF was held in the queue first (working was read after an idle answer)' : undefined
            })
        } finally {
            flush()
            if (relaunched) await (relaunched as ElectronApplication).close().catch(() => undefined)
            else if (ctx) await closeApp(ctx)
            ctx = null
        }
        test.info().annotations.push({ type: 't521', description: JSON.stringify({ calls, rows: rows.map((r) => `${r.case}:${r.result}`) }) })
        expect.soft(rows.filter((r) => r.result === 'fail').map((r) => `${r.case}: ${r.note}`)).toEqual([])
    })
}
