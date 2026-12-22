import { test, expect } from '@playwright/test'
import fs from 'fs'
import http from 'http'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, LaunchResult, REPO_ROOT } from './helpers'

/**
 * T15 — AI Control API, end to end against the built app.
 *
 * An AI opens a session in a folder the app has never seen, runs a template in
 * it, submits prompts, waits for the "agent" to finish and reads the screen —
 * while the session shows up in the sidebar, green, and the user can take it
 * back. The agent is scripts/mock-cli/agent-mock.cjs: a raw-mode TUI with a
 * spinner that says "esc to interrupt", bracketed paste and an approval prompt,
 * which is exactly the surface the API's busy/idle and input logic depends on.
 *
 * Checked at the ends, not in the middle: what reached the program is read
 * from what the program printed (ANSWER[n]: …), the sidebar from the DOM, and
 * persistence from config.json on disk.
 */

const AGENT_WORK_MS = 1500
const TEMPLATE = {
    id: 'tpl-agent-mock',
    name: 'agent-mock',
    icon: 'terminal',
    description: 'Test agent',
    command: `node ${path.join(REPO_ROOT, 'scripts/mock-cli/agent-mock.cjs')} --work-ms ${AGENT_WORK_MS}`
}
const USER_SESSION_ID = 's-user-owned'

interface Discovery {
    url: string
    mcpUrl: string
    token: string
}

interface ApiSession {
    id: string
    name: string
    state: string
    awaitingInput: boolean
    workspaceId: string
    aiControlled: boolean
    controlledBy: string
    screenPartial: boolean
    memo: string
}

test.describe('T15 AI Control API', () => {
    let ctx: LaunchResult
    const tempDirs: string[] = []
    const tempDir = (prefix: string): string => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
        tempDirs.push(dir)
        return dir
    }

    test.afterEach(async () => {
        if (ctx) await closeApp(ctx)
        for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
    })

    test('an AI opens, drives and hands back a session the user can watch', async () => {
        const climanagerHome = tempDir('climanger-t15-home-')
        const userFolder = tempDir('climanger-t15-user-')
        const aiFolder = tempDir('climanger-t15-ai-')

        ctx = await launchAppWithWorkspaces(
            [{ id: 'ws-user', name: 'T15USER', path: userFolder, sessions: [{ id: USER_SESSION_ID, name: 'T15USERSESS' }] }],
            {
                // the header robot is opt-in since fb-1129 ba3e72b1 (the badge assertions below read it)
                settings: { controlApi: { enabled: true, port: 0 }, showAiBadge: true },
                customTemplates: [TEMPLATE],
                env: { CLIMANAGER_HOME: climanagerHome }
            }
        )
        const { page, userDataDir } = ctx

        // --- Discovery file: written, owner-only ---------------------------
        const discoveryPath = path.join(climanagerHome, 'control-api.json')
        await expect.poll(() => fs.existsSync(discoveryPath), { timeout: 15_000 }).toBe(true)
        expect(fs.statSync(discoveryPath).mode & 0o777).toBe(0o600)
        const discovery = JSON.parse(fs.readFileSync(discoveryPath, 'utf-8')) as Discovery
        expect(discovery.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)

        const api = async <T = unknown>(method: string, route: string, body?: unknown, caller?: string): Promise<{ status: number; json: T }> => {
            const res = await fetch(discovery.url + route, {
                method,
                headers: {
                    Authorization: `Bearer ${discovery.token}`,
                    'Content-Type': 'application/json',
                    ...(caller ? { 'X-Caller-Session': caller } : {}),
                    'X-Client-Name': 't15'
                },
                body: body === undefined ? undefined : JSON.stringify(body)
            })
            const text = await res.text()
            return { status: res.status, json: (text ? JSON.parse(text) : null) as T }
        }

        // --- Guards: token, Host, Origin -----------------------------------
        expect((await fetch(discovery.url + '/v1/health')).status).toBe(401)
        expect((await fetch(discovery.url + '/v1/health', { headers: { Authorization: 'Bearer wrong' } })).status).toBe(401)
        expect(await rawStatus(discovery, { host: 'evil.example:80' })).toBe(403)
        expect(await rawStatus(discovery, { origin: 'https://evil.example' })).toBe(403)
        expect((await api('GET', '/v1/health')).status).toBe(200)

        // --- Templates and workspaces are readable -------------------------
        const templates = await api<Array<{ name: string }>>('GET', '/v1/templates')
        expect(templates.json.map(t => t.name)).toContain('agent-mock')

        // --- The user's own session: listed on request, not marked yet -----
        expect((await api<ApiSession[]>('GET', '/v1/sessions')).json).toEqual([])
        const everything = await api<ApiSession[]>('GET', '/v1/sessions?scope=all&query=t15usersess')
        expect(everything.json.map(s => s.id)).toEqual([USER_SESSION_ID])
        expect(everything.json[0].aiControlled).toBe(false)
        expect(everything.json[0].controlledBy).toBe('')
        // Looking it up is not working in it.
        expect((await api<ApiSession>('GET', `/v1/sessions/${USER_SESSION_ID}`)).json.aiControlled).toBe(false)

        // --- Open: new folder + template + first prompt --------------------
        const opened = await api<{ session: ApiSession; createdWorkspace: boolean; terminalStarted: boolean; promptSent: boolean; note?: string }>(
            'POST', '/v1/sessions',
            { path: aiFolder, template: 'agent-mock', name: 'T15AISESS', prompt: 'hello world' }
        )
        expect(opened.status, JSON.stringify(opened.json)).toBe(200)
        expect(opened.json.createdWorkspace).toBe(true)
        expect(opened.json.terminalStarted).toBe(true)
        expect(opened.json.promptSent, opened.json.note).toBe(true)
        expect(opened.json.session.controlledBy).toBe('t15')
        expect(opened.json.session.memo).toBe('')
        const sessionId = opened.json.session.id
        const aiWorkspaceId = opened.json.session.workspaceId

        // Memo: what the user writes in the session's memo pad reaches the API.
        await page.evaluate(
            ([ws, id]) =>
                (window as unknown as { api: { updateSessionMemo: (w: string, s: string, m: string) => Promise<boolean> } })
                    .api.updateSessionMemo(ws, id, 'T15MEMO keep the tests green'),
            [aiWorkspaceId, sessionId]
        )
        const withMemo = await api<ApiSession>('GET', `/v1/sessions/${sessionId}`)
        expect(withMemo.json.memo).toBe('T15MEMO keep the tests green')

        // Sidebar: the session exists, in green, under the new workspace.
        await page.getByText(path.basename(aiFolder)).first().waitFor({ timeout: 15_000 })
        const aiRow = page.locator(`[data-session-item="${sessionId}"]`)
        await aiRow.waitFor({ timeout: 15_000 })
        await expect(aiRow).toContainText('T15AISESS')
        await expect(aiRow).toHaveClass(/emerald/)
        await expect(page.locator(`[data-session-item="${USER_SESSION_ID}"]`)).not.toHaveClass(/emerald/)

        // Persisted: the flag survives a restart.
        const stored = JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8'))
        const storedSession = stored.workspaces.flatMap((w: { sessions: Array<{ id: string; aiControl?: { client: string } }> }) => w.sessions)
            .find((s: { id: string }) => s.id === sessionId)
        expect(storedSession?.aiControl?.client).toBe('t15')

        // --- Wait: settles only after the agent finished -------------------
        const first = await api<{ lines: string[]; timedOut: boolean; session: ApiSession }>(
            'POST', `/v1/sessions/${sessionId}/wait`, { timeoutMs: 30_000 }
        )
        expect(first.json.timedOut).toBe(false)
        expect(first.json.session.state).toBe('idle')
        expect(first.json.lines.join('\n')).toContain('ANSWER[1]: hello world')

        // --- Busy is visible while the agent works -------------------------
        await api('POST', `/v1/sessions/${sessionId}/input`, { text: 'second prompt' })
        await expect.poll(
            async () => (await api<ApiSession>('GET', `/v1/sessions/${sessionId}`)).json.state,
            { timeout: 5_000, intervals: [100] }
        ).toBe('busy')
        const second = await api<{ lines: string[]; timedOut: boolean }>('POST', `/v1/sessions/${sessionId}/wait`, { timeoutMs: 30_000 })
        expect(second.json.timedOut).toBe(false)
        const secondScreen = second.json.lines.join('\n')
        expect(secondScreen).toContain('ANSWER[2]: second prompt')
        expect(secondScreen).not.toContain('esc to interrupt')

        // --- Multi-line text arrives as ONE prompt (bracketed paste) -------
        await api('POST', `/v1/sessions/${sessionId}/input`, { text: 'line one\nline two\nline three' })
        const paste = await api<{ lines: string[] }>('POST', `/v1/sessions/${sessionId}/wait`, { timeoutMs: 30_000 })
        expect(paste.json.lines.join('\n')).toContain('ANSWER[3]: lines=3')
        expect(paste.json.lines.join('\n')).not.toContain('ANSWER[4]')

        // --- A question is reported, and answered with a key ---------------
        await api('POST', `/v1/sessions/${sessionId}/input`, { text: 'ASK' })
        const asked = await api<{ session: ApiSession; lines: string[] }>('POST', `/v1/sessions/${sessionId}/wait`, { timeoutMs: 30_000 })
        expect(asked.json.session.awaitingInput).toBe(true)
        // Text now would hit Enter on the highlighted option, so it is refused.
        const blind = await api<{ error: { code: string } }>('POST', `/v1/sessions/${sessionId}/input`, { text: 'a new task' })
        expect(blind.status).toBe(409)
        expect(blind.json.error.code).toBe('awaiting_input')
        await api('POST', `/v1/sessions/${sessionId}/input`, { keys: ['1'] })
        const approved = await api<{ session: ApiSession; lines: string[] }>('POST', `/v1/sessions/${sessionId}/wait`, { timeoutMs: 30_000 })
        expect(approved.json.lines.join('\n')).toContain('APPROVED')
        expect(approved.json.session.awaitingInput).toBe(false)

        // --- MCP: handshake, tools, and the same access rule --------------
        const mcp = async (body: unknown): Promise<{ status: number; json: any }> => {
            const res = await fetch(discovery.mcpUrl, {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${discovery.token}`,
                    'Content-Type': 'application/json',
                    Accept: 'application/json, text/event-stream'
                },
                body: JSON.stringify(body)
            })
            const text = await res.text()
            return { status: res.status, json: text ? JSON.parse(text) : null }
        }
        const init = await mcp({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't15', version: '1' } } })
        expect(init.json.result.protocolVersion).toBe('2025-06-18')
        expect(init.json.result.capabilities.tools).toBeTruthy()
        expect((await mcp({ jsonrpc: '2.0', method: 'notifications/initialized' })).status).toBe(202)
        const tools = await mcp({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
        expect(tools.json.result.tools.map((t: { name: string }) => t.name)).toEqual(
            expect.arrayContaining(['open_session', 'send_input', 'wait_for_idle', 'read_output', 'close_session'])
        )
        const read = await mcp({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'read_output', arguments: { session_id: sessionId, mode: 'tail', lines: 200 } } })
        expect(read.json.result.isError).toBeFalsy()
        expect(read.json.result.content[0].text).toContain('ANSWER[1]: hello world')
        // --- A session the user opened: reachable, and marked once touched --
        const userRow = page.locator(`[data-session-item="${USER_SESSION_ID}"]`)
        const mcpUser = await mcp({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'read_output', arguments: { session_id: USER_SESSION_ID } } })
        expect(mcpUser.json.result.isError).toBeFalsy()
        await expect(userRow).toHaveClass(/emerald/, { timeout: 5_000 })
        const marked = await api<ApiSession>('GET', `/v1/sessions/${USER_SESSION_ID}`)
        expect(marked.json.aiControlled).toBe(true)
        // The app mirrored it from the start, so nothing the shell printed is missing.
        expect(marked.json.screenPartial).toBe(false)
        expect((await api('POST', `/v1/sessions/${USER_SESSION_ID}/input`, { text: 'echo T15USER-$((40+2))' })).status).toBe(200)
        const userScreen = await api<{ lines: string[]; timedOut: boolean }>('POST', `/v1/sessions/${USER_SESSION_ID}/wait`, { timeoutMs: 30_000 })
        expect(userScreen.json.lines.join('\n')).toContain('T15USER-42')
        const mcpAll = await mcp({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'list_sessions', arguments: { scope: 'all' } } })
        expect(mcpAll.json.result.content[0].text).toContain(USER_SESSION_ID)

        // Rename: the sidebar and config.json follow, and an empty name is refused.
        const renamed = await api<ApiSession>('POST', `/v1/sessions/${USER_SESSION_ID}/rename`, { name: '  T15RENAMED  ' })
        expect(renamed.json.name).toBe('T15RENAMED')
        await expect(userRow).toContainText('T15RENAMED', { timeout: 5_000 })
        const renamedStore = JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8'))
        expect(renamedStore.workspaces.flatMap((w: { sessions: Array<{ id: string; name: string }> }) => w.sessions)
            .find((s: { id: string }) => s.id === USER_SESSION_ID)?.name).toBe('T15RENAMED')
        expect((await api('POST', `/v1/sessions/${USER_SESSION_ID}/rename`, { name: '   ' })).status).toBe(400)
        const mcpRename = await mcp({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'rename_session', arguments: { session_id: sessionId, name: 'T15AIRENAMED' } } })
        expect(mcpRename.json.result.isError).toBeFalsy()
        await expect(aiRow).toContainText('T15AIRENAMED', { timeout: 5_000 })

        // Release takes the mark off; the session stays, and stays reachable.
        expect((await api('POST', `/v1/sessions/${USER_SESSION_ID}/release`)).status).toBe(200)
        await expect(userRow).not.toHaveClass(/emerald/, { timeout: 5_000 })
        expect((await api<ApiSession[]>('GET', '/v1/sessions')).json.map(s => s.id)).not.toContain(USER_SESSION_ID)

        // --- Release interrupts a wait in flight ---------------------------
        // The sidebar's "Disconnect AI" item is gone (fb-1128 2ea599ad, T197): the menu has no such entry,
        // and release is the way the mark comes off — it still stops a wait the AI left running.
        await aiRow.click({ button: 'right' })
        await expect(page.locator('[data-sidebar-menu="session"]')).toBeVisible()
        await expect(page.locator('[data-sidebar-menu="session"]')).not.toContainText('Disconnect')
        await page.keyboard.press('Escape')
        const interrupted = api<{ error: { code: string } }>('POST', `/v1/sessions/${sessionId}/wait`, { timeoutMs: 60_000, quietMs: 40_000 })
        await page.waitForTimeout(500)
        expect((await api('POST', `/v1/sessions/${sessionId}/release`)).status).toBe(200)
        await expect(aiRow).not.toHaveClass(/emerald/, { timeout: 5_000 })
        const stopped = await interrupted
        expect(stopped.status).toBe(409)
        expect(stopped.json.error.code).toBe('disconnected')
        // Disconnected, not closed: the terminal is still in the app.
        await expect(aiRow).toHaveCount(1)

        // --- Reconnect: the same session is reachable again, screen intact --
        const back = await api<{ lines: string[]; session: ApiSession }>('GET', `/v1/sessions/${sessionId}/output?mode=tail&lines=200`)
        expect(back.status).toBe(200)
        expect(back.json.lines.join('\n')).toContain('ANSWER[1]: hello world')
        expect(back.json.session.screenPartial).toBe(false)
        await expect(aiRow).toHaveClass(/emerald/, { timeout: 5_000 })
        await api('POST', `/v1/sessions/${sessionId}/input`, { text: 'after reconnect' })
        const reconnected = await api<{ lines: string[] }>('POST', `/v1/sessions/${sessionId}/wait`, { timeoutMs: 30_000 })
        expect(reconnected.json.lines.join('\n')).toContain('after reconnect')

        for (const source of ['owner', 'other', 'terminal']) {
            const work = await api<{ session: ApiSession }>('POST', '/v1/sessions', {
                path: aiFolder, name: 'T15WORK', command: 'echo BOOT-$((7*6))', role: 'work'
            }, USER_SESSION_ID)
            const id = work.json.session.id
            const route = `/v1/sessions/${id}`
            const idle = async (printed: string) => {
                await expect.poll(async () => (await api<{ lines: string[] }>('GET', `${route}/output`, undefined, USER_SESSION_ID)).json.lines.join('\n')).toContain(printed)
                const result = await api<{ session: ApiSession; lines: string[] }>('POST', `${route}/wait`, { timeoutMs: 10_000 }, USER_SESSION_ID)
                expect(result.json.lines.join('\n')).toContain(printed)
                expect(result.json.session).toMatchObject({ openedBy: USER_SESSION_ID, state: 'idle', awaitingInput: false })
            }
            await idle('BOOT-42')
            if (source === 'terminal') {
                await page.evaluate(s => window.api.writeTerminal(s, 'echo NEXT-$((6*9))\r'), id)
            } else {
                const caller = source === 'other' ? sessionId : USER_SESSION_ID
                expect((await api('POST', `${route}/input`, { text: 'echo NEXT-$((6*9))' }, caller)).status).toBe(200)
            }
            await idle('NEXT-54')
            const close = await api('POST', `${route}/close-owned-work`, {}, USER_SESSION_ID)
            expect.soft(close.status, source).toBe(source === 'owner' ? 200 : 409)
            if (source !== 'owner' && close.status === 409) {
                expect(close.json).toMatchObject({ error: { code: 'unsafe_close' } })
                expect((await api('GET', route)).status).toBe(200)
                expect((await api('DELETE', route)).status).toBe(200)
            }
        }

        const shell = `/v1/sessions/${USER_SESSION_ID}`
        const pastApproval = "printf 'Yes, proceed\\n• Working (6s • esc to interrupt)\\n› Ask Codex to do anything\\n'; read -r reply"
        expect((await api('POST', `${shell}/input`, { text: pastApproval })).status).toBe(200)
        await expect.poll(async () => (await api<{ lines: string[] }>('GET', `${shell}/output`)).json.lines)
            .toContain('› Ask Codex to do anything')
        expect((await api<ApiSession>('GET', shell)).json).toMatchObject({ state: 'busy', awaitingInput: false })
        const guarded = await api<{ error: { code: string } }>('POST', `${shell}/input`, { text: 'a new task' })
        expect(guarded.status).toBe(409)
        expect(guarded.json.error.code).toBe('awaiting_input')

        // --- Close works on a session the user opened ----------------------
        expect((await api('DELETE', `/v1/sessions/${USER_SESSION_ID}`)).status).toBe(200)
        await expect(userRow).toHaveCount(0, { timeout: 5_000 })
        expect((await api('GET', `/v1/sessions/${USER_SESSION_ID}`)).status).toBe(404)

        // --- A shell that exits on its own is reported as exited ----------
        const quitter = await api<{ session: ApiSession }>('POST', '/v1/sessions', { path: aiFolder, command: 'exit', name: 'T15EXIT' })
        await expect.poll(
            async () => (await api<ApiSession>('GET', `/v1/sessions/${quitter.json.session.id}`)).json.state,
            { timeout: 15_000 }
        ).toBe('exited')
        const toDead = await api<{ error: { code: string } }>('POST', `/v1/sessions/${quitter.json.session.id}/input`, { text: 'hello' })
        expect(toDead.status).toBe(409)
        expect(toDead.json.error.code).toBe('exited')

        // --- Close: a session the API opened can be removed by it ---------
        const temp = await api<{ session: ApiSession }>('POST', '/v1/sessions', { path: aiFolder, command: 'echo T15CLOSE', name: 'T15CLOSESESS', focus: true })
        expect(temp.status).toBe(200)
        const closeRow = page.locator(`[data-session-item="${temp.json.session.id}"]`)
        await closeRow.waitFor({ timeout: 15_000 })
        // focus: true selected it, so its terminal shows the AI badge.
        await expect(page.locator(`[data-ai-badge="${temp.json.session.id}"]`)).toBeVisible({ timeout: 5_000 })
        // Icon only (report d1ec2a35): no words in the header, the meaning lives in the tooltip.
        const aiBadge = page.locator(`[data-ai-badge="${temp.json.session.id}"]`)
        expect((await aiBadge.textContent())?.trim()).toBe('')
        await expect(aiBadge.locator('svg')).toHaveCount(1)
        expect(await aiBadge.getAttribute('title')).toContain('AI connected')
        expect((await api('DELETE', `/v1/sessions/${temp.json.session.id}`)).status).toBe(200)
        await expect(closeRow).toHaveCount(0, { timeout: 5_000 })
        expect((await api('GET', `/v1/sessions/${temp.json.session.id}`)).status).toBe(404)

        expect(ctx.pageErrors).toEqual([])
    })
})

/** fetch() cannot forge Host; a raw request can, which is what a DNS-rebinding page effectively does. */
function rawStatus(discovery: Discovery, headers: { host?: string; origin?: string }): Promise<number> {
    const url = new URL(discovery.url)
    return new Promise((resolve, reject) => {
        const req = http.request(
            {
                hostname: url.hostname,
                port: url.port,
                path: '/v1/health',
                method: 'GET',
                headers: {
                    Authorization: `Bearer ${discovery.token}`,
                    ...(headers.host ? { Host: headers.host } : {}),
                    ...(headers.origin ? { Origin: headers.origin } : {})
                }
            },
            (res) => {
                res.resume()
                resolve(res.statusCode ?? 0)
            }
        )
        req.on('error', reject)
        req.end()
    })
}
