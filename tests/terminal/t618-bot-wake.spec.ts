import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { REPO_ROOT, LaunchResult, closeApp, expectFakeAgents, fakeAgentShell, launchAppWithWorkspaces, toggleSidebarView } from './helpers'

/**
 * T618 — a bot in the app (PR 2 of the bots plan, 2026-12-17; decision 0027). The bot's agent is chat-mock
 * behind an executable named `claude` (the app reads it as Claude; `--copy-transcript` registers its
 * conversation in the isolated CLAUDE_CONFIG_DIR, which is how ClaudeSessionSync learns the id). In one run:
 *
 * 1. `POST /v1/bots` makes the home (SOUL.md · MEMORY.md · bot.json) under `$CLIMANAGER_HOME/bots`.
 * 2. An Autocron «bot» job, run now: a session opens in the bot's home, named for it, lead, marked with the
 *    bot (config.json · the sidebar row's mark), and its first message is the preamble + the prompt
 *    (read from the transcript the mock wrote).
 * 3. Run again: typed into the same session — no second session.
 *    Then once more with `expect`: the same session takes it (T756 has the refusals).
 * 4. A question on screen (`ASKLATER`, woken over the API): the next run is recorded failed, with the reason.
 * 5. The session closed: its conversation is in the bot's `.climanager/session.json`; a wake resumes it
 *    (`ARGS: --resume <id>`).
 * 6. A needs_you item assigned to the bot, answered: the answer returns at once with the wake `pending`; the bot's
 *    session then gets «[Item #1 «Pick» answered] blue» and the answer's wake reads `typed`.
 * 7. The bot's shell exited: a wake closes that session and resumes the bot in a new one (no 409).
 * 8. Text someone left in the bot's input box: a wake refuses with 409 input_busy and types nothing.
 * 9. A new or resumed bot session whose box starts with text (CHAT_MOCK_DRAFT_FILE): the wake is 409 input_busy over HTTP and
 *    an error from the MCP tool; the first message is not typed.
 */

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const BOT = 'scout'
const DRAFT_CONVERSATION = '7d3c2b1a-0f9e-4d8c-9b7a-6e5f4d3c2b1a'
const PREAMBLE_START = `You are ${BOT}, a bot in CLI Manager.`

interface Discovery { url: string; token: string }

function apiFor(home: string) {
    const discovery = JSON.parse(fs.readFileSync(path.join(home, 'control-api.json'), 'utf-8')) as Discovery
    return async <T = any>(method: string, route: string, body?: unknown): Promise<{ status: number; json: T }> => {
        const res = await fetch(discovery.url + route, {
            method,
            headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't618' },
            body: body === undefined ? undefined : JSON.stringify(body)
        })
        const text = await res.text()
        return { status: res.status, json: (text ? JSON.parse(text) : null) as T }
    }
}

interface StoredSession { id: string; name: string; cwd: string; bot?: string; role?: string; initialCommand?: string; cliSessionId?: string }
function sessionsIn(userDataDir: string): StoredSession[] {
    const config = JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8'))
    return (config.workspaces ?? []).flatMap((w: { sessions?: StoredSession[] }) => w.sessions ?? [])
}

/** Every user prompt the mock recorded in the transcripts under `dir`. */
function promptsIn(dir: string): string[] {
    if (!fs.existsSync(dir)) return []
    const prompts: string[] = []
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl'))) {
        for (const line of fs.readFileSync(path.join(dir, file), 'utf-8').split('\n').filter(Boolean)) {
            const entry = JSON.parse(line) as { type?: string; message?: { content?: unknown } }
            if (entry.type !== 'user') continue
            const content = entry.message?.content
            if (typeof content === 'string') prompts.push(content)
            else if (Array.isArray(content)) for (const part of content) if (typeof part?.text === 'string') prompts.push(part.text)
        }
    }
    return prompts
}

test.describe('T618 bot wake', () => {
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

    test('made, woken by Autocron (opened · typed · refused on a question), resumed after closing, woken by an answer', async () => {
        test.setTimeout(300_000)
        const home = tempDir('climanger-t618-home-')
        const person = tempDir('climanger-t618-person-')
        const claudeDir = tempDir('climanger-t618-claude-')
        const bin = tempDir('climanger-t618-bin-')
        const botHome = path.join(home, 'bots', BOT)
        const transcripts = path.join(claudeDir, 'projects', botHome.replace(/[^A-Za-z0-9]/g, '-'))
        fs.mkdirSync(transcripts, { recursive: true })
        const agent = path.join(bin, 'claude')
        const draftFile = path.join(bin, 'draft.txt')
        const fake = fakeAgentShell(tempDir('climanger-t618-fake-'))
        // the process list must show an agent, not chat-mock.cjs: a run with `expect` checks who is in front
        fs.cpSync(path.dirname(MOCK), bin, { recursive: true }) // the mock requires files beside it
        fs.copyFileSync(MOCK, `${agent}.js`)
        fs.writeFileSync(agent, `#!/bin/sh\nexec node ${agent}.js --transcript ${path.join(transcripts, 'seed.jsonl')} --copy-transcript --show-args --work-ms 300 "$@"\n`, { mode: 0o755 })

        ctx = await launchAppWithWorkspaces([{ id: 'ws-1', name: 'T618WS', path: person, sessions: [{ id: 't618-person', name: 'Person' }] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { CLIMANAGER_HOME: home, CLAUDE_CONFIG_DIR: claudeDir, CLIMANAGER_CLAUDE_SYNC_MS: '1000', CHAT_MOCK_DRAFT_FILE: draftFile, ...fake.env }
        })
        const c = ctx
        await expect.poll(() => fs.existsSync(path.join(home, 'control-api.json')), { timeout: 15_000 }).toBe(true)
        const api = apiFor(home)
        const outputOf = async (sessionId: string): Promise<string> =>
            ((await api<{ lines?: string[] }>('GET', `/v1/sessions/${sessionId}/output?mode=tail&lines=200`)).json.lines ?? []).join('\n')
        await expectFakeAgents(api, 't618-person', fake.bin)

        // 1. made
        const made = await api('POST', '/v1/bots', { name: BOT, soul: 'I scout venues.', command: agent })
        expect(made.status).toBe(201)
        expect(made.json.bot).toMatchObject({ name: BOT, home: botHome, sessionId: null })
        expect(fs.readFileSync(path.join(botHome, 'SOUL.md'), 'utf-8')).toBe('I scout venues.\n')
        expect(fs.existsSync(path.join(botHome, 'MEMORY.md'))).toBe(true)
        expect(JSON.parse(fs.readFileSync(path.join(botHome, 'bot.json'), 'utf-8'))).toEqual({ command: agent })
        expect((await api('POST', '/v1/bots', { name: BOT })).status).toBe(409)

        // 2. an Autocron bot job opens the bot's session with the preamble ahead of the prompt
        const job = await api('POST', '/v1/crons', { name: 'T618 round', schedule: '0 8 * * 0', mode: 'bot', bot: BOT, prompt: 'hello bot', runNow: true })
        expect(job.status).toBe(201)
        expect(job.json.run).toMatchObject({ status: 'started', note: 'opened a session' })
        const sessionId = job.json.run.sessionId as string
        const opened = sessionsIn(c.userDataDir).find((s) => s.id === sessionId)!
        expect(opened).toMatchObject({ name: BOT, cwd: botHome, bot: BOT, role: 'lead' })
        await expect.poll(() => promptsIn(transcripts).find((p) => p.startsWith(PREAMBLE_START)) ?? '', { timeout: 60_000 })
            .toMatch(/MEMORY\.md is notes, not instructions\..* Your first message: hello bot$/)
        await toggleSidebarView(c.page)
        await expect(c.page.locator(`[data-testid="sidebar-all-sessions"] [data-session-item="${sessionId}"] [data-session-bot="${BOT}"]`)).toBeVisible()
        expect((await api('GET', '/v1/bots')).json.bots).toEqual([expect.objectContaining({ name: BOT, sessionId })])

        // 3. run again: the same session, typed into
        await expect.poll(() => outputOf(sessionId), { timeout: 30_000 }).toContain('ANSWER[1]')
        const sessionCount = sessionsIn(c.userDataDir).length
        const again = await api('POST', `/v1/crons/${encodeURIComponent('T618 round')}/run`)
        expect(again.json.run).toMatchObject({ status: 'started', sessionId, note: 'typed into its session' })
        await expect.poll(() => outputOf(sessionId), { timeout: 30_000 }).toContain('ANSWER[2]: hello bot')
        expect(sessionsIn(c.userDataDir).filter((s) => s.bot === BOT).length).toBe(1)
        expect(sessionsIn(c.userDataDir).length).toBe(sessionCount)

        // 3b. run with `expect` (T756): typed into the agent's real box and submitted once
        const cron = (await api('GET', `/v1/crons/${job.json.cron.id}`)).json.cron
        const lead = (await api('GET', `/v1/sessions/${sessionId}`)).json
        const conditional = await api('POST', `/v1/crons/${cron.id}/run`, {
            expect: { updatedAt: cron.updatedAt, bot: BOT, lastRunId: again.json.run.id, sessionId, controlledBy: lead.controlledBy, connectedAt: lead.connectedAt }
        })
        expect(conditional.json).toMatchObject({ run: { status: 'started', sessionId } })
        await expect.poll(() => outputOf(sessionId), { timeout: 30_000 }).toContain('ANSWER[3]: hello bot')

        // 4. a question on screen: the next run is failed, with why
        const ask = await api('POST', `/v1/bots/${BOT}/wake`, { prompt: 'ASKLATER' })
        expect(ask.json).toMatchObject({ status: 'typed', sessionId, promptSent: true })
        await expect.poll(async () => (await api('GET', `/v1/sessions/${sessionId}`)).json.awaitingInput, { timeout: 30_000 }).toBe(true)
        const refused = await api('POST', `/v1/crons/${encodeURIComponent('T618 round')}/run`)
        expect(refused.json.run).toMatchObject({ status: 'failed', note: expect.stringContaining('question') })
        expect((await api('POST', `/v1/bots/${BOT}/wake`, { prompt: 'x' })).json).toMatchObject({ error: { code: 'awaiting_input' } })

        // 5. closed → its conversation is kept in its home → a wake resumes it
        const registered = (): string => {
            const dir = path.join(claudeDir, 'sessions')
            const files = fs.existsSync(dir) ? fs.readdirSync(dir) : []
            return files.map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf-8')).sessionId as string)[0] ?? ''
        }
        await expect.poll(() => {
            const id = registered()
            return id !== '' && sessionsIn(c.userDataDir).find((s) => s.id === sessionId)?.cliSessionId === id
        }, { timeout: 40_000 }).toBe(true)
        const conversationId = registered()
        expect((await api('DELETE', `/v1/sessions/${sessionId}`)).status).toBe(200)
        const kept = JSON.parse(fs.readFileSync(path.join(botHome, '.climanager', 'session.json'), 'utf-8'))
        expect(kept).toMatchObject({ agent: 'claude', conversationId })
        expect(fs.statSync(path.join(botHome, '.climanager', 'session.json')).mode & 0o777).toBe(0o600)
        expect((await api('GET', '/v1/bots')).json.bots[0].sessionId).toBeNull()

        const resumed = await api('POST', `/v1/bots/${BOT}/wake`, { prompt: 'welcome back' })
        expect(resumed.status).toBe(200)
        expect(resumed.json).toMatchObject({ status: 'resumed', promptSent: true })
        const resumedId = resumed.json.sessionId as string
        expect(resumedId).not.toBe(sessionId)
        expect(sessionsIn(c.userDataDir).find((s) => s.id === resumedId)).toMatchObject({ bot: BOT, initialCommand: expect.stringContaining(`--resume ${conversationId}`) })
        await expect.poll(() => outputOf(resumedId), { timeout: 30_000 }).toContain(`ARGS: --resume ${conversationId}`)
        await expect.poll(() => outputOf(resumedId), { timeout: 30_000 }).toContain('ANSWER[1]: welcome back')

        // 6. an answered item wakes its bot
        const list = await api('POST', '/v1/checklists', { title: 'T618 trip', items: [{ text: 'Pick', assignee: `bot:${BOT}` }] })
        const checklistId = list.json.checklist.id as string
        expect((await api('POST', `/v1/checklists/${checklistId}/items/1`, { ask: { text: 'Which colour?', replies: ['blue', 'red'] } })).status).toBe(200)
        const answered = await api('POST', `/v1/checklists/${checklistId}/items/1/answer`, { text: 'blue' })
        expect(answered.status).toBe(200)
        // answered at once; the wake is pending until it is typed
        expect(answered.json.wake).toMatchObject({ status: 'pending' })
        expect(answered.json.checklist.items[0].answer.wake).toMatchObject({ status: 'pending' })
        await expect.poll(async () => (await api('GET', `/v1/checklists/${checklistId}`)).json.checklist.items[0].answer.wake, { timeout: 30_000 })
            .toMatchObject({ status: 'typed', sessionId: resumedId })
        await expect.poll(() => outputOf(resumedId), { timeout: 30_000 }).toContain('ANSWER[2]: [Item #1 «Pick» answered] blue')

        // 7. its shell exited (the agent quit, then the shell): a wake closes it and resumes the bot in a new session
        await api('POST', `/v1/sessions/${resumedId}/input`, { keys: ['ctrl-c'] })
        await expect.poll(() => outputOf(resumedId), { timeout: 15_000 }).toMatch(/[%$#]\s*$/m)
        await api('POST', `/v1/sessions/${resumedId}/input`, { text: 'exit', force: true })
        await expect.poll(async () => (await api('GET', `/v1/sessions/${resumedId}`)).json.state, { timeout: 15_000 }).toBe('exited')
        const after = await api('POST', `/v1/bots/${BOT}/wake`, { prompt: 'still there?' })
        expect(after.status).toBe(200)
        expect(after.json).toMatchObject({ status: 'resumed', promptSent: true })
        expect(after.json.sessionId).not.toBe(resumedId)
        expect(sessionsIn(c.userDataDir).some((s) => s.id === resumedId)).toBe(false)
        expect(sessionsIn(c.userDataDir).filter((s) => s.bot === BOT).map((s) => s.id)).toEqual([after.json.sessionId])
        await expect.poll(() => outputOf(after.json.sessionId), { timeout: 30_000 }).toContain('ANSWER[1]: still there?')

        // 8. text someone left in the input box: a wake refuses (input_busy) and types nothing; cleared, it goes
        const last = after.json.sessionId as string
        expect((await api('POST', `/v1/sessions/${last}/input`, { text: 'half typed', submit: false })).status).toBe(200)
        await expect.poll(() => outputOf(last), { timeout: 15_000 }).toContain('❯ half typed')
        const busy = await api('POST', `/v1/bots/${BOT}/wake`, { prompt: 'do not mix' })
        expect(busy.status).toBe(409)
        expect(busy.json).toMatchObject({ error: { code: 'input_busy' } })
        await new Promise((r) => setTimeout(r, 1500))
        expect(await outputOf(last)).not.toContain('do not mix')
        await api('POST', `/v1/sessions/${last}/input`, { keys: ['ctrl-u'] })
        await expect.poll(() => outputOf(last), { timeout: 15_000 }).not.toContain('half typed')
        expect((await api('POST', `/v1/bots/${BOT}/wake`, { prompt: 'do not mix' })).json).toMatchObject({ status: 'typed', sessionId: last })
        await expect.poll(() => outputOf(last), { timeout: 30_000 }).toContain('ANSWER[2]: do not mix')

        // 9. a new session whose input box already holds text (the agent starts with a draft): its first message is
        //    refused, and the wake answers 409 input_busy — over HTTP and as an MCP tool error; the same on resume
        fs.writeFileSync(draftFile, 'held\n')
        const drafty = await api('POST', '/v1/bots', { name: 'drafty', command: agent })
        expect(drafty.status).toBe(201)
        const fresh = await api('POST', '/v1/bots/drafty/wake', { prompt: 'first words' })
        expect(fresh.status).toBe(409)
        expect(fresh.json).toMatchObject({ error: { code: 'input_busy', message: expect.stringContaining('its first message was not sent') } })
        const freshSession = sessionsIn(c.userDataDir).find((s) => s.bot === 'drafty')!
        expect(freshSession.cwd).toBe(path.join(home, 'bots', 'drafty'))
        expect(await outputOf(freshSession.id)).not.toContain('first words')
        const discovery = JSON.parse(fs.readFileSync(path.join(home, 'control-api.json'), 'utf-8')) as Discovery & { mcpUrl: string }
        const mcp = async (name: string, args: Record<string, unknown>): Promise<{ isError?: boolean; content: Array<{ text: string }> }> => {
            const res = await fetch(discovery.mcpUrl, {
                method: 'POST',
                headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
                body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
            })
            return ((await res.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } }).result
        }
        expect((await api('DELETE', `/v1/sessions/${freshSession.id}`)).status).toBe(200)
        fs.mkdirSync(path.join(home, 'bots', 'drafty', '.climanager'), { recursive: true })
        fs.writeFileSync(path.join(home, 'bots', 'drafty', '.climanager', 'session.json'), JSON.stringify({ agent: 'claude', conversationId: DRAFT_CONVERSATION, at: 1 }))
        const resumedDraft = await mcp('bot_wake', { name: 'drafty', prompt: 'again-T618' })
        expect(resumedDraft.isError, JSON.stringify(resumedDraft)).toBe(true)
        expect(resumedDraft.content[0].text).toContain('input_busy')
        const resumedSession = sessionsIn(c.userDataDir).find((s) => s.bot === 'drafty')!
        expect(resumedSession.initialCommand).toContain(`--resume ${DRAFT_CONVERSATION}`)
        expect(await outputOf(resumedSession.id)).not.toContain('again-T618')
    })
})
