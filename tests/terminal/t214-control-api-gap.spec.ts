import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, waitForBufferText } from './helpers'

/**
 * T214 — the three read-only gap routes of the Control API against the built app (T213 is the Electron-free pass):
 *   GET /v1/sessions/:id/turns · GET /v1/loops · GET /v1/usage  (+ MCP read_turns · list_loops · get_usage)
 *
 * Seeded, then read from the other end: a Claude transcript the chat-mock session is resumed on, Loop projects in
 * config.json, a Codex rollout under CODEX_HOME and a Claude statusLine event in the hook spool — the numbers the
 * routes return are the ones written here. The turns are compared with what the app's own Chat IPC
 * (`conversation-get`) reads for the same session: the API adds nothing and drops nothing.
 */

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const AGENT = 't214-claude'
const SHELL = 't214-shell'
const CONVERSATION = '00000000-0000-4000-8000-000000021400'
const PROMPTS = 30
const slug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')
const question = (n: number): string => `Question ${n}: look at part ${n}.`
const answer = (n: number): string => `Answer ${n}: part ${n} is fine.`

let ctx: LaunchResult | null = null
const tempDirs: string[] = []
test.afterEach(async () => {
    if (ctx) await closeApp(ctx).catch(() => ctx?.app.process().kill('SIGKILL'))
    ctx = null
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function writeTranscript(file: string, cwd: string): void {
    let counter = 0
    let parent: string | null = null
    const lines: string[] = []
    const record = (fields: Record<string, unknown>): void => {
        const uuid = `21400000-0000-4000-8000-${String(++counter).padStart(12, '0')}`
        lines.push(JSON.stringify({ uuid, parentUuid: parent, timestamp: new Date(Date.UTC(2026, 10, 29, 1, 0, counter)).toISOString(), sessionId: 's', cwd, ...fields }))
        parent = uuid
    }
    for (let n = 0; n < PROMPTS; n++) {
        record({ type: 'user', message: { role: 'user', content: question(n) } })
        record({ type: 'assistant', message: { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: answer(n) }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } } })
    }
    fs.writeFileSync(file, `${lines.join('\n')}\n`)
}

test('T214 turns, loops and usage over the live Control API', async () => {
    test.setTimeout(180_000)
    const make = (prefix: string): string => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
        tempDirs.push(dir)
        return dir
    }
    const home = make('climanger-t214-home-')
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const file = path.join(claudeDir, 'projects', slug(project), `${CONVERSATION}.jsonl`)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    writeTranscript(file, project)
    const climanagerHome = path.join(home, 'clim')
    const codexHome = path.join(home, 'codex')
    // Codex: the tracker reads the newest rollout's last rate_limits block (as T7 seeds it)
    const rollouts = path.join(codexHome, 'sessions', '2026', '11', '29')
    fs.mkdirSync(rollouts, { recursive: true })
    const codexReset = 1_900_000_000
    fs.writeFileSync(
        path.join(rollouts, 'rollout-2026-11-29T00-00-00-t214.jsonl'),
        JSON.stringify({ type: 'token_count', info: { rate_limits: { limit_id: 'codex', primary: { used_percent: 45, window_minutes: 10080, resets_at: codexReset }, secondary: null, plan_type: 'pro' } } }) + '\n'
    )

    ctx = await launchAppWithWorkspaces(
        [
            {
                id: 'w-t214',
                name: 'T214 project',
                path: project,
                sessions: [
                    { id: AGENT, name: 'T214 Claude', cliSessionId: CONVERSATION, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${file} --continue` },
                    { id: SHELL, name: 'T214 shell' }
                ]
            }
        ],
        {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { CLIMANAGER_HOME: climanagerHome, CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: codexHome },
            config: {
                loopProjects: [
                    { id: 'lp-seeded', name: 'Seeded loop', path: project, sourceWorkspaceId: 'w-t214', createdAt: 1700000000000 },
                    { id: 'lp-bare', name: 'Bare loop', path: home, sourceWorkspaceId: 'w-t214', createdAt: 1700000000001 }
                ],
                // a loop record whose terminal is not alive: the project is not running
                loopSessions: [{ id: 'ls-seeded', loopProjectId: 'lp-seeded', terminalId: 'no-such-terminal', cliToolName: 'claude', status: 'stopped', loopCount: 4, lastLoopAt: Date.UTC(2026, 10, 29, 1, 2, 3), startedAt: 1700000000000 }]
            }
        }
    )
    const { page } = ctx
    await waitForBufferText(page, AGENT, 'Claude Code (mock)', 30_000)

    const discoveryPath = path.join(climanagerHome, 'control-api.json')
    await expect.poll(() => fs.existsSync(discoveryPath), { timeout: 15_000 }).toBe(true)
    const discovery = JSON.parse(fs.readFileSync(discoveryPath, 'utf-8')) as { url: string; token: string; mcpUrl: string }
    const api = async (route: string, auth = true) => {
        const res = await fetch(discovery.url + route, { headers: auth ? { Authorization: `Bearer ${discovery.token}`, 'X-Client-Name': 't214' } : {} })
        const text = await res.text()
        return { status: res.status, json: text ? JSON.parse(text) : null }
    }

    // --- the guards are the siblings' guards ---------------------------------------------------------------------
    for (const route of ['/v1/loops', '/v1/usage', `/v1/sessions/${AGENT}/turns`]) expect((await api(route, false)).status, route).toBe(401)

    // --- turns -----------------------------------------------------------------------------------------------------
    const before = await api(`/v1/sessions/${AGENT}`)
    expect(before.json.aiControlled).toBe(false)
    const first = await api(`/v1/sessions/${AGENT}/turns`)
    expect(first.status).toBe(200)
    expect(first.json).toMatchObject({ agent: 'claude', conversationId: CONVERSATION, total: PROMPTS * 2, truncated: false })
    expect(typeof first.json.working).toBe('boolean')
    // the default is the last 20 turns, oldest first: answers 20..29 and the questions before them
    expect(first.json.turns).toHaveLength(20)
    const text = (turn: { parts: Array<{ type: string; text?: string }> }): string => turn.parts.map((part) => part.text ?? '').join('')
    expect(first.json.turns.map(text)).toEqual(Array.from({ length: PROMPTS }, (_, n) => [question(n), answer(n)]).flat().slice(-20))
    expect(first.json.turns[0].role).toBe('user')
    // reading marks the session like a screen read does (decision 0006) — and the API typed nothing into it
    expect((await api(`/v1/sessions/${AGENT}`)).json.aiControlled).toBe(true)

    const early = await api(`/v1/sessions/${AGENT}/turns?limit=3&before=2`)
    expect(early.json).toMatchObject({ start: 0, total: PROMPTS * 2 })
    expect(early.json.turns.map(text)).toEqual([question(0), answer(0)])
    const three = await api(`/v1/sessions/${AGENT}/turns?limit=3`)
    expect(three.json.turns.map(text)).toEqual([answer(PROMPTS - 2), question(PROMPTS - 1), answer(PROMPTS - 1)])
    expect((await api(`/v1/sessions/${AGENT}/turns?limit=9999`)).json.turns).toHaveLength(PROMPTS * 2)
    expect((await api(`/v1/sessions/${AGENT}/turns?limit=0`)).json.error.code).toBe('bad_request')

    // the same turns the app's own Chat reads
    const chat = await page.evaluate(({ id, limit }) => window.api.getConversation(id, limit), { id: AGENT, limit: 20 })
    expect(first.json.turns).toEqual(chat?.turns)
    expect(first.json.total).toBe(chat?.totalTurns)

    const shell = await api(`/v1/sessions/${SHELL}/turns`)
    expect([shell.status, shell.json.error.code]).toEqual([404, 'no_conversation'])
    expect((await api('/v1/sessions/does-not-exist/turns')).status).toBe(404)

    // --- loops -----------------------------------------------------------------------------------------------------
    const loops = await api('/v1/loops')
    expect(loops.status).toBe(200)
    expect(loops.json).toEqual({
        projects: [
            { id: 'lp-seeded', name: 'Seeded loop', cwd: project, running: false, status: 'stopped', loopCount: 4, lastLoopAt: '2026-11-29T01:02:03.000Z', problem: null },
            { id: 'lp-bare', name: 'Bare loop', cwd: home, running: false, status: null, loopCount: 0, lastLoopAt: null, problem: null }
        ]
    })
    // what the Loop tab's own list says (the ids an attach cron takes)
    const windowState = await page.evaluate(() => window.api.listLoops())
    expect(windowState.data?.projects.map((p) => p.id)).toEqual(loops.json.projects.map((p: { id: string }) => p.id))

    // --- usage -----------------------------------------------------------------------------------------------------
    await expect
        .poll(async () => (await api('/v1/usage')).json.codex?.weekly?.usedPercent, { timeout: 30_000 })
        .toBe(45)
    const usage = (await api('/v1/usage')).json
    expect(usage.codex.weekly).toEqual({ usedPercent: 45, resetsAt: new Date(codexReset * 1000).toISOString() })
    expect(usage.claude).toBeNull()
    // Claude arrives through the statusLine hook event, the only place its rate limits are exposed
    const spool = path.join(climanagerHome, 'events')
    fs.mkdirSync(spool, { recursive: true })
    const fiveHourReset = Math.floor(Date.now() / 1000) + 3_600
    const sevenDayReset = fiveHourReset + 86_400
    fs.writeFileSync(
        path.join(spool, 'ev-t214'),
        JSON.stringify({ climanager: { source: 'claude-statusline' }, payload: { session_id: 'claude-sess-t214', context_window: { used_percentage: 62 }, rate_limits: { five_hour: { used_percentage: 23.5, resets_at: fiveHourReset }, seven_day: { used_percentage: 41.2, resets_at: sevenDayReset } } } })
    )
    await expect.poll(async () => (await api('/v1/usage')).json.claude?.fiveHour?.usedPercent, { timeout: 30_000 }).toBe(23.5)
    const both = (await api('/v1/usage')).json
    expect(both.claude).toMatchObject({
        fiveHour: { usedPercent: 23.5, resetsAt: new Date(fiveHourReset * 1000).toISOString() },
        sevenDay: { usedPercent: 41.2, resetsAt: new Date(sevenDayReset * 1000).toISOString() }
    })
    expect(both.updatedAt).toBe(new Date(Math.max(Date.parse(both.claude.updatedAt), Date.parse(both.codex.updatedAt))).toISOString())
    expect(both).not.toHaveProperty('agentSwap')

    // --- MCP: the same three, as tools -----------------------------------------------------------------------------
    let rpcId = 0
    const tool = async (name: string, args: Record<string, unknown> = {}) => {
        const res = await fetch(discovery.mcpUrl, {
            method: 'POST',
            headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
            body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } })
        })
        const body = (await res.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } }
        return { isError: body.result.isError === true, body: JSON.parse(body.result.content[0].text) }
    }
    expect((await tool('list_loops')).body).toEqual(loops.json)
    expect((await tool('get_usage')).body.codex.weekly.usedPercent).toBe(45)
    const viaMcp = await tool('read_turns', { session_id: AGENT, limit: 3 })
    expect(viaMcp.isError).toBe(false)
    expect(viaMcp.body.turns.map(text)).toEqual(three.json.turns.map(text))
})
