import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { sandbox } from './fixtures/fake-ssh-host'
import { launchAppWithWorkspaces, closeApp, resizeMainWindow, type LaunchResult, APP_ROOT, REPO_ROOT } from './helpers'

/**
 * T861 — a session that runs on the Mini, read on the MacBook: a message another session of the Mini sent says so
 * there too. «Agents» is offered and hides it with its answer, and «Mine» leaves only what the person sent. Two real
 * apps as T481; the agent is chat-mock under the name `claude`. T861_SHOTS · T861_LABEL save captures before the
 * checks; T861_BEFORE=1 only takes them (the old build).
 */

// eslint-disable-next-line @typescript-eslint/no-var-requires
const electronBinary = require('electron') as unknown as string
const bridgeEntry = path.join(APP_ROOT, 'out/main/ptyDaemonBridge.js')
const q = (text: string): string => `'${text.replace(/'/g, `'\\''`)}'`
const CONVERSATION = '86186186-0000-0000-0000-000000000001'
const FROM_LEAD = '[이벤트 팀장] 검수가 끝나면 알려 줘'
const FROM_PERSON = '새 기능이 어떤 거야?'

type Api = (method: string, route: string, body?: unknown, headers?: Record<string, string>) => Promise<{ status: number; json: any }>
async function controlApi(home: string): Promise<Api> {
    const file = path.join(home, 'control-api.json')
    await expect.poll(() => fs.existsSync(file), { timeout: 15_000 }).toBe(true)
    const { url, token } = JSON.parse(fs.readFileSync(file, 'utf8')) as { url: string; token: string }
    return async (method, route, body, headers) => {
        const res = await fetch(url + route, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't861', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) })
        const text = await res.text()
        return { status: res.status, json: text ? JSON.parse(text) : null }
    }
}

test('T861 the MacBook knows which messages in a session of the Mini another session sent', async () => {
    test.setTimeout(180_000)
    const apps: LaunchResult[] = []
    const temps: string[] = []
    let daemonPid = 0
    const temp = (prefix: string): string => {
        const made = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
        temps.push(made)
        return made
    }
    try {
        const box = sandbox({ tmux: false, apiForward: true })
        temps.push(box.root)
        const agent = path.join(box.home, 'claude')
        fs.writeFileSync(agent, `#!/bin/sh
P="$HOME/.claude/projects/-h"; mkdir -p "$P" "$HOME/.claude/sessions"
printf '{"pid":%s,"sessionId":"%s","kind":"interactive","entrypoint":"cli"}' $$ ${CONVERSATION} > "$HOME/.claude/sessions/$$.json"
exec ${q(process.execPath)} ${q(path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs'))} --transcript "$P/${CONVERSATION}.jsonl"
`, { mode: 0o755 })
        const miniApi = path.join(box.home, '.climanager')
        const mini = await launchAppWithWorkspaces([{ id: 'ws-mini', path: temp('climanager-t861-mini-'), name: 'Mini work', sessions: [{ id: 'mini-lead', name: '이벤트 팀장' }] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { HOME: box.home, CLIMANAGER_HOME: miniApi, CLIMANAGER_TEST_PTY_DAEMON: '1', CLIMANAGER_TEST_FOREIGN_SESSIONS_MS: '500' },
            config: { sessionsFromOtherMacs: { enabled: true } }
        })
        apps.push(mini)
        const pidFile = path.join(mini.userDataDir, 'pty-daemon', 'daemon.pid')
        await expect.poll(() => fs.existsSync(pidFile), { timeout: 15_000 }).toBe(true)
        daemonPid = Number(fs.readFileSync(pidFile, 'utf8').split('\n')[0])
        const miniCall = await controlApi(miniApi)
        const opened = await miniCall('POST', '/v1/sessions', { workspaceId: 'ws-mini', name: '피드백 정리', command: agent })
        expect(opened.status, JSON.stringify(opened.json)).toBe(200)
        const id = opened.json.session.id as string

        const mac = await launchAppWithWorkspaces([{ id: 'ws-mac', path: temp('climanager-t861-mac-'), name: 'MacBook work', sessions: [{ id: 'mac-own', name: 'MacBook own' }] }], {
            env: {
                HOME: temp('climanager-t861-home-'), CLIMANAGER_HOME: temp('climanager-t861-api-'), CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh'), CLIMANAGER_TEST_FOREIGN_SESSIONS_MS: '500',
                CLIMANAGER_TEST_REMOTE_BRIDGE: `HOME=${q(box.home)} ELECTRON_RUN_AS_NODE=1 exec ${q(electronBinary)} ${q(bridgeEntry)} --user-data ${q(mini.userDataDir)}`
            },
            config: { remoteHosts: [{ id: 'h-mini', name: 'Mini', target: 'mini-host', enabled: true, runsCliManager: true, createdAt: 1 }] }
        })
        apps.push(mac)
        const { page } = mac
        await resizeMainWindow(mac.app, 1200, 800)
        await page.locator(`[data-session-item="${id}"]`).first().click({ timeout: 30_000 })
        await page.getByTestId('view-toggle-chat').click({ timeout: 30_000 })
        const chat = page.locator(`[data-testid="chat-view"][data-session-id="${id}"]:visible`)
        const turns = chat.getByTestId('chat-turn')

        // the person asks here, on the MacBook; a session of the Mini writes to it there
        await chat.locator('textarea').fill(FROM_PERSON)
        await chat.locator('textarea').press('Enter')
        await expect(turns).toHaveCount(2, { timeout: 30_000 })
        expect((await miniCall('POST', `/v1/sessions/${id}/input`, { text: FROM_LEAD }, { 'X-Caller-Session': 'mini-lead' })).status).toBe(200)
        await expect(turns).toHaveCount(4, { timeout: 30_000 })
        const label = process.env.T861_LABEL ?? 'run'
        const shot = async (name: string): Promise<void> => {
            if (!process.env.T861_SHOTS) return
            await page.mouse.move(700, 300)
            await page.waitForTimeout(500)
            await page.screenshot({ path: path.join(process.env.T861_SHOTS, `${name}-${label}.png`) })
        }
        if (process.env.T861_BEFORE === '1') await page.waitForTimeout(8000)
        else await expect(turns.filter({ hasText: FROM_LEAD }).first()).toContainText('From 이벤트 팀장', { timeout: 20_000 })
        await shot('1-all')
        await chat.getByTestId('chat-only-mine').click()
        await shot('2-mine')
        if (process.env.T861_BEFORE === '1') return
        await expect(turns).toHaveCount(1)
        await expect(turns.first()).toContainText(FROM_PERSON)
        await chat.getByTestId('chat-only-mine').click()
        await expect(turns).toHaveCount(4)
        await chat.getByTestId('chat-hide-agents').click()
        await shot('3-agents-hidden')
        await expect(turns).toHaveCount(2)
        await expect(chat.getByText(FROM_LEAD)).toHaveCount(0)

        const listed = await miniCall('GET', `/v1/sessions/${id}/api-inputs`)
        expect(listed.json.entries).toHaveLength(1)
        expect(listed.json.entries[0]).toMatchObject({ from: 'mini-lead', fromName: '이벤트 팀장' })
        expect(JSON.stringify(listed.json), 'who and when, never the words').not.toContain('검수')
        expect((await miniCall('GET', '/v1/sessions/none/api-inputs')).status).toBe(404)
    } finally {
        for (const ctx of apps.splice(0).reverse()) await closeApp(ctx).catch(() => undefined)
        if (daemonPid) try { process.kill(daemonPid, 'SIGKILL') } catch { /* gone */ }
        for (const made of temps) fs.rmSync(made, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    }
})
