import { test, expect, type Page } from '@playwright/test'
import { execFileSync, spawn } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { REPO_ROOT, LaunchResult, chooseSidebarView, closeApp, expectFakeAgents, fakeAgentShell, launchAppWithWorkspaces, resizeMainWindow, setMainWindowSeen } from './helpers'
import { claudeProjectSlug } from '../../src/main/TranscriptReader'
import { createBotHome } from '../../src/main/botHomes'
import { screenShowsInputBox } from '../../src/main/screenLines'
import { botPreamble, withBotPreamble } from '../../src/shared/bots'

/**
 * T615 — a bot is one sidebar row you talk to (PR 7, 2026-12-18; the person: 「1.세부 탭 없애고, 2.직접 대화도 가능해야함.
 * 3.… 봇당 1개씩 … 꼬일 위험」). Bots made over the Control API, each behind its own `claude` that runs chat-mock; nothing
 * of the person's bots folder or Claude is touched.
 *
 * Three bots: sleepy (asleep, its last conversation in session.json), fresh (asleep, never run), awake (woken over the
 * API). A row has no ▸ and no session rows under it; asleep says «Asleep — click to talk»; awake shows its session's
 * dot — working, then done-not-seen (green), then a question (amber). A press on awake shows its session in Chat (even
 * after the person put it on Terminal), the keys in the Chat's box, the row drawn as selected. A press on sleepy resumes
 * (`ARGS: --resume <id>`), in Chat, its earlier turns there. Two quick presses on fresh open one session, a new
 * conversation owing the preamble: the first Chat message goes with it (the record holds preamble + words; the bubble
 * the words and «Sent with the bot preamble»), the second without. Back and forth between sleepy and fresh, each its
 * own conversation. The row's menu: Wake… and End session, no New session or Go to session; a plain session in fresh's
 * home → «1 other session in this home — see All sessions», drawn nowhere in the folders, listed in All sessions. The
 * session menu has no «Bot ▸» names, a bot's session «Clear bot»; the API refuses a mark (409). End session closes it,
 * the next press resumes. 390 wide: a row's state and name read.
 *
 * Fails on the build before this change (6daadd22, CLIMANAGER_TEST_APP_ROOT): a row press opens a list under it, no
 * Chat; `POST /v1/bots/:name/open` is 404.
 *
 * The Codex review (2026-12-18), its own test: a bot session kept hidden still makes the row awake, and a press shows it
 * (unhidden); ⌘⇧] lands on a bot's own session, not a plain one stored before it in the home; a split pane showing it
 * marks the row; a press whose open ends after the person went elsewhere changes nothing; End session before the
 * first message starts a new conversation with the preamble next time (no session.json kept while owed); a press on a
 * session whose shell exited resumes it; a non-string name or bot is refused; the owed mark survives a restart and the
 * first Chat message after it carries the preamble. Its checks fail on 324aa6f3 (soft, so one run lists them).
 */

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const CONVERSATION = '6a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
const SHOTS = process.env.T615_SHOTS ?? ''
const LABEL = process.env.T615_LABEL ?? 'after'

interface Discovery { url: string; token: string }

function apiFor(home: string) {
    const discovery = JSON.parse(fs.readFileSync(path.join(home, 'control-api.json'), 'utf-8')) as Discovery
    return async <T = any>(method: string, route: string, body?: unknown): Promise<{ status: number; json: T }> => {
        const res = await fetch(discovery.url + route, {
            method,
            headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't615' },
            body: body === undefined ? undefined : JSON.stringify(body)
        })
        const text = await res.text()
        return { status: res.status, json: (text ? JSON.parse(text) : null) as T }
    }
}

async function waitForInputBox(api: ReturnType<typeof apiFor>, sessionId: string): Promise<void> {
    await expect.poll(
        async () => screenShowsInputBox((await api('GET', `/v1/sessions/${sessionId}/output?mode=screen`)).json.lines ?? []),
        { message: 'the agent has drawn its input box', timeout: 20_000 }
    ).toBe(true)
}

function readConfig(userDataDir: string): any {
    return JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8'))
}

function sessionsOf(userDataDir: string): any[] {
    return readConfig(userDataDir).workspaces.flatMap((w: any) => w.sessions.map((s: any) => ({ ...s, workspaceId: w.id })))
}

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.screenshot({ path: path.join(SHOTS, `t615-${LABEL}-${name}.png`) })
}

/** Every user record's text in a Claude transcript. */
function userTexts(file: string): string[] {
    if (!fs.existsSync(file)) return []
    return fs.readFileSync(file, 'utf-8').split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter((row) => row.type === 'user').map((row) => {
        const content = row.message?.content
        return typeof content === 'string' ? content : (content ?? []).map((part: any) => part.text ?? '').join('')
    })
}

/** A failed poll is noted and the test goes on — the review's checks, so one run on the old build lists them all. */
function softly(error: unknown): void {
    expect.soft(false, error instanceof Error ? error.message.split('\n')[0] : String(error)).toBe(true)
}

/** Every user record's text in the bot's project folder, whichever transcript file holds it. */
function projectUserTexts(dir: string): string[] {
    if (!fs.existsSync(dir)) return []
    return fs.readdirSync(dir).filter((name) => name.endsWith('.jsonl')).sort().flatMap((name) => userTexts(path.join(dir, name)))
}

test.describe('T615 a bot is one row you talk to', () => {
    let ctx: LaunchResult | undefined
    const tempDirs: string[] = []
    const tempDir = (prefix: string) => {
        const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
        tempDirs.push(dir)
        return dir
    }

    test.afterEach(async () => {
        if (ctx) await closeApp(ctx)
        ctx = undefined
        for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
    })

    test('rows, states, a press talks in Chat — resume, a new conversation with the preamble, one session — and the menus', async () => {
        test.setTimeout(360_000)
        const home = tempDir('climanger-t615-home-')
        const person = tempDir('climanger-t615-person-')
        const claudeDir = tempDir('climanger-t615-claude-')
        const bin = tempDir('climanger-t615-bin-')
        const fake = fakeAgentShell(tempDir('climanger-t615-fake-'))
        const botHome = (bot: string): string => path.join(home, 'bots', bot)
        const projectDir = (bot: string): string => path.join(claudeDir, 'projects', claudeProjectSlug(botHome(bot)))
        // each bot's `claude`: chat-mock writing its records under the home's project folder (a new conversation in a file of its own)
        const agentFor = (bot: string, transcript: string, extra = ''): string => {
            fs.mkdirSync(projectDir(bot), { recursive: true })
            const agent = path.join(bin, `claude-${bot}`, 'claude')
            fs.mkdirSync(path.dirname(agent), { recursive: true })
            fs.writeFileSync(agent, `#!/bin/sh\nexec node ${MOCK} --transcript ${path.join(projectDir(bot), transcript)} --copy-transcript --registry --show-args ${extra} "$@"\n`, { mode: 0o755 })
            return agent
        }

        ctx = await launchAppWithWorkspaces([{ id: 'ws-1', name: 'T615WS', path: person, sessions: [{ id: 't615-person', name: 'Person' }] }], {
            settings: { controlApi: { enabled: true, port: 0 }, showSessionStatus: true },
            env: { CLIMANAGER_HOME: home, CLAUDE_CONFIG_DIR: claudeDir, ...fake.env }
        })
        const c = ctx
        const { page } = c
        await resizeMainWindow(c.app, 1280, 900)
        await setMainWindowSeen(c, true)
        await expect.poll(() => fs.existsSync(path.join(home, 'control-api.json')), { timeout: 15_000 }).toBe(true)
        const api = apiFor(home)
        await expectFakeAgents(api, 't615-person', fake.bin)
        const section = page.locator('[data-sidebar-bots]')
        const row = (name: string) => section.locator(`[data-sidebar-bot="${name}"]`)
        const press = (name: string) => row(name).locator('[data-sidebar-bot-row]')
        const visibleSession = (): Promise<string> => page.evaluate(() =>
            [...new Set(Array.from(document.querySelectorAll('[data-session-id]'))
                .filter((el) => getComputedStyle(el).visibility === 'visible' && (el as HTMLElement).offsetWidth > 0 && !el.closest('[data-sidebar-bots], aside, [data-testid="sidebar-all-sessions"]'))
                .map((el) => el.getAttribute('data-session-id')))]
                .join(',') || 'none')
        const chatOf = (id: string) => page.locator(`[data-testid="chat-view"][data-session-id="${id}"]`)
        const keysInChatOf = (): Promise<string> => page.evaluate(() => {
            const active = document.activeElement
            return active?.getAttribute('data-testid') === 'chat-composer' ? active.closest('[data-testid="chat-view"]')?.getAttribute('data-session-id') ?? '' : ''
        })
        const botSession = (bot: string): any => sessionsOf(c.userDataDir).find((s) => s.bot === bot)
        const screenOf = async (id: string): Promise<string> => ((await api('GET', `/v1/sessions/${id}/output?mode=tail&lines=200`)).json.lines ?? []).join('\n')

        // three bots: sleepy with its last conversation, fresh never run, awake woken over the API
        expect((await api('POST', '/v1/bots', { name: 'sleepy', command: agentFor('sleepy', `${CONVERSATION}.jsonl`) })).status).toBe(201)
        expect((await api('POST', '/v1/bots', { name: 'fresh', command: agentFor('fresh', 'seed.jsonl') })).status).toBe(201)
        expect((await api('POST', '/v1/bots', { name: 'awake', command: agentFor('awake', 'seed.jsonl', '--work-ms 4000') })).status).toBe(201)
        const sleepyRecord = path.join(projectDir('sleepy'), `${CONVERSATION}.jsonl`)
        fs.writeFileSync(sleepyRecord, [
            { type: 'user', uuid: 'u0', parentUuid: null, timestamp: '2026-12-17T09:00:00.000Z', sessionId: CONVERSATION, cwd: botHome('sleepy'), message: { role: 'user', content: 'earlier question' } },
            { type: 'assistant', uuid: 'u1', parentUuid: 'u0', timestamp: '2026-12-17T09:00:05.000Z', sessionId: CONVERSATION, cwd: botHome('sleepy'), message: { role: 'assistant', content: [{ type: 'text', text: 'earlier answer' }] } }
        ].map((r) => JSON.stringify(r)).join('\n') + '\n')
        fs.mkdirSync(path.join(botHome('sleepy'), '.climanager'), { recursive: true, mode: 0o700 })
        fs.writeFileSync(path.join(botHome('sleepy'), '.climanager', 'session.json'), JSON.stringify({ agent: 'claude', conversationId: CONVERSATION, command: path.join(bin, 'claude-sleepy', 'claude'), at: 1 }), { mode: 0o600 })

        const woke = await api('POST', '/v1/bots/awake/wake', { prompt: 'hello awake' })
        expect(woke.status).toBe(200)
        const awakeSession = woke.json.sessionId as string

        // one row each: no ▸, no session rows under it
        await expect(row('awake')).toHaveAttribute('data-state', 'awake', { timeout: 15_000 })
        expect(await section.locator('[data-sidebar-bot]').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-sidebar-bot')))).toEqual(['awake', 'fresh', 'sleepy'])
        await expect(section.locator('[data-sidebar-bot-sessions]')).toHaveCount(0)
        await expect(section.locator('[data-session-item]')).toHaveCount(0)
        await expect(section.locator('[data-sidebar-bot-row] svg.lucide-chevron-right, [data-sidebar-bot-row] svg.lucide-chevron-down')).toHaveCount(0)
        for (const bot of ['sleepy', 'fresh']) {
            await expect(row(bot)).toHaveAttribute('data-state', 'asleep')
            await expect(row(bot).locator('[data-sidebar-bot-asleep]')).toHaveAttribute('title', 'Asleep — click to talk')
        }
        // the awake bot's state is its session's dot: working, then done and not seen
        await expect(row('awake').locator('[data-session-status="working"]')).toBeVisible({ timeout: 15_000 })
        await expect(row('awake').locator('[data-session-status="done"]')).toBeVisible({ timeout: 20_000 })
        await shot(page, 'rows')
        // a question on screen: waiting
        expect((await api('POST', '/v1/bots/awake/wake', { prompt: 'ASKLATER' })).status).toBe(200)
        await expect(row('awake').locator('[data-session-status="waiting"]')).toBeVisible({ timeout: 20_000 })
        await shot(page, 'waiting')
        expect((await api('POST', `/v1/sessions/${awakeSession}/input`, { keys: ['enter'] })).status).toBe(200)
        await expect(row('awake').locator('[data-session-status="waiting"]')).toHaveCount(0, { timeout: 15_000 })

        // the person puts the awake bot on Terminal; a press on its row brings Chat back, the keys in its box
        await press('awake').click()
        await expect.poll(visibleSession).toBe(awakeSession)
        await expect(chatOf(awakeSession)).toBeVisible()
        await page.getByTestId('view-toggle-terminal').click()
        await expect(chatOf(awakeSession)).toBeHidden()
        await page.locator('[data-session-item="t615-person"]').click()
        await expect.poll(visibleSession).toBe('t615-person')
        await press('awake').click()
        await expect.poll(visibleSession).toBe(awakeSession)
        await expect(chatOf(awakeSession)).toBeVisible()
        await expect.poll(keysInChatOf).toBe(awakeSession)
        await expect(press('awake')).toHaveAttribute('data-active', 'true')
        await expect(press('sleepy')).not.toHaveAttribute('data-active', 'true')
        await shot(page, 'awake-chat')

        // sleepy: resumed (its last conversation), nothing typed, in Chat with its earlier turns
        await press('sleepy').click()
        await expect(row('sleepy')).toHaveAttribute('data-state', 'awake', { timeout: 30_000 })
        const sleepySession = botSession('sleepy')
        expect(sleepySession.botPreamble).toBeUndefined()
        // the resumed conversation is stored on the session once its terminal has started: its Chat reads it right away
        await expect.poll(() => botSession('sleepy'), { timeout: 5_000 }).toMatchObject({ cliToolName: 'claude', cliSessionId: CONVERSATION })
        await expect.poll(() => screenOf(sleepySession.id), { timeout: 20_000 }).toContain(`ARGS: --resume ${CONVERSATION}`)
        expect(await screenOf(sleepySession.id)).not.toContain('ANSWER[')
        await expect.poll(visibleSession, { timeout: 10_000 }).toBe(sleepySession.id)
        await expect(chatOf(sleepySession.id)).toBeVisible()
        await expect(chatOf(sleepySession.id).getByText('earlier answer')).toBeVisible({ timeout: 20_000 })
        await expect.poll(keysInChatOf).toBe(sleepySession.id)
        await shot(page, 'sleepy-resumed')

        // fresh: two quick presses → one session, a new conversation owing the preamble
        await press('fresh').click()
        await press('fresh').click()
        await expect(row('fresh')).toHaveAttribute('data-state', 'awake', { timeout: 30_000 })
        await page.waitForTimeout(1500)
        const freshSessions = sessionsOf(c.userDataDir).filter((s) => s.bot === 'fresh')
        expect(freshSessions).toHaveLength(1)
        const freshSession = freshSessions[0]
        expect(freshSession.botPreamble).toBe(true)
        expect(await screenOf(freshSession.id)).not.toContain('--resume')
        await expect.poll(visibleSession, { timeout: 10_000 }).toBe(freshSession.id)
        const freshChat = chatOf(freshSession.id)
        await expect(freshChat).toBeVisible()
        await expect.poll(keysInChatOf, { timeout: 10_000 }).toBe(freshSession.id)
        await expect(freshChat.getByTestId('chat-composer')).toBeEnabled({ timeout: 20_000 })
        await waitForInputBox(api, freshSession.id)
        await page.keyboard.type('first words')
        await page.keyboard.press('Enter')
        await expect.poll(() => screenOf(freshSession.id), { timeout: 20_000 }).toContain('ANSWER[1]')
        const freshRecord = (): string => {
            const file = fs.readdirSync(projectDir('fresh')).find((name) => name !== 'seed.jsonl' && name.endsWith('.jsonl'))
            return file ? path.join(projectDir('fresh'), file) : ''
        }
        await expect.poll(() => userTexts(freshRecord()), { timeout: 15_000 }).toEqual([withBotPreamble('fresh', 'first words')])
        expect((await screenOf(freshSession.id)).replace(/\s/g, '')).toContain(`--session-id${path.basename(freshRecord(), '.jsonl')}`)
        await expect.poll(() => botSession('fresh')?.botPreamble ?? null).toBeNull()
        const mark = freshChat.getByTestId('chat-bot-preamble-mark')
        await expect(mark).toHaveCount(1, { timeout: 20_000 })
        await expect(mark).toHaveText('Sent with the bot preamble')
        await expect(mark).toHaveAttribute('title', botPreamble('fresh'))
        const freshUser = freshChat.locator('[data-role="user"]').first()
        await expect(freshUser).toContainText('first words')
        await expect(freshUser).not.toContainText('You are fresh')
        await shot(page, 'fresh-first')
        await expect(freshChat.getByTestId('chat-composer')).toBeEnabled({ timeout: 20_000 })
        await freshChat.getByTestId('chat-composer').click()
        await waitForInputBox(api, freshSession.id)
        await page.keyboard.type('second words')
        await page.keyboard.press('Enter')
        await expect.poll(() => userTexts(freshRecord()), { timeout: 20_000 }).toEqual([withBotPreamble('fresh', 'first words'), 'second words'])
        await expect(mark).toHaveCount(1)

        // back and forth: each bot its own conversation
        await press('sleepy').click()
        await expect.poll(visibleSession).toBe(sleepySession.id)
        await expect(chatOf(sleepySession.id).getByText('earlier answer')).toBeVisible()
        await expect(chatOf(sleepySession.id).getByText('first words')).toHaveCount(0)
        await press('fresh').click()
        await expect.poll(visibleSession).toBe(freshSession.id)
        await expect(freshChat.getByText('earlier answer')).toHaveCount(0)
        expect(userTexts(sleepyRecord)).toEqual(['earlier question'])
        expect(sessionsOf(c.userDataDir).filter((s) => s.bot).length).toBe(3)

        // ⌘] from a bot's session walks the section: awake → fresh → sleepy → (round) awake
        await press('awake').click()
        await expect.poll(visibleSession).toBe(awakeSession)
        await page.locator('body').click({ position: { x: 5, y: 5 } }).catch(() => undefined)
        await page.keyboard.press('Meta+BracketRight')
        await expect.poll(visibleSession).toBe(freshSession.id)
        await page.keyboard.press('Meta+BracketRight')
        await expect.poll(visibleSession).toBe(sleepySession.id)
        await page.keyboard.press('Meta+BracketRight')
        await expect.poll(visibleSession).toBe(awakeSession)

        // a plain session in fresh's home (made before a bot was one session): nowhere in the folders, said in the menu
        const plain = await api('POST', '/v1/sessions', { path: botHome('fresh'), name: 'Plain in fresh' })
        expect([200, 201]).toContain(plain.status)
        const plainId = plain.json.session.id as string
        await page.waitForTimeout(1000)
        await expect(page.locator(`[data-session-item="${plainId}"]`)).toHaveCount(0)
        await press('fresh').click({ button: 'right' })
        const menu = page.locator('[data-sidebar-bot-menu="fresh"]')
        await expect(menu).toBeVisible()
        await expect(menu.locator('[data-sidebar-bot-other-sessions]')).toHaveText('1 other session in this home — see All sessions')
        for (const gone of ['[data-sidebar-bot-new-session]', '[data-sidebar-bot-go]']) await expect(menu.locator(gone), gone).toHaveCount(0)
        for (const here of ['[data-sidebar-bot-wake]', '[data-sidebar-bot-end]', '[data-sidebar-bot-home]', '[data-sidebar-bot-memory-open]', '[data-sidebar-bot-remove]']) await expect(menu.locator(here), here).toHaveCount(1)
        await shot(page, 'menu')
        await page.keyboard.press('Escape')
        await expect(menu).toHaveCount(0)
        await chooseSidebarView(page, 'list')
        await expect(page.locator(`[data-testid="sidebar-all-sessions"] [data-session-item="${plainId}"]`)).toBeVisible()
        await expect(page.locator(`[data-testid="sidebar-all-sessions"] [data-session-item="${freshSession.id}"] [data-session-bot="fresh"]`)).toBeVisible()

        // the session menu: no bot names to pick; a bot's session has Clear bot; the API refuses a mark
        await page.locator(`[data-testid="sidebar-all-sessions"] [data-session-item="${plainId}"]`).click({ button: 'right' })
        await expect(page.locator('[data-sidebar-menu="session"]')).toBeVisible()
        await page.waitForTimeout(500)
        await expect(page.getByTestId('session-menu-bot')).toHaveCount(0)
        await expect(page.getByTestId('session-menu-bot-clear')).toHaveCount(0)
        await page.keyboard.press('Escape')
        await page.locator(`[data-testid="sidebar-all-sessions"] [data-session-item="${freshSession.id}"]`).click({ button: 'right' })
        await expect(page.getByTestId('session-menu-bot-clear')).toContainText('fresh')
        await page.keyboard.press('Escape')
        const refused = await api('POST', `/v1/sessions/${plainId}/bot`, { bot: 'fresh' })
        expect(refused.status).toBe(409)
        expect(refused.json.error.code).toBe('bot_sessions_open_from_the_bot')
        expect((await api('POST', '/v1/bots/fresh/open')).json).toEqual({ sessionId: freshSession.id, status: 'live' })
        await chooseSidebarView(page, 'folders')

        // End session: closed (the running agent asks first, as Delete does), the next press resumes
        await c.app.evaluate(({ dialog }) => {
            dialog.showMessageBox = (async (...args: unknown[]) => {
                const options = (args.length > 1 ? args[1] : args[0]) as { buttons?: string[] }
                const end = (options.buttons ?? []).findIndex((label) => /terminate|end/i.test(label))
                return { response: end < 0 ? 0 : end, checkboxChecked: false }
            }) as unknown as typeof dialog.showMessageBox
        })
        await press('sleepy').click({ button: 'right' })
        await page.locator('[data-sidebar-bot-menu="sleepy"] [data-sidebar-bot-end]').click()
        await expect(row('sleepy')).toHaveAttribute('data-state', 'asleep', { timeout: 15_000 })
        expect(sessionsOf(c.userDataDir).some((s) => s.id === sleepySession.id)).toBe(false)
        await press('sleepy').click()
        await expect(row('sleepy')).toHaveAttribute('data-state', 'awake', { timeout: 30_000 })
        const again = botSession('sleepy')
        expect(again.id).not.toBe(sleepySession.id)
        await expect.poll(() => screenOf(again.id), { timeout: 20_000 }).toContain('ARGS: --resume')
        expect(c.pageErrors).toEqual([])
    })

    test('review: hidden and exited sessions, ⌘⇧], split, a late open, End before the first message, types, a restart', async () => {
        test.setTimeout(420_000)
        const home = tempDir('climanger-t615r-home-')
        const person = tempDir('climanger-t615r-person-')
        const claudeDir = tempDir('climanger-t615r-claude-')
        const bin = tempDir('climanger-t615r-bin-')
        const fake = fakeAgentShell(tempDir('climanger-t615r-fake-'))
        const botsRoot = path.join(home, 'bots')
        const botHome = (bot: string): string => path.join(botsRoot, bot)
        const projectDir = (bot: string): string => path.join(claudeDir, 'projects', claudeProjectSlug(botHome(bot)))
        const agentFor = (bot: string): string => {
            fs.mkdirSync(projectDir(bot), { recursive: true })
            const agent = path.join(bin, `claude-${bot}`, 'claude')
            fs.mkdirSync(path.dirname(agent), { recursive: true })
            fs.writeFileSync(agent, `#!/bin/sh\nexec node ${MOCK} --transcript ${path.join(projectDir(bot), 'seed.jsonl')} --copy-transcript --registry --show-args "$@"\n`, { mode: 0o755 })
            return agent
        }
        // «hid»: its home stores a plain session first, then the bot's own — kept out of the lists (an old reply thread, hidden)
        fs.mkdirSync(botsRoot, { recursive: true })
        expect(createBotHome(botsRoot, { name: 'hid' }).ok).toBe(true)
        const seeded = [
            { id: 'ws-1', name: 'T615RWS', path: person, sessions: [{ id: 't615r-person', name: 'Person' }, { id: 't615r-other', name: 'Other' }] },
            { id: 'ws-hid', name: 'hid', path: botHome('hid'), sessions: [{ id: 'hid-plain', name: 'Plain' }, { id: 'hid-own', name: 'hid', bot: 'hid', hidden: true }] }
        ]
        const env = { CLIMANAGER_HOME: home, CLAUDE_CONFIG_DIR: claudeDir, ...fake.env }
        const settings = { controlApi: { enabled: true, port: 0 }, showSessionStatus: true, previewSessionTabs: false }
        const sessionRelations = [{ from: 't615r-person', to: 'hid-own', kind: 'opened', at: Date.now() - 60_000, anchor: { turnTs: '2026-12-18T09:00:00.000Z', turnIndex: 0 } }]
        ctx = await launchAppWithWorkspaces(seeded, { settings, env, config: { sessionRelations } })
        let c = ctx
        let page = c.page
        await resizeMainWindow(c.app, 1280, 900)
        await setMainWindowSeen(c, true)
        await expect.poll(() => fs.existsSync(path.join(home, 'control-api.json')), { timeout: 15_000 }).toBe(true)
        const api = apiFor(home)
        await expectFakeAgents(api, 't615r-person', fake.bin)
        const row = (name: string) => page.locator(`[data-sidebar-bots] [data-sidebar-bot="${name}"]`)
        const press = (name: string) => row(name).locator('[data-sidebar-bot-row]')
        const visibleSession = (): Promise<string> => page.evaluate(() =>
            [...new Set(Array.from(document.querySelectorAll('[data-session-id]'))
                .filter((el) => getComputedStyle(el).visibility === 'visible' && (el as HTMLElement).offsetWidth > 0 && !el.closest('[data-sidebar-bots], aside, [data-testid="sidebar-all-sessions"]'))
                .map((el) => el.getAttribute('data-session-id')))]
                .sort()
                .join(',') || 'none')
        const botSession = (bot: string): any => sessionsOf(c.userDataDir).find((s) => s.bot === bot)
        const screenOf = async (id: string): Promise<string> => ((await api('GET', `/v1/sessions/${id}/output?mode=tail&lines=200`)).json.lines ?? []).join('\n')
        const personRow = () => page.locator('[data-session-item="t615r-person"]')

        // review 10: the session out of the lists is the bot's — the row is awake; a press shows it, no longer hidden
        await personRow().click()
        await expect.poll(visibleSession).toBe('t615r-person')
        await expect.soft(row('hid')).toHaveAttribute('data-state', 'awake', { timeout: 15_000 })
        await press('hid').click()
        await expect.poll(visibleSession, { timeout: 10_000 }).toBe('hid-own').catch(softly)
        await expect.poll(() => sessionsOf(c.userDataDir).find((s) => s.id === 'hid-own')?.hidden ?? false, { timeout: 5_000 }).toBe(false).catch(softly)

        // review 6: ⌘⇧] from the person's workspace lands on the bot's own session, not the plain one stored first
        await personRow().click()
        await expect.poll(visibleSession).toBe('t615r-person')
        await page.locator('body').click({ position: { x: 5, y: 5 } }).catch(() => undefined)
        await page.keyboard.press('Meta+Shift+BracketRight')
        await expect.poll(visibleSession, { timeout: 5_000 }).toBe('hid-own').catch(softly)
        await page.keyboard.press('Meta+Shift+BracketLeft')
        await expect.poll(visibleSession, { timeout: 5_000 }).toBe('t615r-person').catch(softly)

        // review 11: the bot's session in a split pane, the other pane active — the row is marked
        expect((await api('POST', '/v1/sessions/hid-own/focus')).status).toBe(200)
        await expect.poll(visibleSession).toBe('hid-own')
        await page.locator('[data-session-tab="t615r-person"]').click({ button: 'right' })
        await page.locator('[data-tab-menu-item="side-by-side"]').click()
        await expect.poll(visibleSession).toBe('hid-own,t615r-person')
        await page.locator('[data-session-id="t615r-person"] .xterm').first().click()
        await expect.soft(press('hid')).toHaveAttribute('data-active', 'true')
        await page.locator('[data-session-tab="t615r-person"]').click({ button: 'right' })
        await page.locator('[data-tab-menu-item="close-others"]').click()
        await expect.poll(visibleSession).toBe('t615r-person')
        await expect(press('hid')).not.toHaveAttribute('data-active', 'true')

        // review 12: a name or a bot that is no string — 400, nothing opened
        const typed = await api('POST', '/v1/sessions/hid-plain/bot', { bot: 1 })
        expect.soft(typed.status).toBe(400)
        expect.soft(typed.json?.error?.code).toBe('bad_request')
        expect.soft((await api('POST', '/v1/sessions/hid-plain/bot', { bot: {} })).status).toBe(400)
        expect((await api('POST', '/v1/bots', { name: '123' })).status).toBe(201)
        const ipc = await page.evaluate(() => (window as unknown as { api: { openBot: (name: unknown) => Promise<{ ok: boolean; message?: string }> } }).api.openBot(123))
        expect.soft(ipc).toEqual({ ok: false, message: 'name must be a string.' })
        const undo = await page.evaluate(() => (window as unknown as { api: { undoBotMemoryTidy: (name: unknown) => Promise<{ ok: boolean; message?: string }> } }).api.undoBotMemoryTidy(123))
        expect.soft(undo).toEqual({ ok: false, message: 'name must be a string.' })
        await page.waitForTimeout(500)
        expect.soft(sessionsOf(c.userDataDir).some((s) => s.bot === '123')).toBe(false)

        // review 9: the person goes elsewhere while an open is on its way — the screen stays where they went
        expect((await api('POST', '/v1/bots', { name: 'slow', command: agentFor('slow') })).status).toBe(201)
        await c.app.evaluate(({ ipcMain }) => {
            const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
            const original = handlers.get('open-bot')!
            ;(globalThis as Record<string, unknown>).__t615OpenBot = original
            ;(globalThis as Record<string, unknown>).__t615OpensDone = 0
            handlers.set('open-bot', async (...args: unknown[]) => {
                const delays = ((globalThis as Record<string, unknown>).__t615Delays ?? {}) as Record<string, number>
                await new Promise((resolve) => setTimeout(resolve, delays[String(args[1])] ?? 2500))
                try {
                    return await original(...args)
                } finally {
                    ;(globalThis as unknown as Record<string, number>).__t615OpensDone++
                }
            })
        })
        const setDelays = (delays: Record<string, number>): Promise<void> => c.app.evaluate((_electron, given) => {
            ;(globalThis as Record<string, unknown>).__t615Delays = given
        }, delays)
        const opensDone = (): Promise<number> => c.app.evaluate(() => (globalThis as unknown as Record<string, number>).__t615OpensDone)
        expect((await api('POST', '/v1/sessions/hid-own/focus')).status).toBe(200)
        await expect.poll(visibleSession).toBe('hid-own')
        await press('slow').click()
        await personRow().click()
        await expect.poll(opensDone, { timeout: 30_000 }).toBe(1)
        await expect(row('slow')).toHaveAttribute('data-state', 'awake', { timeout: 30_000 })
        await page.waitForTimeout(1000)
        expect.soft(await visibleSession()).toBe('t615r-person')
        // round 2, 2: while the open is on its way the person goes to another session and back — still their choice
        await press('slow').click()
        await page.locator('[data-session-item="t615r-other"]').click()
        await expect.poll(visibleSession).toBe('t615r-other')
        await personRow().click()
        await expect.poll(visibleSession).toBe('t615r-person')
        await expect.poll(opensDone, { timeout: 30_000 }).toBe(2)
        await page.waitForTimeout(1000)
        expect.soft(await visibleSession()).toBe('t615r-person')
        // round 3, 6: bot row A (slow) then B (quick) — B shows when it answers; A's later answer changes nothing
        await setDelays({ slow: 3500, hid: 0 })
        await press('slow').click()
        await press('hid').click()
        await expect.poll(opensDone, { timeout: 30_000 }).toBe(3)
        await expect.poll(visibleSession, { timeout: 10_000 }).toBe('hid-own')
        await expect.poll(opensDone, { timeout: 30_000 }).toBe(4)
        await page.waitForTimeout(1000)
        expect.soft(await visibleSession()).toBe('hid-own')
        // and A → B → A: the last press wins, whatever ends first
        await press('slow').click()
        await press('hid').click()
        await press('slow').click()
        await expect.poll(opensDone, { timeout: 30_000 }).toBe(7)
        await page.waitForTimeout(1000)
        expect.soft(await visibleSession()).toBe(botSession('slow').id)
        await setDelays({})
        // round 3, 2: a page tab in front, closed while an open is on its way — the session under it stays
        await personRow().click()
        await expect.poll(visibleSession).toBe('t615r-person')
        await page.keyboard.press('Meta+Digit4')
        await expect(page.locator('[data-board-page]')).toBeVisible()
        await press('slow').click()
        await page.keyboard.press('Meta+KeyW')
        await expect(page.locator('[data-board-page]')).toHaveCount(0)
        await expect.poll(opensDone, { timeout: 30_000 }).toBe(8)
        await page.waitForTimeout(1000)
        expect.soft(await visibleSession()).toBe('t615r-person')
        // round 3, 3: ⌘, while an open is on its way — Settings in front, the session under it stays
        await press('slow').click()
        await page.keyboard.press('Meta+Comma')
        await expect(page.locator('[data-settings-dialog]')).toBeVisible()
        await expect.poll(opensDone, { timeout: 30_000 }).toBe(9)
        await page.waitForTimeout(1000)
        await page.keyboard.press('Escape')
        await expect(page.locator('[data-settings-dialog]')).toHaveCount(0)
        expect.soft(await visibleSession()).toBe('t615r-person')
        await c.app.evaluate(({ ipcMain }) => {
            const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, unknown> })._invokeHandlers
            handlers.set('open-bot', (globalThis as Record<string, unknown>).__t615OpenBot)
        })

        // review 5: End session before the first message — no session.json kept; the next press is a new conversation owing the preamble
        await c.app.evaluate(({ dialog }) => {
            dialog.showMessageBox = (async (...args: unknown[]) => {
                const options = (args.length > 1 ? args[1] : args[0]) as { buttons?: string[] }
                const end = (options.buttons ?? []).findIndex((label) => /terminate|end/i.test(label))
                return { response: end < 0 ? 0 : end, checkboxChecked: false }
            }) as unknown as typeof dialog.showMessageBox
        })
        expect((await api('POST', '/v1/bots', { name: 'once', command: agentFor('once') })).status).toBe(201)
        await press('once').click()
        await expect(row('once')).toHaveAttribute('data-state', 'awake', { timeout: 30_000 })
        const first = botSession('once')
        expect(first.botPreamble).toBe(true)
        await expect.poll(() => botSession('once')?.cliSessionId ?? '', { timeout: 30_000 }).toMatch(/^[0-9a-f-]{36}$/)
        const sessionFile = path.join(botHome('once'), '.climanager', 'session.json')
        expect.soft(fs.existsSync(sessionFile)).toBe(false)
        await press('once').click({ button: 'right' })
        await page.locator('[data-sidebar-bot-menu="once"] [data-sidebar-bot-end]').click()
        await expect(row('once')).toHaveAttribute('data-state', 'asleep', { timeout: 15_000 })
        await press('once').click()
        await expect(row('once')).toHaveAttribute('data-state', 'awake', { timeout: 30_000 })
        const second = botSession('once')
        expect(second.id).not.toBe(first.id)
        expect.soft(second.botPreamble).toBe(true)
        await expect.poll(() => screenOf(second.id), { timeout: 20_000 }).toContain('ARGS:')
        expect.soft(await screenOf(second.id)).not.toContain('--resume')

        // its first Chat message carries the preamble; the conversation is then kept as the bot's last
        await expect.poll(() => botSession('once')?.cliSessionId ?? '', { timeout: 30_000 }).toMatch(/^[0-9a-f-]{36}$/)
        const conversation = botSession('once').cliSessionId as string
        await expect.poll(visibleSession, { timeout: 10_000 }).toBe(second.id)
        const onceChat = page.locator(`[data-testid="chat-view"][data-session-id="${second.id}"]`)
        await expect(onceChat.getByTestId('chat-composer')).toBeEnabled({ timeout: 20_000 })
        await onceChat.getByTestId('chat-composer').click()
        await waitForInputBox(api, second.id)
        await page.keyboard.type('hello once')
        await page.keyboard.press('Enter')
        await expect.poll(() => projectUserTexts(projectDir('once')), { timeout: 20_000 }).toEqual([withBotPreamble('once', 'hello once')]).catch(softly)
        await expect.poll(() => (fs.existsSync(sessionFile) ? JSON.parse(fs.readFileSync(sessionFile, 'utf-8')).conversationId : ''), { timeout: 10_000 }).toBe(conversation)

        // review 4: its shell exits — a press closes it and resumes the conversation
        try {
            execFileSync('pkill', ['-TERM', '-f', projectDir('once')])
        } catch {
            // none left running: the shell is in front already
        }
        await page.waitForTimeout(1500)
        expect((await api('POST', `/v1/sessions/${second.id}/input`, { text: 'exit', submit: true })).status).toBe(200)
        await page.waitForTimeout(1500)
        // round 2, 1: the exited session is the one on screen when its row is pressed
        expect(await visibleSession()).toBe(second.id)
        await press('once').click()
        await expect.poll(() => botSession('once')?.id ?? '', { timeout: 30_000 }).not.toBe(second.id).catch(softly)
        const third = botSession('once')
        await expect.poll(() => screenOf(third.id), { timeout: 20_000 }).toContain(`--resume ${conversation}`).catch(softly)
        await expect.poll(visibleSession, { timeout: 10_000 }).toBe(third.id).catch(softly)

        // review 5: the owed mark is stored, and after a restart the first Chat message carries the preamble
        expect((await api('POST', '/v1/bots', { name: 'later', command: agentFor('later') })).status).toBe(201)
        await press('later').click()
        await expect(row('later')).toHaveAttribute('data-state', 'awake', { timeout: 30_000 })
        const owed = botSession('later')
        expect(owed.botPreamble).toBe(true)
        const saved = readConfig(c.userDataDir)
        expect(saved.workspaces.flatMap((w: any) => w.sessions).find((s: any) => s.id === owed.id).botPreamble).toBe(true)
        expect(c.pageErrors).toEqual([])
        await closeApp(c)
        ctx = await launchAppWithWorkspaces(seeded, { settings, env, config: { sessionRelations, workspaces: saved.workspaces } })
        c = ctx
        page = c.page
        await resizeMainWindow(c.app, 1280, 900)
        await setMainWindowSeen(c, true)
        await expect.poll(() => botSession('later')?.botPreamble ?? false).toBe(true)
        await expect(row('later')).toHaveAttribute('data-state', 'awake', { timeout: 30_000 })
        await press('later').click()
        const laterChat = page.locator(`[data-testid="chat-view"][data-session-id="${owed.id}"]`)
        await expect(laterChat.getByTestId('chat-composer')).toBeEnabled({ timeout: 30_000 })
        await laterChat.getByTestId('chat-composer').click()
        await waitForInputBox(apiFor(home), owed.id)
        await page.keyboard.type('after restart')
        await page.keyboard.press('Enter')
        await expect.poll(() => projectUserTexts(projectDir('later')), { timeout: 20_000 }).toEqual([withBotPreamble('later', 'after restart')])
        await expect.poll(() => botSession('later')?.botPreamble ?? null).toBeNull()
        expect(c.pageErrors).toEqual([])
    })

    test('390 wide: a bot row reads — its state and its name', async () => {
        test.setTimeout(120_000)
        const home = tempDir('climanger-t615n-home-')
        const person = tempDir('climanger-t615n-person-')
        const fake = fakeAgentShell(tempDir('climanger-t615n-fake-'))
        ctx = await launchAppWithWorkspaces([{ id: 'ws-1', name: 'T615N', path: person, sessions: [{ id: 't615n', name: 'Shell' }] }], {
            settings: { controlApi: { enabled: true, port: 0 }, showSessionStatus: true },
            env: { CLIMANAGER_HOME: home, ...fake.env }
        })
        const { page, app } = ctx
        await expect.poll(() => fs.existsSync(path.join(home, 'control-api.json')), { timeout: 15_000 }).toBe(true)
        const api = apiFor(home)
        const long = 'release-notes-for-the-quarterly'
        expect((await api('POST', '/v1/bots', { name: long })).status).toBe(201)
        await resizeMainWindow(app, 390, 800)
        await expect.poll(() => page.evaluate(() => innerWidth)).toBe(390)
        const row = page.locator(`[data-sidebar-bot="${long}"]`)
        await expect(row).toBeVisible({ timeout: 15_000 })
        const facts = await row.locator('[data-sidebar-bot-row]').evaluate((el) => {
            const name = el.querySelector('[data-sidebar-bot-name]')!
            const state = el.querySelector('[data-sidebar-bot-asleep]')!.getBoundingClientRect()
            const box = name.getBoundingClientRect()
            const range = document.createRange()
            range.setStart(name.firstChild!, 0)
            range.setEnd(name.firstChild!, 4)
            const first = range.getBoundingClientRect()
            return { nameWidth: box.width, firstRight: first.right, boxRight: box.right, stateRight: state.right, stateWidth: state.width, rowRight: el.getBoundingClientRect().right }
        })
        expect(facts.nameWidth, 'the name has room').toBeGreaterThan(60)
        expect(facts.firstRight, 'its first letters are shown').toBeLessThanOrEqual(facts.boxRight)
        expect(facts.stateWidth, 'the asleep mark is drawn').toBeGreaterThan(0)
        expect(facts.stateRight, 'the state is inside the row').toBeLessThanOrEqual(facts.rowRight)
        expect(facts.rowRight).toBeLessThanOrEqual(390)
        await shot(page, 'narrow-390')
        expect(ctx.pageErrors).toEqual([])
    })
})

test('T615 the stand-in agent takes no option of its own from the words after `--`', async () => {
    const mock = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
    const child = spawn('python3', [path.join(REPO_ROOT, 'tests/terminal/fixtures/shell-pty.py'), process.execPath, mock, '--', '--agent', 'codex'])
    let shown = ''
    child.stdout.on('data', (data) => { shown += String(data) })
    try {
        await expect.poll(() => /\w+ \w+ \(mock\)/.exec(shown)?.[0]).toBe('Claude Code (mock)')
    } finally {
        child.stdin.end()
    }
})
