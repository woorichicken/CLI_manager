import { test, expect, Page, _electron as electron, type ElectronApplication } from '@playwright/test'
import { execFileSync, spawn } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, LaunchResult, chooseSidebarView, REPO_ROOT } from './helpers'
import { sandbox, type Sandbox } from './fixtures/fake-ssh-host'
import { remoteTmuxSessionName, shQuote as shQuoteArg } from '../../src/shared/remoteSession'

/**
 * T237 — remote sessions in the app (decision 0018).
 *
 * Fake host (always): `CLIMANAGER_TEST_SSH` points the app at a fake ssh that runs the remote side
 * here (fixtures/fake-ssh-host.ts). The New session dialog's «Where» lists the ssh config's hosts;
 * a session made there is stored with its target, marked with the host in the sidebar and its tab,
 * and its terminal shows what the "host" printed. The Control API opens one with `host`, refuses a
 * bad host before making anything, reports `remote`, and closing it stops its tmux session there.
 *
 * Real host (opt-in): `REAL_REMOTE_HOST=<ssh alias>` opens a plain shell on that machine through the
 * real ssh, checks the hostname it prints, that its tmux session exists on our socket, that it
 * survives the app quitting, reattaches on the next start, and is gone after the session is ended.
 * Real Claude (opt-in): with `REAL_REMOTE_CLAUDE=<command on the host>` and `REAL_REMOTE_CLAUDE_CWD=<a folder
 * Claude trusts there>` too, the Mac's Chat finds the host's conversation, sends a prompt and reads the answer.
 * `T237_SHOTS=<dir>` keeps captures.
 */

interface Discovery { url: string; token: string }

const SHOTS = process.env.T237_SHOTS
const REAL_HOST = process.env.REAL_REMOTE_HOST
/** How Claude starts there (a wrapper that supplies its token never typed here), and a folder it already trusts. */
const REAL_CLAUDE = process.env.REAL_REMOTE_CLAUDE
const REAL_CLAUDE_CWD = process.env.REAL_REMOTE_CLAUDE_CWD

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.screenshot({ path: path.join(SHOTS, `${name}.png`) })
}

const storedSession = (userDataDir: string, id: string): any =>
    (JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8')).workspaces as Array<{ sessions: any[] }>)
        .flatMap(w => w.sessions).find(s => s.id === id)

async function controlApi(home: string): Promise<<T = any>(method: string, route: string, body?: unknown) => Promise<{ status: number; json: T }>> {
    const file = path.join(home, 'control-api.json')
    await expect.poll(() => fs.existsSync(file), { timeout: 15_000 }).toBe(true)
    const discovery = JSON.parse(fs.readFileSync(file, 'utf-8')) as Discovery
    return async (method, route, body) => {
        const res = await fetch(discovery.url + route, {
            method,
            headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't237' },
            body: body === undefined ? undefined : JSON.stringify(body)
        })
        const text = await res.text()
        return { status: res.status, json: text ? JSON.parse(text) : null }
    }
}

test.describe('T237 remote sessions', () => {
    let ctx: LaunchResult | undefined
    let relaunched: ElectronApplication | null = null
    const temps: string[] = []
    const cleanups: Array<() => void> = []
    const temp = (prefix: string): string => {
        const made = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
        temps.push(made)
        return made
    }
    test.afterEach(async () => {
        if (ctx) await closeApp(ctx)
        ctx = undefined
        if (relaunched) await relaunched.close().catch(() => undefined)
        relaunched = null
        for (const cleanup of cleanups.splice(0)) cleanup()
        for (const made of temps.splice(0)) fs.rmSync(made, { recursive: true, force: true })
    })

    test('fake host: the dialog\'s Where, the host mark, the terminal on the host, the API, and ending stops tmux there', async () => {
        test.setTimeout(120_000)
        const box: Sandbox = sandbox()
        temps.push(box.root)
        fs.mkdirSync(path.join(box.home, 'proj'))
        // The person's home on this Mac: an ssh config with a pattern and two hosts.
        const macHome = temp('climanager-t237-home-')
        fs.mkdirSync(path.join(macHome, '.ssh'))
        fs.writeFileSync(path.join(macHome, '.ssh', 'config'), 'Host *\n  ServerAliveInterval 30\nHost fakehost other-host\n  HostName 127.0.0.1\n')
        const apiHome = temp('climanager-t237-api-')
        const folder = temp('climanager-t237-ws-')

        ctx = await launchAppWithWorkspaces(
            [{ id: 'ws-t237', name: 'T237 project', path: folder, sessions: [{ id: 's-local', name: 'T237 local' }] }],
            {
                settings: { showHomeWorkspace: false, showSessionStatus: true, controlApi: { enabled: true, port: 0 } },
                env: { HOME: macHome, CLIMANAGER_HOME: apiHome, CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh') },
                // Settings › Remote hosts (decision 0021): Where lists the entries that are on, not the ssh config
                config: { remoteHosts: [
                    { id: 'h-fake', name: 'fakehost', target: 'fakehost', enabled: true, createdAt: 1 },
                    { id: 'h-other', name: 'other-host', target: 'other-host', enabled: true, createdAt: 2 },
                    { id: 'h-off', name: 'Off host', target: 'off-host', enabled: false, createdAt: 3 }
                ] }
            }
        )
        const { page, userDataDir } = ctx
        await chooseSidebarView(page, 'list')

        // The dialog: Where lists This Mac and the hosts that are on (not the one that is off); a host asks for a folder.
        await page.getByTestId('all-sessions-new-session').click()
        const host = page.locator('[data-new-session-host]')
        await expect(host).toBeVisible()
        expect(await host.locator('option').allTextContents()).toEqual(['This Mac', 'fakehost (ssh)', 'other-host (ssh)'])
        await expect(page.locator('[data-new-session-remote-cwd]')).toHaveCount(0)
        await host.selectOption('h-fake')
        await page.locator('[data-new-session-remote-cwd]').fill('~/proj')
        await page.locator('[data-related-new-name]').fill('T237 remote')
        await shot(page, 'dialog')
        await page.locator('[data-related-new-create]').click()
        await expect(page.locator('[data-new-session-dialog]')).toHaveCount(0)

        const remoteId = await page.locator('[data-session-item]', { hasText: 'T237 remote' }).first().getAttribute('data-session-item')
        expect(remoteId).toBeTruthy()
        expect(storedSession(userDataDir, remoteId!)).toMatchObject({ remote: { host: 'fakehost', cwd: '~/proj', hostId: 'h-fake' } })
        expect(storedSession(userDataDir, remoteId!).initialCommand).toBeUndefined()

        // The mark: on its sidebar row and its tab, nowhere on the local session.
        await expect(page.locator(`[data-session-item="${remoteId}"] [data-session-host="fakehost"]`)).toBeVisible()
        await expect(page.locator('[data-session-item="s-local"] [data-session-host]')).toHaveCount(0)
        await expect(page.locator(`[data-session-tab="${remoteId}"] [data-session-host="fakehost"]`)).toBeVisible()

        // The terminal runs on the "host": its shell starts in the host folder, and input goes there.
        const api = await controlApi(apiHome)
        await expect.poll(async () => (await api('GET', `/v1/sessions/${remoteId}`)).json?.remote, { timeout: 10_000 }).toEqual({ host: 'fakehost', cwd: '~/proj', hostId: 'h-fake', claudeAccount: null, runsIn: 'tmux', connection: 'connected' })
        await expect.poll(() => fs.readFileSync(box.log, 'utf8'), { timeout: 15_000 }).toContain(`tmux-arg ${remoteTmuxSessionName(remoteId!)}`)
        const typed = await api('POST', `/v1/sessions/${remoteId}/input`, { text: 'echo "AT-$(pwd)"' })
        expect(typed.status, JSON.stringify(typed.json) + '\n' + JSON.stringify((await api('GET', `/v1/sessions/${remoteId}/output?mode=tail`)).json)).toBe(200)
        await expect.poll(async () => (await api('GET', `/v1/sessions/${remoteId}/output?mode=tail`)).json?.lines?.join('\n') ?? '', { timeout: 10_000 })
            .toContain(`AT-${path.join(box.home, 'proj')}`)
        await shot(page, 'remote-session')

        // The API: a bad host or a folder without a host is refused before anything is made.
        const before = JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8')).workspaces[0].sessions.length
        for (const body of [{ host: '-oProxyCommand=touch /tmp/x' }, { host: 'a b' }, { remoteCwd: '~/proj' }, { host: 'fakehost', remoteCwd: 'a\nb' }]) {
            const refused = await api('POST', '/v1/sessions', { path: folder, ...body })
            expect(refused.status, JSON.stringify(body)).toBe(400)
            expect(refused.json.error.code).toBe('bad_remote')
        }
        expect(JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8')).workspaces[0].sessions.length).toBe(before)

        // Opened by the API with a command: it runs on the host, the response says where.
        const opened = await api('POST', '/v1/sessions', { path: folder, host: 'fakehost', command: 'echo "ANSWER-$((6*7))"', name: 'T237 api remote' })
        expect(opened.status, 'opened (200: into a registered workspace)').toBe(200)
        expect(opened.json.session).toMatchObject({ remote: { host: 'fakehost', cwd: null }, command: 'echo "ANSWER-$((6*7))"' })
        const apiId = opened.json.session.id as string
        await expect.poll(async () => (await api('GET', `/v1/sessions/${apiId}/output?mode=tail`)).json?.lines?.join('\n') ?? '', { timeout: 15_000 }).toContain('ANSWER-42')
        await expect(page.locator(`[data-session-item="${apiId}"] [data-session-host="fakehost"]`)).toBeVisible()

        // Status dots read the screen, and the host's screen passes through this Mac: an agent working
        // and one asking a question on the "host" light the same dots a local one would.
        const agent = `${shQuoteArg(process.execPath)} ${shQuoteArg(path.join(REPO_ROOT, 'scripts/mock-cli/agent-mock.cjs'))} --box`
        const working = (await api('POST', '/v1/sessions', { path: folder, host: 'fakehost', command: `${agent} --work-ms 600000`, name: 'T237 remote working' })).json.session.id as string
        const asking = (await api('POST', '/v1/sessions', { path: folder, host: 'fakehost', command: agent, name: 'T237 remote asking' })).json.session.id as string
        for (const id of [working, asking]) {
            await expect.poll(async () => (await api('GET', `/v1/sessions/${id}/output?mode=screen`)).json?.lines?.join('\n') ?? '', { timeout: 20_000 }).toContain('❯')
        }
        expect((await api('POST', `/v1/sessions/${working}/input`, { text: 'go' })).status).toBe(200)
        expect((await api('POST', `/v1/sessions/${asking}/input`, { text: 'ASK' })).status).toBe(200)
        const dot = (id: string) => page.locator(`[data-session-item="${id}"] [data-session-status]`)
        await expect(dot(working)).toHaveAttribute('data-session-status', 'working', { timeout: 15_000 })
        await expect(dot(asking)).toHaveAttribute('data-session-status', 'waiting', { timeout: 15_000 })
        await shot(page, 'remote-status-dots')

        // Ending it (the API's close) stops its tmux session on the host; the sidebar's Delete does too.
        expect((await api('DELETE', `/v1/sessions/${apiId}`)).status).toBe(200)
        await expect.poll(() => fs.readFileSync(box.log, 'utf8'), { timeout: 10_000 }).toContain(`killed ${remoteTmuxSessionName(apiId)}`)
        // The sidebar's Delete asks in a native box: answer «Terminate» from main.
        await ctx.app.evaluate(({ dialog }) => {
            dialog.showMessageBox = (async () => ({ response: 1, checkboxChecked: false })) as unknown as typeof dialog.showMessageBox
        })
        await page.locator(`[data-session-item="${remoteId}"]`).hover()
        await page.locator(`[data-session-item="${remoteId}"] button[title="Delete session"]`).click()
        await expect.poll(() => fs.readFileSync(box.log, 'utf8'), { timeout: 10_000 }).toContain(`killed ${remoteTmuxSessionName(remoteId!)}`)
        // The local session was never sent to the host.
        expect(fs.readFileSync(box.log, 'utf8')).not.toContain('killed clim-s-local')

        // A first prompt waits for the agent on the host, even when the host is slow to start it
        // (ssh, the login profile, tmux, the agent: silence the local "2 s quiet" rule would take
        // for ready). Typed early, the Enter would answer the trust question — "No, exit".
        const slow = await api('POST', '/v1/sessions', { path: folder, host: 'fakehost', command: `sleep 4; ${agent}`, prompt: 'remote hello', name: 'T237 slow agent' })
        expect(slow.json.promptSent, JSON.stringify(slow.json)).toBe(true)
        await expect.poll(async () => (await api('GET', `/v1/sessions/${slow.json.session.id}/output?mode=tail`)).json?.lines?.join('\n') ?? '', { timeout: 10_000 })
            .toContain('ANSWER[1]: remote hello')
        const trusting = await api('POST', '/v1/sessions', { path: folder, host: 'fakehost', command: `sleep 4; ${agent} --claude-trust`, prompt: 'never typed', name: 'T237 slow trust' })
        expect(trusting.json.promptSent, JSON.stringify(trusting.json)).toBe(false)
        expect(trusting.json.note).toContain('asking a question')
        const trustScreen = (await api('GET', `/v1/sessions/${trusting.json.session.id}/output?mode=tail`)).json?.lines?.join('\n') ?? ''
        expect(trustScreen).toContain('No, exit')
        expect(trustScreen).not.toContain('EXITED')
        expect(trustScreen).not.toContain('never typed')

        // Removing the workspace ends its sessions too: their tmux sessions on the host go with them.
        const inWorkspace = [slow.json.session.id as string, trusting.json.session.id as string, working, asking]
        const removed = await page.evaluate((id) => (window as unknown as { api: { removeWorkspace: (id: string) => Promise<boolean> } }).api.removeWorkspace(id), 'ws-t237')
        expect(removed).toBe(true)
        for (const id of inWorkspace) {
            await expect.poll(() => fs.readFileSync(box.log, 'utf8'), { timeout: 10_000 }).toContain(`killed ${remoteTmuxSessionName(id)}`)
        }
    })

    test('connection: 대기 after a drop and input refused until it is back; a host that never answers is marked failing', async () => {
        test.setTimeout(90_000)
        const box: Sandbox = sandbox()
        temps.push(box.root)
        const apiHome = temp('climanager-t237-api-')
        const folder = temp('climanager-t237-ws-')
        ctx = await launchAppWithWorkspaces(
            [{ id: 'ws-t237c', name: 'T237 conn', path: folder, sessions: [] }],
            {
                settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 } },
                env: { CLIMANAGER_HOME: apiHome, CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh') },
                noTerminals: true
            }
        )
        const { page } = ctx
        await chooseSidebarView(page, 'list')
        const api = await controlApi(apiHome)
        const id = (await api('POST', '/v1/sessions', { path: folder, host: 'fakehost', name: 'T237 conn', focus: true })).json.session.id as string
        const mark = page.locator(`[data-session-item="${id}"] [data-session-host]`)
        const tabMark = page.locator(`[data-session-tab="${id}"] [data-session-host]`)
        await expect(mark).toHaveAttribute('data-remote-state', 'connected', { timeout: 15_000 })
        expect((await api('POST', `/v1/sessions/${id}/input`, { text: 'echo BEFORE-DROP' })).status).toBe(200)

        // review: right after the open, before the launcher is typed into the new terminal (its first half
        // second), that terminal is a shell on this Mac — input sent then is refused, nothing runs here
        const gapFile = path.join(folder, 'GAP-RAN-ON-THIS-MAC')
        const early = (await api('POST', '/v1/sessions', { path: folder, host: 'fakehost', name: 'T237 early' })).json.session.id as string
        const gap = await api('POST', `/v1/sessions/${early}/input`, { text: `touch ${gapFile}` })
        expect(gap.status).toBe(409)
        expect(gap.json.error.code).toBe('remote_disconnected')
        await page.waitForTimeout(1_500)
        expect(fs.existsSync(gapFile)).toBe(false)

        // The connection drops (ssh ends with 255) and the host does not answer yet: 대기.
        fs.writeFileSync(path.join(box.root, 'ssh-hold'), '')
        await api('POST', `/v1/sessions/${id}/input`, { text: 'exit 255' })
        await expect(mark).toHaveAttribute('data-remote-state', 'waiting', { timeout: 15_000 })
        await expect(tabMark).toHaveAttribute('data-remote-state', 'waiting')
        expect(await mark.getAttribute('title')).toContain('reconnecting')
        // quiet, but not at rest: the opener's /wait goes on, and the answer says why
        expect((await api('POST', `/v1/sessions/${id}/wait`, { timeoutMs: 2_500 })).json).toMatchObject({ timedOut: true, session: { state: 'starting', remote: { connection: 'waiting' } } })
        // Nothing typed now may reach this Mac's launcher: text and keys are refused.
        const refused = await api('POST', `/v1/sessions/${id}/input`, { text: 'echo WHILE-WAITING' })
        expect(refused.status).toBe(409)
        expect(refused.json.error.code).toBe('remote_disconnected')
        expect((await api('POST', `/v1/sessions/${id}/input`, { keys: ['Enter'] })).status).toBe(409)
        await shot(page, 'remote-waiting')

        // The host answers again: connected, and input goes there.
        fs.rmSync(path.join(box.root, 'ssh-hold'))
        await expect(mark).toHaveAttribute('data-remote-state', 'connected', { timeout: 15_000 })
        expect((await api('POST', `/v1/sessions/${id}/input`, { text: 'echo AFTER-RECONNECT' })).status).toBe(200)
        await expect.poll(async () => (await api('GET', `/v1/sessions/${id}/output?mode=tail`)).json?.lines?.join('\n') ?? '', { timeout: 10_000 })
            .toContain('AFTER-RECONNECT')
        expect((await api('GET', `/v1/sessions/${id}/output?mode=tail`)).json?.lines?.join('\n') ?? '').not.toMatch(/^WHILE-WAITING/m)

        // ① ② ④ (2026-12-02 study of mosh, VS Code, Orca): the tries come on a ladder (1, 2, 5, 5, 10 … s) and the
        // bar over the terminal says since when and when the next is; Retry now goes at once.
        const infoOf = async (sid: string): Promise<{ state: string; since: number; retryAt?: number; restartedAt?: number } | undefined> =>
            (await page.evaluate(() => window.api.getRemoteSessionStates()))[sid]
        const bar = page.locator('[data-remote-connection-bar]')
        fs.writeFileSync(path.join(box.root, 'fail-hosts'), 'fakehost\n')
        await api('POST', `/v1/sessions/${id}/input`, { text: 'exit 255' })
        await expect(bar).toHaveAttribute('data-remote-connection-bar', 'waiting', { timeout: 15_000 })
        await expect(bar).toContainText('Connection to fakehost lost')
        await expect.poll(async () => ((await infoOf(id))?.retryAt ?? 0) - Date.now(), { timeout: 30_000 }).toBeGreaterThan(3_500)
        await expect(bar).toContainText(/next try in \d+s/)
        await shot(page, 'remote-bar-waiting')
        fs.writeFileSync(path.join(box.root, 'fail-hosts'), '')
        const retried = Date.now()
        await bar.locator('[data-remote-retry-now]').click()
        await expect(mark).toHaveAttribute('data-remote-state', 'connected', { timeout: 5_000 })
        expect(Date.now() - retried).toBeLessThan(3_000)
        await expect(page.locator('[data-remote-connection-bar="waiting"]')).toHaveCount(0)

        // ③ the reconnect found the host's session gone (the fake host's pane ended with `exit 255`): a notice says so
        await expect(page.locator('[data-remote-connection-bar="restarted"]')).toContainText('not running on fakehost any more')
        await shot(page, 'remote-bar-restarted')
        await page.locator('[data-remote-connection-bar="restarted"] button').click()
        await expect(bar).toHaveCount(0)

        // ① a wake after a sleep longer than ssh's keepalive window: the connection that still reads as up is
        // dropped and redialled at once (not after up to 45 s); input is refused in between
        // the terminal's ssh only (the launcher's -t): the Chat's sync ssh runs every 1.5 s on its own
        const sshTries = (): number => (fs.readFileSync(box.log, 'utf8').match(/^ssh-t /gm) ?? []).length
        const before = sshTries()
        await ctx.app.evaluate(() => (globalThis as { __remoteWoke?: (ms: number) => void }).__remoteWoke?.(60_000))
        await expect.poll(sshTries, { timeout: 5_000 }).toBeGreaterThan(before)
        await expect(mark).toHaveAttribute('data-remote-state', 'connected', { timeout: 10_000 })
        // a short sleep leaves a live connection alone
        const afterStale = sshTries()
        await ctx.app.evaluate(() => (globalThis as { __remoteWoke?: (ms: number) => void }).__remoteWoke?.(5_000))
        await page.waitForTimeout(1_500)
        expect(sshTries()).toBe(afterStale)
        expect((await api('POST', `/v1/sessions/${id}/input`, { text: 'echo AFTER-WAKE' })).status).toBe(200)

        // A host ssh never gets through to: failing (red), never 대기, and input is refused.
        fs.writeFileSync(path.join(box.root, 'fail-hosts'), 'deadhost\n')
        const dead = (await api('POST', '/v1/sessions', { path: folder, host: 'deadhost', name: 'T237 dead' })).json.session.id as string
        const deadMark = page.locator(`[data-session-item="${dead}"] [data-session-host]`)
        await expect(deadMark).toHaveAttribute('data-remote-state', 'failing', { timeout: 15_000 })
        expect((await api('POST', `/v1/sessions/${dead}/input`, { text: 'echo x' })).json.error.code).toBe('remote_disconnected')
        expect((await api('GET', `/v1/sessions/${dead}`)).json).toMatchObject({ state: 'starting', remote: { connection: 'failing' } })
        await shot(page, 'remote-failing')
    })

    test('remote Chat: the conversation found on the host, read through a copy here, sent to there; nothing acts on this Mac', async () => {
        test.setTimeout(120_000)
        const box: Sandbox = sandbox()
        temps.push(box.root)
        const apiHome = temp('climanager-t237-api-')
        const folder = temp('climanager-t237-ws-')
        const conversation = '1f4e7ae0-1e7a-4f54-b912-4050c488d8c8'
        // On the "host": a Claude-shaped agent that registers itself as Claude Code does (its pid's
        // sessions/<pid>.json, measured on the Mac mini) and writes its transcript under projects/.
        const agent = path.join(box.home, 'agent.sh')
        fs.writeFileSync(agent, [
            '#!/bin/sh',
            `ID=${conversation}`,
            'P="$HOME/.claude/projects/-h-proj"; mkdir -p "$P" "$HOME/.claude/sessions"',
            'printf \'{"pid":%s,"sessionId":"%s"}\' $$ "$ID" > "$HOME/.claude/sessions/$$.json"',
            `exec ${shQuoteArg(process.execPath)} ${shQuoteArg(path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs'))} --transcript "$P/$ID.jsonl"`,
            ''
        ].join('\n'), { mode: 0o755 })
        ctx = await launchAppWithWorkspaces(
            [{ id: 'ws-t237r', name: 'T237 chat', path: folder, sessions: [] }],
            {
                settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 } },
                env: { CLIMANAGER_HOME: apiHome, CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh') },
                noTerminals: true
            }
        )
        const { page, userDataDir } = ctx
        await chooseSidebarView(page, 'list')
        const api = await controlApi(apiHome)
        const id = (await api('POST', '/v1/sessions', { path: folder, host: 'fakehost', command: agent, name: 'T237 remote chat', focus: true })).json.session.id as string

        // Found on the host and kept on the target — never as cliSessionId (local resume would act here).
        await expect.poll(() => storedSession(userDataDir, id)?.remote?.conversation, { timeout: 20_000 }).toEqual({ agent: 'claude', id: conversation })
        expect(storedSession(userDataDir, id).cliSessionId).toBeUndefined()
        expect(storedSession(userDataDir, id).cliToolName).toBeUndefined()

        await expect(page.getByTestId('view-toggle')).toBeVisible({ timeout: 10_000 })
        await page.getByTestId('view-toggle-chat').click()
        const view = page.locator(`[data-testid="chat-view"][data-session-id="${id}"]:visible`)
        await expect(view).toBeVisible()
        const composer = view.getByTestId('chat-composer')
        await composer.fill('hello remote ~/notes/plan.md')
        await composer.press('Enter')
        await expect.poll(async () => (await api('GET', `/v1/sessions/${id}/output?mode=tail`)).json?.lines?.join('\n') ?? '', { timeout: 15_000 })
            .toContain('ANSWER[1]: hello remote ~/notes/plan.md')
        await expect(view.locator('[data-testid="chat-answer"]', { hasText: 'Echo: hello remote' })).toBeVisible({ timeout: 20_000 })
        // the copy is what the Chat read: the same bytes as the host's file
        const hostFile = path.join(box.home, '.claude', 'projects', '-h-proj', `${conversation}.jsonl`)
        const copyFile = path.join(userDataDir, 'remote-transcripts', `${id}.jsonl`)
        await expect.poll(() => fs.existsSync(copyFile) && fs.readFileSync(copyFile, 'utf8') === fs.readFileSync(hostFile, 'utf8'), { timeout: 10_000 }).toBe(true)
        expect(fs.statSync(copyFile).mode & 0o777).toBe(0o600)

        // Nothing that would act on this Mac: no Reply in thread. The host's paths are links that copy the file from the
        // host first (decision 0026 — T486), never a file of the same name here.
        await view.locator('[data-testid="chat-answer"]').first().hover()
        await expect(view.getByTestId('chat-fork')).toHaveCount(0)
        await expect(view.getByTestId('chat-file-link').first()).toBeVisible()
        await shot(page, 'remote-chat')

        // Ending the session drops the copy.
        expect((await api('DELETE', `/v1/sessions/${id}`)).status).toBe(200)
        await expect.poll(() => fs.existsSync(copyFile), { timeout: 10_000 }).toBe(false)
    })

    test('attach (④): the host\'s running tmux sessions are offered, one already shown is not, ending leaves the person\'s own running', async () => {
        test.setTimeout(90_000)
        const box: Sandbox = sandbox()
        temps.push(box.root)
        const hostEnv = { PATH: `${box.bin}:/usr/bin:/bin`, HOME: box.home }
        const startHost = (args: string[]): number => {
            const child = spawn(path.join(box.bin, 'tmux'), args, { env: hostEnv, stdio: 'ignore', detached: true })
            child.unref()
            cleanups.push(() => { try { process.kill(-child.pid!, 'SIGKILL') } catch { /* gone */ } })
            return child.pid!
        }
        startHost(['new-session', '-d', '-s', 'work', 'sleep 120'])
        startHost(['-L', 'climanager', 'new-session', '-d', '-s', 'clim-0ld0ld00', 'sleep 120'])
        await expect.poll(() => fs.existsSync(path.join(box.home, '.fake-tmux', 'default', 'work')) && fs.existsSync(path.join(box.home, '.fake-tmux', 'climanager', 'clim-0ld0ld00'))).toBe(true)
        const macHome = temp('climanager-t237-home-')
        fs.mkdirSync(path.join(macHome, '.ssh'))
        fs.writeFileSync(path.join(macHome, '.ssh', 'config'), 'Host fakehost\n  HostName 127.0.0.1\n')
        const apiHome = temp('climanager-t237-api-')
        const folder = temp('climanager-t237-ws-')
        ctx = await launchAppWithWorkspaces(
            [{ id: 'ws-t237a', name: 'T237 attach', path: folder, sessions: [] }],
            {
                settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 } },
                env: { HOME: macHome, CLIMANAGER_HOME: apiHome, CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh') },
                config: { remoteHosts: [{ id: 'h-fake', name: 'fakehost', target: 'fakehost', enabled: true, createdAt: 1 }] },
                noTerminals: true
            }
        )
        const { page, userDataDir } = ctx
        await chooseSidebarView(page, 'list')
        const api = await controlApi(apiHome)

        const openDialog = async (): Promise<void> => {
            await page.getByTestId('all-sessions-new-session').click()
            await page.locator('[data-new-session-host]').selectOption('h-fake')
            await expect(page.locator('[data-new-session-attach]')).toHaveAttribute('data-state', 'ready', { timeout: 15_000 })
        }
        await openDialog()
        const options = await page.locator('[data-new-session-attach] option').allTextContents()
        expect(options).toEqual(['New session', 'Attach: clim-0ld0ld00 (left by CLI Manager)', 'Attach: work (your tmux)'])
        await page.locator('[data-new-session-attach]').selectOption('default:work')
        // nothing of ours runs there: no folder, no template
        await expect(page.locator('[data-new-session-remote-cwd]')).toHaveCount(0)
        await expect(page.locator('[data-related-new-template]')).toHaveCount(0)
        await shot(page, 'attach-dialog')
        await page.locator('[data-related-new-create]').click()
        await expect(page.locator('[data-new-session-dialog]')).toHaveCount(0)

        const id = await page.locator('[data-session-item]', { hasText: 'work' }).first().getAttribute('data-session-item')
        expect(storedSession(userDataDir, id!)).toMatchObject({ name: 'work', remote: { host: 'fakehost', tmux: { socket: 'default', name: 'work' } } })
        await expect.poll(async () => (await api('GET', `/v1/sessions/${id}/output?mode=tail`)).json?.lines?.join('\n') ?? '', { timeout: 15_000 })
            .toContain('ATTACHED work on default')
        expect(fs.readFileSync(box.log, 'utf8')).not.toContain('tmux-arg set-option')

        // shown now: no longer offered (two windows would fight over its size)
        await openDialog()
        expect(await page.locator('[data-new-session-attach] option').allTextContents()).toEqual(['New session', 'Attach: clim-0ld0ld00 (left by CLI Manager)'])
        await page.keyboard.press('Escape')

        // Ended here: the person's own tmux session keeps running there.
        expect((await api('DELETE', `/v1/sessions/${id}`)).status).toBe(200)
        await new Promise((r) => setTimeout(r, 1_500))
        expect(fs.readFileSync(box.log, 'utf8')).not.toContain('killed work')
        const workPid = Number(fs.readFileSync(path.join(box.home, '.fake-tmux', 'default', 'work'), 'utf8'))
        expect(() => process.kill(workPid, 0)).not.toThrow()
    })

    test('real host (REAL_REMOTE_HOST): a shell there, its tmux session survives a restart and goes when the session ends', async () => {
        test.skip(!REAL_HOST, 'set REAL_REMOTE_HOST=<ssh alias> to run against a real machine')
        test.setTimeout(180_000)
        const host = REAL_HOST!
        const ssh = (command: string): string => {
            try {
                return execFileSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', host, `exec "$SHELL" -lc ${JSON.stringify(command)}`], { encoding: 'utf8' })
            } catch (error) {
                return String((error as { stdout?: string }).stdout ?? '')
            }
        }
        const remoteHostname = ssh('hostname').trim()
        expect(remoteHostname, 'ssh to the host works without a password').not.toBe('')
        expect(remoteHostname).not.toBe(os.hostname())

        const apiHome = temp('climanager-t237-real-api-')
        const folder = temp('climanager-t237-real-ws-')
        ctx = await launchAppWithWorkspaces(
            [{ id: 'ws-t237r', name: 'T237 real', path: folder, sessions: [] }],
            { settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 } }, env: { CLIMANAGER_HOME: apiHome }, noTerminals: true }
        )
        let api = await controlApi(apiHome)
        const opened = await api('POST', '/v1/sessions', { path: folder, host, name: 'T237 real host', focus: true })
        expect(opened.status, 'opened (200: into a registered workspace)').toBe(200)
        const id = opened.json.session.id as string
        const tmuxName = remoteTmuxSessionName(id)
        // A failure below must not leave a shell running on the host.
        cleanups.push(() => { ssh(`tmux -L climanager kill-session -t ${tmuxName} 2>/dev/null`) })
        await expect.poll(() => ssh('tmux -L climanager ls 2>/dev/null'), { timeout: 30_000 }).toContain(tmuxName)
        // ① the real host reports the connection
        await expect(ctx.page.locator(`[data-session-item="${id}"] [data-session-host]`)).toHaveAttribute('data-remote-state', 'connected', { timeout: 20_000 })
        // ④ an orphan on our socket is offered; this session's own is not (it is shown already)
        ssh('tmux -L climanager new-session -d -s clim-t237orph "sleep 120"')
        cleanups.push(() => { ssh('tmux -L climanager kill-session -t clim-t237orph 2>/dev/null') })
        const listed = await ctx.page.evaluate((h) => window.api.listRemoteTmuxSessions(h), host)
        expect(listed.error).toBeUndefined()
        expect(listed.sessions.map((entry) => `${entry.socket}:${entry.name}`)).toContain('climanager:clim-t237orph')
        expect(listed.sessions.map((entry) => entry.name)).not.toContain(tmuxName)

        await expect.poll(async () => (await api('POST', `/v1/sessions/${id}/input`, { text: 'echo "CLIM-ON-$(hostname)"' })).status, { timeout: 20_000 }).toBe(200)
        await expect.poll(async () => (await api('GET', `/v1/sessions/${id}/output?mode=screen`)).json?.lines?.join('\n') ?? '', { timeout: 20_000 })
            .toContain(`CLIM-ON-${remoteHostname}`)
        await shot(ctx!.page, 'real-host')

        // ① a wake after a long sleep, against the real ssh: it is ended by the pid the launcher wrote (not by name)
        // and redials at once into the same tmux session — a shell variable set before is still there
        await api('POST', `/v1/sessions/${id}/input`, { text: 'CLIM_STALE=kept-across-wake' })
        const sshPidFile = path.join(apiHome, 'remote', `${id}.sh.ssh`)
        const firstSsh = fs.readFileSync(sshPidFile, 'utf8').trim()
        expect(firstSsh).toMatch(/^\d+$/)
        await ctx.app.evaluate(() => (globalThis as { __remoteWoke?: (ms: number) => void }).__remoteWoke?.(60_000))
        await expect.poll(() => (fs.existsSync(sshPidFile) ? fs.readFileSync(sshPidFile, 'utf8').trim() : ''), { timeout: 15_000 })
            .toMatch(new RegExp(`^(?!${firstSsh}$)\\d+$`))
        await expect(ctx.page.locator(`[data-session-item="${id}"] [data-session-host]`)).toHaveAttribute('data-remote-state', 'connected', { timeout: 20_000 })
        await expect.poll(async () => (await api('POST', `/v1/sessions/${id}/input`, { text: 'echo "WOKE-$CLIM_STALE"' })).status, { timeout: 20_000 }).toBe(200)
        await expect.poll(async () => (await api('GET', `/v1/sessions/${id}/output?mode=screen`)).json?.lines?.join('\n') ?? '', { timeout: 20_000 })
            .toContain('WOKE-kept-across-wake')

        // Quit the app: the tmux session stays. Start it again: the same session reattaches (a marker
        // file written before the quit is still listed by the same shell).
        await api('POST', `/v1/sessions/${id}/input`, { text: 'CLIM_MARK=kept-across-restart' })
        const userDataDir = ctx.userDataDir
        temps.push(userDataDir)
        // Quit without the «keep running / terminate» box: main's quit path would ask. A kill is what a crash
        // or a forced quit does, and the remote side must not care how the app went away.
        const proc = ctx.app.process()
        const exited = new Promise((resolve) => proc.once('exit', resolve))
        proc.kill('SIGKILL')
        await exited
        ctx = undefined
        await expect.poll(() => ssh('tmux -L climanager ls 2>/dev/null'), { timeout: 10_000 }).toContain(tmuxName)
        fs.rmSync(path.join(apiHome, 'control-api.json'), { force: true })
        relaunched = await electron.launch({
            args: [path.join(REPO_ROOT, 'out/main/index.js')],
            env: { ...process.env, CLIMANGER_TEST_USERDATA: userDataDir, CLIMANGER_TERM_DEBUG: '1', CLIMANGER_TEST_HEADLESS: '1', CLIMANAGER_HOME: apiHome } as Record<string, string>
        })
        await relaunched.firstWindow()
        api = await controlApi(apiHome)
        // The new terminal types the launcher half a second after it starts; type only once it has
        // reattached (a client on the tmux session again), or the text lands in this Mac's shell first.
        await expect.poll(() => ssh(`tmux -L climanager list-clients -t ${tmuxName} 2>/dev/null`).trim(), { timeout: 30_000 }).not.toBe('')
        await expect.poll(async () => (await api('POST', `/v1/sessions/${id}/input`, { text: 'echo "MARK-$CLIM_MARK"' })).status, { timeout: 30_000 }).toBe(200)
        await expect.poll(async () => (await api('GET', `/v1/sessions/${id}/output?mode=screen`)).json?.lines?.join('\n') ?? '', { timeout: 20_000 })
            .toContain('MARK-kept-across-restart')

        expect((await api('DELETE', `/v1/sessions/${id}`)).status).toBe(200)
        await expect.poll(() => ssh('tmux -L climanager ls 2>/dev/null'), { timeout: 20_000 }).not.toContain(tmuxName)
    })

    test('real Claude on the host (REAL_REMOTE_CLAUDE): the Chat on this Mac finds its conversation, sends, reads the answer', async () => {
        test.skip(!REAL_HOST || !REAL_CLAUDE || !REAL_CLAUDE_CWD, 'set REAL_REMOTE_HOST, REAL_REMOTE_CLAUDE and REAL_REMOTE_CLAUDE_CWD')
        test.setTimeout(240_000)
        const host = REAL_HOST!
        const ssh = (command: string): string => {
            try {
                return execFileSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', host, `exec "$SHELL" -lc ${JSON.stringify(command)}`], { encoding: 'utf8' })
            } catch (error) {
                return String((error as { stdout?: string }).stdout ?? '')
            }
        }
        const apiHome = temp('climanager-t237-claude-api-')
        const folder = temp('climanager-t237-claude-ws-')
        ctx = await launchAppWithWorkspaces(
            [{ id: 'ws-t237c', name: 'T237 claude', path: folder, sessions: [] }],
            { settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 } }, env: { CLIMANAGER_HOME: apiHome }, noTerminals: true }
        )
        const { page, userDataDir } = ctx
        await chooseSidebarView(page, 'list')
        const api = await controlApi(apiHome)
        const opened = await api('POST', '/v1/sessions', { path: folder, host, remoteCwd: REAL_CLAUDE_CWD, command: REAL_CLAUDE, name: 'T237 real claude', focus: true })
        const id = opened.json.session.id as string
        const tmuxName = remoteTmuxSessionName(id)
        cleanups.push(() => { ssh(`tmux -L climanager kill-session -t ${tmuxName} 2>/dev/null`) })
        await expect(page.locator(`[data-session-item="${id}"] [data-session-host]`)).toHaveAttribute('data-remote-state', 'connected', { timeout: 30_000 })

        // Claude registers its session when it starts: the app finds it on the host.
        await expect.poll(() => storedSession(userDataDir, id)?.remote?.conversation?.id ?? '', { timeout: 60_000 }).toMatch(/^[0-9a-f-]{36}$/)
        await expect(page.getByTestId('view-toggle')).toBeVisible({ timeout: 10_000 })
        await page.getByTestId('view-toggle-chat').click()
        const view = page.locator(`[data-testid="chat-view"][data-session-id="${id}"]:visible`)
        const composer = view.getByTestId('chat-composer')
        await composer.fill('Reply with the single word PONG and nothing else.')
        await composer.press('Enter')
        await expect(view.locator('[data-testid="chat-answer"]', { hasText: 'PONG' })).toBeVisible({ timeout: 120_000 })
        await shot(page, 'real-remote-chat')

        expect((await api('DELETE', `/v1/sessions/${id}`)).status).toBe(200)
        await expect.poll(() => ssh('tmux -L climanager ls 2>/dev/null'), { timeout: 20_000 }).not.toContain(tmuxName)
    })
})
