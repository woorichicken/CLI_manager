import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, REPO_ROOT, resizeMainWindow, termText, waitForBufferText, writeToTerminal, type LaunchResult } from './helpers'

/**
 * T513 — fb-1217 W2 (Chat display and state), in the app.
 *  - b9d3e230: a Claude session retrying its API request (the recorded 2.1.351 screen, fixtures/retry) shows
 *    «Retrying 6/10 — …» in its Chat where «is working…» was, and on its Board card; a Codex session reconnecting too.
 *  - db194774: a session whose shell exited says so — the Chat has no box to type in, the Board card and the panel
 *    beside it say Exited; a shell the terminal host took down offers the terminal, where Enter starts a new one.
 *  - found-defects 12-07: a fresh chat whose only prompt Stop sent back reads «No conversation yet», not a blank page.
 *  - W2 #5: a send that throws (Mac IPC) takes its faded bubble away and gives the words back to the box at once.
 *  - found-defects 12-04: text dragged in the first 150 ms of a Chat stays selected.
 * T513_SHOTS + T513_LABEL save captures before the checks.
 */

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const SHOW = path.join(REPO_ROOT, 'tests/terminal/fixtures/show-screen.cjs')
const RETRY = path.join(REPO_ROOT, 'tests/terminal/fixtures/retry')
const FIXTURES = path.join(REPO_ROOT, 'tests/terminal/fixtures/transcripts')
const LABEL = process.env.T513_LABEL ?? 'run'
const CLAUDE_ID = '00000000-0000-4000-8000-0000000c5131'

let ctx: LaunchResult | null = null
const temps: string[] = []
const leftovers: number[] = []
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    for (const pid of leftovers.splice(0)) {
        try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
    }
    for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

async function shot(page: Page, name: string): Promise<void> {
    const dir = process.env.T513_SHOTS
    if (!dir) return
    fs.mkdirSync(dir, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(dir, `${name}-${LABEL}.png`) })
}

function sandbox(): { home: string; project: string; claudeDir: string; transcript: (id: string) => string } {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 't513-'))
    temps.push(home)
    const project = path.join(home, 'project')
    const claudeDir = path.join(home, 'claude')
    fs.mkdirSync(project, { recursive: true })
    const slug = project.replace(/[^A-Za-z0-9]/g, '-')
    return {
        home,
        project,
        claudeDir,
        transcript: (id) => {
            const file = path.join(claudeDir, 'projects', slug, `${id}.jsonl`)
            fs.mkdirSync(path.dirname(file), { recursive: true })
            if (!fs.existsSync(file)) fs.writeFileSync(file, '')
            return file
        }
    }
}

const chatOf = (page: Page, id: string) => page.locator(`[data-testid="chat-view"][data-session-id="${id}"]`).first()

async function openChat(page: Page, id: string, name: string): Promise<void> {
    await page.getByText(name, { exact: true }).first().click()
    await page.getByTestId('view-toggle-chat').click()
    await expect(chatOf(page, id)).toBeVisible({ timeout: 15_000 })
}

test('T513 b9d3e230: a retrying Claude and a reconnecting Codex say so in the Chat and on the Board, not «working»', async () => {
    test.setTimeout(150_000)
    const box = sandbox()
    box.transcript(CLAUDE_ID)
    const bin = path.join(box.home, 'bin')
    fs.mkdirSync(bin)
    const script = (name: string, file: string): string => {
        const exe = path.join(bin, name)
        fs.writeFileSync(exe, `#!/bin/sh\nexec node '${SHOW}' '${path.join(RETRY, file)}'\n`, { mode: 0o755 })
        return exe
    }
    const claude = script('claude', 'claude-2.1.351-retrying.txt')
    const codex = script('codex', 'codex-0.177.3-reconnecting.txt')
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w-t513', name: 'T513', path: box.project, sessions: [
            { id: 't513-claude', name: 'T513 Claude', cliSessionId: CLAUDE_ID, cliToolName: 'claude', cliCommand: `'${claude}'` },
            { id: 't513-codex', name: 'T513 Codex', cliToolName: 'codex', initialCommand: `'${codex}'` }
        ] }],
        { settings: { showBots: false }, env: { CLAUDE_CONFIG_DIR: box.claudeDir, CODEX_HOME: path.join(box.home, 'codex') } }
    )
    const { app, page } = ctx
    await resizeMainWindow(app, 1280, 800)
    await waitForBufferText(page, 't513-claude', 'attempt 6/10', 20_000)
    await waitForBufferText(page, 't513-codex', 'Reconnecting...', 20_000)

    await openChat(page, 't513-claude', 'T513 Claude')
    const claudeChat = chatOf(page, 't513-claude')
    await shot(page, 't513-retry-claude-chat')
    await expect.soft(claudeChat.getByTestId('chat-retrying')).toContainText("Retrying 6/10 — Can't reach the API server — check your internet or DNS (ENOTFOUND)", { timeout: 10_000 })
    await expect.soft(claudeChat.getByTestId('chat-working')).toHaveCount(0)

    await openChat(page, 't513-codex', 'T513 Codex')
    await expect.soft(chatOf(page, 't513-codex').getByTestId('chat-retrying')).toContainText('Retrying — Connection failed: error sending request', { timeout: 10_000 })

    await page.keyboard.press('Meta+4')
    const card = page.locator('[data-board-card="t513-claude"]')
    await expect(card).toBeVisible({ timeout: 15_000 })
    await shot(page, 't513-retry-board')
    await expect.soft(card.locator('[data-board-card-line="error"]')).toContainText('Retrying 6/10', { timeout: 10_000 })
    await expect.soft(card).toHaveAttribute('data-state', 'working')
    expect(ctx.pageErrors).toEqual([])
})

test('T513 db194774: an exited shell has no box in its Chat, a resumable one is not told to close, and its Board card and panel say Exited', async () => {
    test.setTimeout(150_000)
    const box = sandbox()
    const transcript = box.transcript(CLAUDE_ID)
    fs.copyFileSync(path.join(FIXTURES, 'claude/tools.jsonl'), transcript)
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w-t513', name: 'T513', path: box.project, sessions: [
            { id: 't513-ended', name: 'T513 Ended', cliSessionId: CLAUDE_ID, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript}` }
        ] }],
        { settings: { showBots: false }, env: { CLAUDE_CONFIG_DIR: box.claudeDir, CODEX_HOME: path.join(box.home, 'codex') } }
    )
    const { app, page } = ctx
    await resizeMainWindow(app, 1280, 800)
    await waitForBufferText(page, 't513-ended', 'Claude Code (mock)', 20_000)
    await writeToTerminal(page, 't513-ended', '\x03')
    await page.waitForTimeout(800)
    await writeToTerminal(page, 't513-ended', 'exit\r')
    await expect.poll(() => page.evaluate(() => window.api.peekSessions(['t513-ended']).then((list) => list[0]?.state)), { timeout: 15_000 }).toBe('exited')

    await openChat(page, 't513-ended', 'T513 Ended')
    const chat = chatOf(page, 't513-ended')
    await shot(page, 't513-exited-chat')
    await expect.soft(chat.getByTestId('chat-exited')).toHaveAttribute('data-exited', 'resumable', { timeout: 10_000 })
    await expect.soft(chat.getByTestId('chat-exited')).toContainText('comes back here the next time CLI Manager starts')
    await expect.soft(chat.getByTestId('chat-exited')).not.toContainText('Close it')
    await expect.soft(chat.getByTestId('chat-composer')).toHaveCount(0)

    await page.keyboard.press('Meta+4')
    const card = page.locator('[data-board-card="t513-ended"]')
    await expect(card).toBeVisible({ timeout: 15_000 })
    await expect.soft(card).toHaveAttribute('data-exited', 'true', { timeout: 10_000 })
    await expect.soft(card.locator('[data-board-card-exited]')).toHaveText('Exited')
    await card.click()
    const panel = page.getByTestId('chat-thread-panel')
    await expect(panel).toBeVisible({ timeout: 10_000 })
    await shot(page, 't513-exited-board-panel')
    await expect.soft(panel.locator('.chat-thread-panel-status')).toContainText('Exited')
    await expect.soft(panel.getByTestId('chat-composer')).toHaveCount(0)
    expect(ctx.pageErrors).toEqual([])
})

test('T513 db194774: a shell the terminal host took down offers the terminal, and Enter there brings the box back', async () => {
    test.setTimeout(150_000)
    const box = sandbox()
    const transcript = box.transcript(CLAUDE_ID)
    fs.copyFileSync(path.join(FIXTURES, 'claude/tools.jsonl'), transcript)
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w-t513', name: 'T513', path: box.project, sessions: [
            { id: 't513-host', name: 'T513 Host', cliSessionId: CLAUDE_ID, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript}` }
        ] }],
        {
            settings: { keepSessionsAcrossRestarts: true },
            env: { CLAUDE_CONFIG_DIR: box.claudeDir, CODEX_HOME: path.join(box.home, 'codex'), CLIMANAGER_HOME: path.join(box.home, 'manager') }
        }
    )
    const { app, page, userDataDir } = ctx
    await resizeMainWindow(app, 1280, 800)
    await waitForBufferText(page, 't513-host', 'Claude Code (mock)', 20_000)
    const pidFile = path.join(userDataDir, 'pty-daemon', 'daemon.pid')
    await expect.poll(() => fs.existsSync(pidFile), { timeout: 30_000 }).toBe(true).catch((error: unknown) => {
        const dir = path.dirname(pidFile)
        const listing = fs.existsSync(dir) ? fs.readdirSync(dir).join(', ') : '(no pty-daemon folder)'
        const log = fs.existsSync(path.join(dir, 'daemon.log')) ? fs.readFileSync(path.join(dir, 'daemon.log'), 'utf8').slice(-2000) : '(no daemon.log)'
        throw new Error(`no daemon.pid — pty-daemon: ${listing}\ndaemon.log tail:\n${log}\n${String(error)}`)
    })
    const daemon = Number(fs.readFileSync(pidFile, 'utf8').split('\n')[0])
    leftovers.push(daemon)
    await openChat(page, 't513-host', 'T513 Host')
    process.kill(daemon, 'SIGKILL')
    await expect.poll(() => termText(page, 't513-host'), { timeout: 20_000 }).toContain('Press Enter to start a new shell here')
    const chat = chatOf(page, 't513-host')
    await shot(page, 't513-host-lost-chat')
    const notice = chat.getByTestId('chat-exited')
    await expect(notice).toHaveAttribute('data-exited', 'host', { timeout: 10_000 })
    await expect(notice).not.toContainText('Close it')
    await notice.getByTestId('chat-exited-open-terminal').click()
    await expect(page.locator('[data-session-id="t513-host"] .xterm').first()).toBeVisible({ timeout: 10_000 })
    await writeToTerminal(page, 't513-host', '\r')
    await writeToTerminal(page, 't513-host', 'echo T513-NEW-$((1+2))\r')
    await expect.poll(() => termText(page, 't513-host'), { timeout: 15_000 }).toMatch(/^T513-NEW-3$/m)
    await page.getByTestId('view-toggle-chat').click()
    await expect(chat.getByTestId('chat-exited')).toHaveCount(0, { timeout: 10_000 })
    await expect(chat.getByTestId('chat-composer')).toBeVisible()
    const fresh = Number(fs.readFileSync(pidFile, 'utf8').split('\n')[0])
    if (fresh) leftovers.push(fresh)
    expect(ctx.pageErrors).toEqual([])
})

test('T513 found-defects 12-07: a fresh chat whose only prompt Stop sent back reads «No conversation yet»', async () => {
    test.setTimeout(120_000)
    const box = sandbox()
    const transcript = box.transcript(CLAUDE_ID)
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w-t513', name: 'T513', path: box.project, sessions: [
            { id: 't513-stop', name: 'T513 Stop', cliSessionId: CLAUDE_ID, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript} --restore-on-esc --work-ms 8000` }
        ] }],
        { settings: { showBots: false }, env: { CLAUDE_CONFIG_DIR: box.claudeDir, CODEX_HOME: path.join(box.home, 'codex') } }
    )
    const { app, page } = ctx
    await resizeMainWindow(app, 1280, 800)
    await waitForBufferText(page, 't513-stop', 'Claude Code (mock)', 20_000)
    await openChat(page, 't513-stop', 'T513 Stop')
    const chat = chatOf(page, 't513-stop')
    const composer = chat.getByTestId('chat-composer')
    await composer.fill('try this then stop')
    await composer.press('Enter')
    await waitForBufferText(page, 't513-stop', 'ANSWER[1]: try this then stop', 10_000)
    await chat.getByTestId('chat-stop').click({ timeout: 10_000 })
    await waitForBufferText(page, 't513-stop', 'INTERRUPTED', 10_000)
    await expect(composer).toHaveValue('try this then stop', { timeout: 6000 })
    await expect(chat.locator('[data-testid="chat-turn"]')).toHaveCount(0, { timeout: 5000 })
    await shot(page, 't513-stop-only')
    await expect(chat.getByTestId('chat-no-turns-yet')).toBeVisible({ timeout: 5000 })
    expect(ctx.pageErrors).toEqual([])
})

test('T513 W2 #5: a send that throws takes its faded bubble away and gives the words back at once', async () => {
    test.setTimeout(120_000)
    const box = sandbox()
    const transcript = box.transcript(CLAUDE_ID)
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w-t513', name: 'T513', path: box.project, sessions: [
            { id: 't513-throw', name: 'T513 Throw', cliSessionId: CLAUDE_ID, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript}` }
        ] }],
        { settings: { showBots: false }, env: { CLAUDE_CONFIG_DIR: box.claudeDir, CODEX_HOME: path.join(box.home, 'codex') } }
    )
    const { app, page } = ctx
    await resizeMainWindow(app, 1280, 800)
    await waitForBufferText(page, 't513-throw', 'Claude Code (mock)', 20_000)
    await openChat(page, 't513-throw', 'T513 Throw')
    await app.evaluate(({ ipcMain }) => {
        ipcMain.removeHandler('chat-send')
        ipcMain.handle('chat-send', () => { throw new Error('T513 the Mac could not send') })
    })
    const chat = chatOf(page, 't513-throw')
    const composer = chat.getByTestId('chat-composer')
    await composer.fill('words that do not go')
    await composer.press('Enter')
    await expect(composer).toHaveValue('words that do not go', { timeout: 5000 })
    await shot(page, 't513-send-throw')
    await expect(chat.getByTestId('chat-sent-waiting')).toHaveCount(0, { timeout: 2000 })
    await expect(chat).toContainText('T513 the Mac could not send')
    expect((await termText(page, 't513-throw')).includes('ANSWER[')).toBe(false)
})

test('T513 found-defects 12-04: text dragged right after the Chat opens stays selected', async () => {
    test.setTimeout(120_000)
    const box = sandbox()
    const transcript = box.transcript(CLAUDE_ID)
    fs.copyFileSync(path.join(FIXTURES, 'claude/tools.jsonl'), transcript)
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w-t513', name: 'T513', path: box.project, sessions: [
            { id: 't513-select', name: 'T513 Select', cliSessionId: CLAUDE_ID, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript}` }
        ] }],
        { settings: { showBots: false }, env: { CLAUDE_CONFIG_DIR: box.claudeDir, CODEX_HOME: path.join(box.home, 'codex') } }
    )
    const { app, page } = ctx
    await resizeMainWindow(app, 1280, 800)
    await waitForBufferText(page, 't513-select', 'Claude Code (mock)', 20_000)
    await page.getByText('T513 Select', { exact: true }).first().click()
    const terminal = page.locator('[data-session-id="t513-select"] .xterm').first()
    const answers = chatOf(page, 't513-select').getByTestId('chat-answer')
    await page.getByTestId('view-toggle-chat').click()
    await answers.first().waitFor({ timeout: 10_000 })
    const target = (await answers.first().boundingBox())!
    const toggle = (await page.getByTestId('view-toggle-chat').boundingBox())!
    await page.evaluate(() => {
        const marks: Record<string, number> = {}
        ;(window as unknown as { __t513: Record<string, number> }).__t513 = marks
        document.addEventListener('click', (event) => { if ((event.target as Element).closest?.('[data-testid="view-toggle-chat"]')) marks.open = performance.now() }, true)
        document.addEventListener('mouseup', () => { marks.up = performance.now() }, true)
    })
    const rounds: Array<{ ms: number; selected: number; focused: string | null }> = []
    for (let round = 0; round < 3; round++) {
        await page.getByTestId('view-toggle-terminal').click()
        await terminal.click()
        await page.mouse.click(toggle.x + toggle.width / 2, toggle.y + toggle.height / 2)
        await page.mouse.move(target.x + 4, target.y + 8)
        await page.mouse.down()
        await page.mouse.move(target.x + Math.min(target.width - 4, 220), target.y + 8, { steps: 2 })
        await page.mouse.up()
        await page.waitForTimeout(500)
        rounds.push(await page.evaluate(() => {
            const marks = (window as unknown as { __t513: Record<string, number> }).__t513
            return { ms: Math.round(marks.up - marks.open), selected: document.getSelection()?.toString().length ?? 0, focused: document.activeElement?.getAttribute('data-testid') ?? null }
        }))
    }
    await shot(page, 't513-early-selection')
    const dir = process.env.T513_SHOTS
    if (dir) fs.writeFileSync(path.join(dir, `t513-early-selection-${LABEL}.json`), JSON.stringify(rounds, null, 1))
    console.log(`T513 early selection rounds ${JSON.stringify(rounds)}`)
    const early = rounds.filter((round) => round.ms < 150)
    expect(early.length, `rounds dragged within 150 ms of opening: ${JSON.stringify(rounds)}`).toBeGreaterThan(0)
    for (const round of early) {
        expect.soft(round.selected, JSON.stringify(round)).toBeGreaterThan(0)
        expect.soft(round.focused, JSON.stringify(round)).not.toBe('chat-composer')
    }
})
