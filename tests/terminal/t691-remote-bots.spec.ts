import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, chooseSidebarView, resizeMainWindow, fakeAgentShell, expectFakeAgents, type LaunchResult, APP_ROOT, REPO_ROOT } from './helpers'
import { sandbox, type Sandbox } from './fixtures/fake-ssh-host'

/**
 * T691 — a bot on another Mac shows in this Mac's Bots section (decision 0027, 2026-12-19; the person: 「이게, 내가 bots
 * 로 안보이는데, 세션처럼 위치 + 대화창이 나오는게 아닌가?」). Two real apps, as T481 and T591: the «Mini» runs its
 * terminals in its daemon and holds the bot; the «MacBook» has the Mini as a Remote hosts entry that runs CLI Manager.
 * The MacBook reads the Mini's bots over its Control API (a fake ssh whose `-W` reaches the Mini's port) and its daemon
 * through the bridge (slice 3b). A press on the row opens the bot on the Mini and shows its session here in Chat.
 * ⑥ (2026-12-20): a MacBook session related under the bot's session comes back under the bot's next session after the
 * Mini ends that session — kept for the bot (`h-mini/event`) meanwhile.
 */

// eslint-disable-next-line @typescript-eslint/no-var-requires
const electronBinary = require('electron') as unknown as string
const bridgeEntry = path.join(APP_ROOT, 'out/main/ptyDaemonBridge.js')
const q = (text: string): string => `'${text.replace(/'/g, `'\\''`)}'`
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
const SHOTS = process.env.T691_SHOTS
const LABEL = process.env.T691_LABEL ?? 'after'

type Api = (method: string, route: string, body?: unknown) => Promise<{ status: number; json: any }>

async function controlApi(home: string): Promise<Api> {
    const file = path.join(home, 'control-api.json')
    await expect.poll(() => fs.existsSync(file), { timeout: 15_000 }).toBe(true)
    const discovery = JSON.parse(fs.readFileSync(file, 'utf-8')) as { url: string; token: string }
    return async (method, route, body) => {
        const res = await fetch(discovery.url + route, {
            method,
            headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't691' },
            body: body === undefined ? undefined : JSON.stringify(body)
        })
        const text = await res.text()
        return { status: res.status, json: text ? JSON.parse(text) : null }
    }
}

const storedSessions = (userDataDir: string): any[] => {
    const config = JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8'))
    return (config.workspaces as Array<{ sessions: any[] }>).flatMap((w) => w.sessions ?? [])
}

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.screenshot({ path: path.join(SHOTS, `${name}-${LABEL}.png`) })
}

test.describe('T691 a bot on another Mac in the Bots section', () => {
    const apps: LaunchResult[] = []
    const temps: string[] = []
    const pids: number[] = []
    let box: Sandbox | undefined
    const temp = (prefix: string): string => {
        const made = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
        temps.push(made)
        return made
    }

    test.afterEach(async () => {
        for (const ctx of apps.splice(0)) await closeApp(ctx).catch(() => undefined)
        for (const pid of pids.splice(0)) {
            try {
                process.kill(pid, 'SIGKILL')
            } catch { /* gone */ }
        }
        if (box) fs.rmSync(box.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
        box = undefined
        for (const made of temps.splice(0)) fs.rmSync(made, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    })

    test('the row with its host, a press opens it there and shows its session here in Chat; drawn once in the folders', async () => {
        test.setTimeout(300_000)
        box = sandbox({ tmux: false, apiForward: true })
        const miniApiHome = path.join(box.home, '.climanager')
        const fake = fakeAgentShell(temp('climanager-t691-fake-'))
        // the bot's agent on the «Mini»: registers as Claude Code does (sessions/<pid>.json) and writes its transcript
        const conversation = '6a91c0de-0b07-4e1b-9c3a-2f6d1e0c7a91'
        const agent = path.join(box.home, 'event-agent.sh')
        fs.writeFileSync(agent, [
            '#!/bin/sh',
            `ID=${conversation}`,
            'P="$HOME/.claude/projects/-h-event"; mkdir -p "$P" "$HOME/.claude/sessions"',
            'printf \'{"pid":%s,"sessionId":"%s"}\' $$ "$ID" > "$HOME/.claude/sessions/$$.json"',
            `exec ${q(process.execPath)} ${q(path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs'))} --transcript "$P/$ID.jsonl"`,
            ''
        ].join('\n'), { mode: 0o755 })

        const mini = await launchAppWithWorkspaces([{ id: 'ws-mini', path: temp('climanager-t691-mini-ws-'), name: 'Mini work', sessions: [{ id: 'mini-seed', name: 'Mini seed' }] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { ...fake.env, HOME: box.home, CLIMANAGER_HOME: miniApiHome, CLIMANAGER_TEST_PTY_DAEMON: '1' },
            config: { sessionsFromOtherMacs: { enabled: true } }
        })
        apps.push(mini)
        const pidFile = path.join(mini.userDataDir, 'pty-daemon', 'daemon.pid')
        await expect.poll(() => fs.existsSync(pidFile), { timeout: 15_000 }).toBe(true)
        pids.push(Number(fs.readFileSync(pidFile, 'utf8').split('\n')[0]))
        const miniCall = await controlApi(miniApiHome)
        await expectFakeAgents(miniCall, 'mini-seed', fake.bin)
        const made = await miniCall('POST', '/v1/bots', { name: 'event', command: agent })
        expect(made.status, JSON.stringify(made.json)).toBe(201)

        const macApi = temp('climanager-t691-mac-api-')
        const bridge = `HOME=${q(box.home)} ELECTRON_RUN_AS_NODE=1 exec ${q(electronBinary)} ${q(bridgeEntry)} --user-data ${q(mini.userDataDir)}`
        const mac = await launchAppWithWorkspaces([{ id: 'ws-mac', path: temp('climanager-t691-mac-ws-'), name: 'MacBook work', sessions: [{ id: 'mac-own', name: 'MacBook own' }] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: {
                HOME: temp('climanager-t691-mac-home-'),
                CLIMANAGER_HOME: macApi,
                CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh'),
                CLIMANAGER_TEST_REMOTE_BRIDGE: bridge,
                CLIMANAGER_TEST_FOREIGN_SESSIONS_MS: '500'
            },
            config: { remoteHosts: [{ id: 'h-mini', name: 'Mini', target: 'fakehost', enabled: true, runsCliManager: true, createdAt: 1 }] }
        })
        apps.push(mac)
        const { page } = mac
        await resizeMainWindow(mac.app, 1280, 800)
        const macCall = await controlApi(macApi)
        await chooseSidebarView(page, 'folders')

        if (process.env.T691_BEFORE) {
            // the person's case on a build without this change: the bot awake there, its session a plain row here
            expect((await miniCall('POST', '/v1/bots/event/open')).status).toBe(200)
            await expect.poll(() => storedSessions(mac.userDataDir).some((s) => s.remote?.hostOwned && s.name === 'event'), { timeout: 30_000 }).toBe(true)
            await sleep(2_000)
            await shot(page, 'folders-1280')
            await chooseSidebarView(page, 'list')
            await shot(page, 'list-1280')
            await chooseSidebarView(page, 'folders')
            await resizeMainWindow(mac.app, 390, 844)
            await sleep(800)
            await shot(page, 'folders-390')
            return
        }

        // ① the Mini's bot is a row of this Mac's Bots section, with the Mini's mark; asleep there
        const row = page.locator('[data-sidebar-remote-bot="h-mini/event"]')
        await expect(row).toHaveCount(1, { timeout: 30_000 })
        await expect(row).toHaveAttribute('data-state', 'asleep')
        await expect(row.locator('[data-session-host="fakehost"]')).toHaveCount(1)
        await expect(row.locator('[data-sidebar-bot-name]')).toHaveText('event')
        await shot(page, 'asleep-1280')

        // ② a press opens it on the Mini (its own session there), and this Mac shows that session in Chat
        await row.locator('[data-sidebar-bot-row]').click()
        await expect.poll(async () => (await miniCall('GET', '/v1/bots')).json.bots.find((b: any) => b.name === 'event')?.sessionId ?? null, { timeout: 30_000 }).not.toBeNull()
        const sessionId = (await miniCall('GET', '/v1/bots')).json.bots.find((b: any) => b.name === 'event').sessionId as string
        await expect.poll(() => storedSessions(mac.userDataDir).find((s) => s.id === sessionId)?.remote?.hostOwned ?? false, { timeout: 30_000 }).toBe(true)
        const chat = page.locator(`[data-testid="chat-view"][data-session-id="${sessionId}"]:visible`)
        await expect(chat).toBeVisible({ timeout: 30_000 })
        await expect(row).toHaveAttribute('data-state', 'awake', { timeout: 15_000 })
        await expect(row.locator('[data-sidebar-bot-row]')).toHaveAttribute('data-active', 'true')
        // nothing typed on the Mini by the press: the bot's session is not this Mac's AI session
        expect(storedSessions(mac.userDataDir).find((s) => s.id === sessionId).aiControl).toBeUndefined()

        // ③ drawn once among the folders: the Bots row, not a plain session row too
        await expect(page.locator(`[data-session-item="${sessionId}"]`)).toHaveCount(0)
        // All sessions keeps its row (its session menu is there), with the bot mark
        await chooseSidebarView(page, 'list')
        const listRow = page.locator(`[data-session-item="${sessionId}"]`)
        await expect(listRow).toHaveCount(1)
        await expect(listRow.locator('[data-session-bot="event"]')).toHaveCount(1)
        await expect(page.locator('[data-sidebar-remote-bot="h-mini/event"]')).toHaveCount(1)
        await shot(page, 'list-1280')
        // Go to Folder from that row: the Folders view, the bot's row marked
        await listRow.click({ button: 'right' })
        await page.locator('[data-sidebar-menu="session"]').getByTestId('session-menu-go-to-folder').click()
        await expect(page.locator('[data-testid="sidebar-view-menu"][data-view="folders"]')).toBeVisible()
        await expect(row.locator('[data-sidebar-bot-row]')).toHaveAttribute('data-revealed', 'true', { timeout: 10_000 })
        await expect(page.locator(`[data-session-item="${sessionId}"]`)).toHaveCount(0)

        // ④ its Chat reads the Mini's conversation, and a message goes there
        await expect.poll(() => storedSessions(mac.userDataDir).find((s) => s.id === sessionId)?.remote?.conversation ?? null, { timeout: 30_000 })
            .toEqual({ agent: 'claude', id: conversation })
        const composer = chat.getByTestId('chat-composer')
        await composer.fill('hello event from the MacBook')
        await composer.press('Enter')
        const miniTail = async (): Promise<string> => (await miniCall('GET', `/v1/sessions/${sessionId}/output?mode=tail`)).json?.lines?.join('\n') ?? ''
        await expect.poll(miniTail, { timeout: 20_000 }).toContain('ANSWER[1]')
        await expect(chat.locator('[data-testid="chat-answer"]', { hasText: 'Echo:' }).first()).toBeVisible({ timeout: 30_000 })
        await shot(page, 'folders-1280')

        // the bot preamble a new conversation owes on the Mini: the first message from here goes through the Mini's wake,
        // so its BotService puts the preamble in front, takes the mark and keeps the conversation as the bot's last
        const transcript = path.join(box.home, '.claude', 'projects', '-h-event', `${conversation}.jsonl`)
        const firstUserText = (): string => {
            const firstUser = fs.readFileSync(transcript, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
                .find((entry) => entry.type === 'user')
            return JSON.stringify(firstUser?.message?.content ?? '')
        }
        expect(firstUserText()).toContain('hello event from the MacBook')
        expect(firstUserText(), 'the preamble went in front of the first message').toContain('You are event')
        await expect.poll(() => storedSessions(mini.userDataDir).find((s) => s.id === sessionId)?.botPreamble ?? null, { timeout: 10_000 }).toBeNull()
        const sessionJson = path.join(miniApiHome, 'bots', 'event', '.climanager', 'session.json')
        await expect.poll(() => fs.existsSync(sessionJson), { timeout: 30_000, message: 'the Mini keeps the conversation as the bot\'s last' }).toBe(true)
        expect(JSON.parse(fs.readFileSync(sessionJson, 'utf8')).conversationId).toBe(conversation)
        // the Chat here shows the words, the preamble folded away as on the Mini
        await expect(chat.getByText('Sent with the bot preamble').first()).toBeVisible({ timeout: 15_000 })
        // the second message is typed here, plainly — nothing owed any more
        await composer.fill('second from the MacBook')
        await composer.press('Enter')
        await expect.poll(miniTail, { timeout: 20_000 }).toContain('ANSWER[2]: second from the MacBook')

        // ⑤ closed here (let go), the row still says it is awake there; a press shows it again
        expect((await macCall('DELETE', `/v1/sessions/${sessionId}`)).status).toBe(200)
        await expect.poll(() => storedSessions(mac.userDataDir).some((s) => s.id === sessionId), { timeout: 10_000 }).toBe(false)
        await expect(row).toHaveAttribute('data-state', 'elsewhere', { timeout: 15_000 })
        await sleep(1_500)
        expect(storedSessions(mac.userDataDir).some((s) => s.id === sessionId)).toBe(false)
        await row.locator('[data-sidebar-bot-row]').click()
        await expect(page.locator(`[data-testid="chat-view"][data-session-id="${sessionId}"]:visible`)).toBeVisible({ timeout: 30_000 })
        await expect(row).toHaveAttribute('data-state', 'awake', { timeout: 15_000 })

        // with the section off, no bot list is requested
        expect((await macCall('PATCH', '/v1/settings', { showBots: false })).status).toBe(200)
        await expect(page.locator('[data-sidebar-bots]')).toHaveCount(0)
        await sleep(1_000)
        const botReads = (): number => fs.readFileSync(box!.log, 'utf8').split('\n').filter((line) => line === 'api GET /v1/bots').length
        const before = botReads()
        await sleep(6_000)
        expect(botReads(), 'no bot list request while the Bots section is off').toBe(before)
        expect((await macCall('PATCH', '/v1/settings', { showBots: true })).status).toBe(200)
        await expect(row).toHaveCount(1, { timeout: 15_000 })
        await expect.poll(botReads, { timeout: 15_000 }).toBeGreaterThan(before)
        // the window is not in front (a test window never has the focus): one read as the section came up, none after
        const afterComeback = botReads()
        await sleep(12_000)
        expect(botReads(), 'no bot list request every few seconds while the window is away').toBe(afterComeback)

        // ⑥ a session here related under the bot's session follows the bot (decision 0027, 2026-12-20): the bot's session
        // ends on the Mini, the pair is kept for the bot while it sleeps, and comes back under its next session
        const macPairs = (): string[] => ((JSON.parse(fs.readFileSync(path.join(mac.userDataDir, 'config.json'), 'utf8')).sessionRelations ?? []) as any[])
            .filter((r) => !r.dismissed).map((r) => `${r.from}>${r.to}`)
        const parkedHere = (): string[] => (JSON.parse(fs.readFileSync(path.join(mac.userDataDir, 'config.json'), 'utf8')).botSessionRelations?.parked?.['h-mini/event'] ?? []).map((p: any) => p.to)
        expect((await macCall('POST', `/v1/sessions/${sessionId}/relations`, { child: 'mac-own' })).status).toBe(201)
        expect((await miniCall('DELETE', `/v1/sessions/${sessionId}`)).status).toBe(200)
        await expect.poll(() => storedSessions(mac.userDataDir).some((s) => s.id === sessionId), { timeout: 20_000 }).toBe(false)
        await expect.poll(macPairs, { timeout: 5_000 }).toEqual([])
        await expect.poll(parkedHere, { timeout: 5_000 }).toEqual(['mac-own'])
        await row.locator('[data-sidebar-bot-row]').click()
        const botSessionThere = async (): Promise<string> => (await miniCall('GET', '/v1/bots')).json.bots.find((b: any) => b.name === 'event')?.sessionId ?? ''
        await expect.poll(async () => { const id = await botSessionThere(); return id !== '' && id !== sessionId }, { timeout: 30_000 }).toBe(true)
        const nextId = await botSessionThere()
        await expect.poll(() => storedSessions(mac.userDataDir).some((s) => s.id === nextId), { timeout: 30_000 }).toBe(true)
        await expect.poll(macPairs, { timeout: 15_000 }).toEqual([`${nextId}>mac-own`])
        // the app writes the pair and then the emptied kept list — two writes this test may read between
        await expect.poll(parkedHere, { timeout: 5_000 }).toEqual([])

        // the narrow window: the row and its host mark stay readable
        await resizeMainWindow(mac.app, 390, 844)
        await sleep(500)
        const nameBox = await row.locator('[data-sidebar-bot-name]').boundingBox()
        expect(nameBox?.width ?? 0).toBeGreaterThan(20)
        await shot(page, 'folders-390')
    })
})
