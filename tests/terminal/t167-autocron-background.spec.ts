import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { REPO_ROOT, LaunchResult, closeApp, expectFakeAgents, fakeAgentShell, launchAppWithWorkspaces, openLoopTab, toggleSidebarView, writeToTerminal } from './helpers'

/**
 * T167 — Autocron's background sessions in the app (2026-11-24):
 *
 * 1. A run opens its session hidden: config.json has `hidden: true`, the sidebar (All sessions) has no row
 *    for it, and the agent still answers the prompt. «Open session» in the Loop tab clears the flag and
 *    the row appears.
 * 2. Done and idle (test timing: idle close 15 s): the session is closed, the run keeps the conversation
 *    (closedAt · conversation.id = the id ClaudeSessionSync found) and its button reads «Resume»; Resume opens a new,
 *    listed session that runs `<the agent's own command> --resume <id>`, and the run names the new session.
 *
 * The agent is chat-mock behind an executable named `claude` (so the app reads it as Claude and the
 * resume keeps that command); `--copy-transcript` registers a real-looking conversation in the isolated
 * CLAUDE_CONFIG_DIR, which is how ClaudeSessionSync learns its id.
 */

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const SEEDED = 't167-person'

interface Discovery { url: string; token: string }

function apiFor(home: string) {
    const discovery = JSON.parse(fs.readFileSync(path.join(home, 'control-api.json'), 'utf-8')) as Discovery
    return async <T = any>(method: string, route: string, body?: unknown, caller?: string): Promise<{ status: number; json: T }> => {
        const res = await fetch(discovery.url + route, {
            method,
            headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't167', ...(caller ? { 'X-Caller-Session': caller } : {}) },
            body: body === undefined ? undefined : JSON.stringify(body)
        })
        const text = await res.text()
        return { status: res.status, json: (text ? JSON.parse(text) : null) as T }
    }
}

interface StoredSession { id: string; hidden?: boolean; initialCommand?: string; cliSessionId?: string }
function sessionsIn(userDataDir: string): StoredSession[] {
    const config = JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8'))
    return (config.workspaces ?? []).flatMap((w: { sessions?: StoredSession[] }) => w.sessions ?? [])
}
function runsIn(userDataDir: string): Array<{ id: string; sessionId?: string; closedAt?: number; conversation?: { id: string; agent: string; command?: string } }> {
    return JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8')).autocronRuns ?? []
}

/** A headless test window must stay off the person's screen: shown, it takes their keystrokes. */
const mainWindowShown = (c: LaunchResult) => c.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().some((w) => !w.webContents.getURL().includes('mode=') && w.isVisible()))

const sidebarRow = (page: Page, id: string) => page.locator(`[data-testid="sidebar-all-sessions"] [data-session-item="${id}"]`)

test.describe('T167 autocron background sessions', () => {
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

    async function launch(idleCloseMs: number, seeded = true, delegate = false, wrapped = false) {
        const home = tempDir('climanger-t167-home-')
        const jobFolder = tempDir('climanger-t167-job-')
        const claudeDir = tempDir('climanger-t167-claude-')
        const bin = tempDir('climanger-t167-bin-')
        const transcripts = path.join(claudeDir, 'projects', jobFolder.replace(/[^A-Za-z0-9]/g, '-'))
        fs.mkdirSync(transcripts, { recursive: true })
        const agent = path.join(bin, 'claude')
        fs.writeFileSync(agent, `#!/bin/sh\nexec node ${MOCK} --transcript ${path.join(transcripts, 'seed.jsonl')} --copy-transcript --show-args --work-ms 500 "$@"\n`, { mode: 0o755 })
        const fake = fakeAgentShell(tempDir('climanger-t167-fake-'))
        const childAgent = path.join(fake.bin, 'claude')
        if (delegate) {
            fs.writeFileSync(childAgent, `#!/bin/sh\necho $$ > '${fake.bin}/'"$CLIMANAGER_SESSION_ID"\n${wrapped ? '' : 'exec '}'${process.execPath}' '${MOCK}' --transcript '${transcripts}/child.jsonl' --copy-transcript --registry --work-ms 16000 "$@"\n${wrapped ? 'exit $?\n' : ''}`)
        }
        ctx = await launchAppWithWorkspaces([{ id: 'ws-1', name: 'T167WS', path: jobFolder, sessions: seeded ? [{ id: SEEDED, name: 'Person' }] : [] }], {
            settings: { controlApi: { enabled: true, port: 0 }, tellParentWhenDone: delegate },
            env: {
                ...fake.env, HOME: home, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: home, CLAUDE_CONFIG_DIR: claudeDir,
                CLIMANAGER_TEST_CRON_TIMING: `1000,${idleCloseMs}`, CLIMANAGER_TEST_FINISHED_TICK_MS: '400'
            }
        })
        await expect.poll(() => fs.existsSync(path.join(home, 'control-api.json')), { timeout: 15_000 }).toBe(true)
        const api = apiFor(home)
        if (seeded) await expectFakeAgents(api, SEEDED, fake.bin)
        const made = await api('POST', '/v1/crons', { name: 'T167 bg', schedule: '0 8 * * 0', agent, cwd: jobFolder, prompt: 'hello background', runNow: true })
        expect(made.status).toBe(201)
        expect(made.json.run).toMatchObject({ status: 'started' })
        const sessionId = made.json.run.sessionId as string
        await toggleSidebarView(ctx.page)
        const killAgent = (session: string) => process.kill(Number(fs.readFileSync(path.join(fake.bin, session), 'utf8')), 'SIGKILL')
        return { api, agent, sessionId, ctx, childAgent, killAgent }
    }

    const workSessions = (api: ReturnType<typeof apiFor>, command: string) => {
        const open = async (name: string, caller: string) => {
            const opened = await api('POST', '/v1/sessions', { workspaceId: 'ws-1', name, command, role: 'work' }, caller)
            expect(opened.status).toBe(200)
            const id = opened.json.session.id as string
            await expect.poll(async () => (await api('GET', `/v1/sessions/${id}/output?mode=tail&lines=100`)).json.lines?.join('\n') ?? '', { timeout: 15000 })
                .toContain('Claude Code (mock)')
            return id
        }
        const state = async (id: string) => (await api('GET', `/v1/sessions/${id}`)).json.state
        const give = async (to: string, from: string) => {
            expect((await api('POST', `/v1/sessions/${to}/input`, { text: 'do the work' }, from)).status).toBe(200)
            await expect.poll(() => state(to)).toBe('busy')
        }
        return { open, state, give }
    }

    test('T2200 a hidden lead stays until the child reports, answers the report and closes after resting', async () => {
        const idleMs = 8000
        const { api, sessionId: parent, ctx: c, childAgent } = await launch(idleMs, true, true)
        const config = () => JSON.parse(fs.readFileSync(path.join(c.userDataDir, 'config.json'), 'utf8'))
        const lead = () => sessionsIn(c.userDataDir).find(s => s.id === parent)
        const run = () => runsIn(c.userDataDir).find(r => r.sessionId === parent)
        const opened = await api('POST', '/v1/sessions', { workspaceId: 'ws-1', name: 'Cron child', command: childAgent })
        expect(opened.status).toBe(200)
        const child = opened.json.session.id as string
        const output = async (id: string) => (await api('GET', '/v1/sessions/' + id + '/output?mode=tail&lines=100')).json.lines?.join('\n') ?? ''
        await expect.poll(() => output(child), { timeout: 15000 }).toContain('Claude Code (mock)')
        expect((await api('POST', '/v1/sessions/' + parent + '/relations', { child })).status).toBe(201)
        const request = await api('POST', '/v1/sessions/' + child + '/input', { text: 'do the work' }, parent)
        expect(request.status).toBe(200)
        const pending = () => config().finishedRequests?.some((r: { parent: string; child: string }) => r.parent === parent && r.child === child) ?? false
        await expect.poll(pending).toBe(true)
        const working = () => c.page.evaluate(async id => (await window.api.getConversation(id))?.working, child)
        await expect.poll(working).toBe(true)
        await c.page.waitForTimeout(idleMs + 2000)
        expect(await working()).toBe(true)
        expect(run()?.closedAt).toBeUndefined()
        expect(lead()?.hidden).toBe(true)
        expect(pending()).toBe(true)
        await expect(sidebarRow(c.page, parent)).toHaveCount(0)
        await expect.poll(() => output(parent), { timeout: 25000 }).toMatch(/ANSWER\[\d+\]: \[Session finished · Cron child/)
        await expect.poll(pending).toBe(false)
        expect(lead()?.hidden).toBe(true)
        await expect.poll(() => run()?.closedAt, { timeout: 20000 }).toEqual(expect.any(Number))
        expect(run()?.conversation?.id).toBeTruthy()
        expect(lead()).toBeUndefined()
    })

    for (const left of ['exited', 'shell'] as const) test(left === 'exited'
        ? 'T2200 closes an exited hidden parent even while delegated work is pending'
        : 'T2200 closes a hidden parent whose agent ended and left its shell while delegated work is pending', async () => {
        const idleMs = 11000
        const { api, sessionId: parent, ctx: c, childAgent } = await launch(idleMs, true, true)
        const lead = () => sessionsIn(c.userDataDir).find(s => s.id === parent)
        const run = () => runsIn(c.userDataDir).find(r => r.sessionId === parent)
        const output = async (id: string) => (await api('GET', `/v1/sessions/${id}/output?mode=tail&lines=100`)).json.lines?.join('\n') ?? ''
        await expect.poll(() => output(parent)).toContain('ANSWER[1]: hello background')
        await expect.poll(() => lead()?.cliSessionId).toBeTruthy()
        expect(lead()?.hidden).toBe(true)

        const opened = await api('POST', '/v1/sessions', { workspaceId: 'ws-1', name: 'Cron child', command: childAgent })
        expect(opened.status).toBe(200)
        const child = opened.json.session.id as string
        await expect.poll(() => output(child), { timeout: 15000 }).toContain('Claude Code (mock)')
        expect((await api('POST', `/v1/sessions/${parent}/relations`, { child })).status).toBe(201)
        expect((await api('POST', `/v1/sessions/${child}/input`, { text: 'do the work' }, parent)).status).toBe(200)
        const pending = () => {
            const config = JSON.parse(fs.readFileSync(path.join(c.userDataDir, 'config.json'), 'utf8'))
            return config.finishedRequests?.some((request: { parent: string; child: string }) => request.parent === parent && request.child === child) ?? false
        }
        expect(pending()).toBe(true)
        await writeToTerminal(c.page, parent, '\x03')
        await expect.poll(() => c.page.evaluate(async id => (await window.api.getConversation(id))?.working, parent)).toBe(false)
        if (left === 'exited') {
            await writeToTerminal(c.page, parent, 'exit\r')
            await expect.poll(async () => (await api('GET', `/v1/sessions/${parent}`)).json.state).toBe('exited')
        } else {
            await writeToTerminal(c.page, parent, 'echo SHELL-$((1+1))\r')
            await expect.poll(() => output(parent)).toContain('SHELL-2')
            expect((await api('GET', `/v1/sessions/${parent}`)).json.state).not.toBe('exited')
        }
        expect(pending()).toBe(true)

        await expect.poll(() => run()?.closedAt, { timeout: idleMs + 4000 }).toEqual(expect.any(Number))
        expect(run()?.conversation?.id).toBeTruthy()
        expect(lead()).toBeUndefined()
        expect(pending()).toBe(false)
    })

    test('T2200 shows a hidden parent whose unsent words keep the report of its delegated work out', async () => {
        const idleMs = 8000
        const { api, sessionId: parent, ctx: c, childAgent } = await launch(idleMs, true, true)
        const lead = () => sessionsIn(c.userDataDir).find(s => s.id === parent)
        const output = async (id: string) => (await api('GET', `/v1/sessions/${id}/output?mode=tail&lines=100`)).json.lines?.join('\n') ?? ''
        await expect.poll(() => output(parent)).toContain('ANSWER[1]: hello background')
        await expect.poll(() => lead()?.cliSessionId).toBeTruthy()

        const opened = await api('POST', '/v1/sessions', { workspaceId: 'ws-1', name: 'Cron child', command: childAgent })
        const child = opened.json.session.id as string
        await expect.poll(() => output(child), { timeout: 15000 }).toContain('Claude Code (mock)')
        expect((await api('POST', `/v1/sessions/${parent}/relations`, { child })).status).toBe(201)
        expect((await api('POST', `/v1/sessions/${child}/input`, { text: 'do the work' }, parent)).status).toBe(200)
        await writeToTerminal(c.page, parent, 'words nobody sent')
        await expect.poll(() => output(parent)).toContain('words nobody sent')
        expect(lead()?.hidden).toBe(true)

        await expect.poll(() => lead()?.hidden, { timeout: idleMs + 5000 }).toBeFalsy()
        expect(lead()).toBeDefined()
        expect(await output(parent)).toContain('words nobody sent')
        await expect(sidebarRow(c.page, parent)).toHaveCount(1)
    })

    async function openJob(c: LaunchResult): Promise<Page> {
        const loop = await openLoopTab(c.page)
        await loop.getByTestId('loop-tab-autocron').click()
        await loop.getByTestId('autocron-item').filter({ hasText: 'T167 bg' }).click()
        await expect(loop.getByTestId('autocron-runs')).toContainText('ran')
        return loop
    }

    test('T2213 a hidden lead stays while a session it opened works on after writing to it, and not for one whose agent left', async () => {
        const idleMs = 8000
        const { api, sessionId: parent, ctx: c, childAgent } = await launch(idleMs, true, true)
        const lead = () => sessionsIn(c.userDataDir).find(s => s.id === parent)
        const run = () => runsIn(c.userDataDir).find(r => r.sessionId === parent)
        const output = async (id: string) => (await api('GET', `/v1/sessions/${id}/output?mode=tail&lines=100`)).json.lines?.join('\n') ?? ''
        const working = (id: string) => c.page.evaluate(async (session) => (await window.api.getConversation(session))?.working, id)
        const open = async (name: string) => {
            const opened = await api('POST', '/v1/sessions', { workspaceId: 'ws-1', name, command: childAgent }, parent)
            expect(opened.status).toBe(200)
            const id = opened.json.session.id as string
            await expect.poll(() => output(id), { timeout: 15000 }).toContain('Claude Code (mock)')
            return id
        }
        await expect.poll(() => lead()?.cliSessionId).toBeTruthy()
        const left = await open('Left')
        await writeToTerminal(c.page, left, '\x03')
        await writeToTerminal(c.page, left, '\x03')
        // the agent that is ending can still take the first keys
        await expect.poll(async () => {
            await writeToTerminal(c.page, left, 'echo gone-$((40+2))\r')
            return output(left)
        }, { timeout: 15_000, intervals: [1000] }).toContain('gone-42')

        const child = await open('Cron child')
        expect((await api('POST', `/v1/sessions/${child}/input`, { text: 'do the work' }, parent)).status).toBe(200)
        await expect.poll(() => working(child)).toBe(true)
        expect((await api('POST', `/v1/sessions/${parent}/input`, { text: 'A or B?' }, child)).status).toBe(200)
        await expect.poll(() => output(parent)).toContain('A or B?')
        await c.page.waitForTimeout(idleMs + 2000)
        expect(await working(child)).toBe(true)
        expect(run()?.closedAt, 'closed while its worker is at work').toBeUndefined()
        expect(lead()?.hidden).toBe(true)
        await expect.poll(() => working(child), { timeout: 20000 }).toBe(false)
        await expect.poll(() => run()?.closedAt, { timeout: idleMs + 8000 }).toEqual(expect.any(Number))
        expect(lead()).toBeUndefined()
    })

    test('T2209 work given to a session whose agent was killed in the middle holds neither a hidden lead nor a work session once its screen stood still', async () => {
        test.setTimeout(150_000)
        const idleMs = 8000
        const { api, sessionId: parent, ctx: c, childAgent, killAgent } = await launch(idleMs, true, true)
        const { open, state, give } = workSessions(api, childAgent)
        const [child, work] = await Promise.all([open('Cron child', parent), open('Work', SEEDED)])
        const helper = await open('Helper', work)
        await give(child, parent)
        killAgent(child)
        await expect.poll(() => state(work), { timeout: 15000 }).toBe('idle')
        await give(helper, work)
        const close = () => api('POST', `/v1/sessions/${work}/close-owned-work`, undefined, SEEDED)
        expect((await close()).json.error).toMatchObject({ reason: 'delegated_work', message: expect.stringContaining(`"Helper" (${helper})`) })
        killAgent(helper)
        await expect.poll(async () => (await close()).status, { timeout: 45_000 }).toBe(200)
        expect(await state(helper), 'its last screen still shows it at work').toBe('busy')
        await expect.poll(() => runsIn(c.userDataDir).find(r => r.sessionId === parent)?.closedAt, { timeout: idleMs + 45_000 }).toEqual(expect.any(Number))
        expect(await state(child)).toBe('busy')
    })

    test('T2209 a lead stays for the result of a session in which only the script that started the agent was killed', async () => {
        test.setTimeout(150_000)
        const idleMs = 8000
        const { api, sessionId: parent, ctx: c, childAgent, killAgent } = await launch(idleMs, true, true, true)
        const { open, state, give } = workSessions(api, childAgent)
        const child = await open('Cron child', parent)
        await give(child, parent)
        killAgent(child)
        const output = async (id: string) => (await api('GET', `/v1/sessions/${id}/output?mode=tail&lines=100`)).json.lines?.join('\n') ?? ''
        const closedAt = () => runsIn(c.userDataDir).find(r => r.sessionId === parent)?.closedAt
        const [, work] = await Promise.all([(async () => {
            await c.page.waitForTimeout(idleMs + 3000)
            expect(await state(child)).toBe('busy')
            expect(closedAt()).toBeUndefined()
        })(), (async () => {
            const work = await open('Work', SEEDED)
            const helper = await open('Helper', work)
            await expect.poll(() => state(work), { timeout: 15000 }).toBe('idle')
            await give(helper, work)
            killAgent(helper)
            await c.page.waitForTimeout(3000)
            expect(await state(helper)).toBe('busy')
            expect((await api('POST', `/v1/sessions/${work}/close-owned-work`, undefined, SEEDED)).json.error).toMatchObject({ reason: 'delegated_work' })
            return work
        })()])
        await expect.poll(() => output(parent), { timeout: 25_000, intervals: [200] }).toContain('[Session finished · Cron child')
        await expect.poll(() => output(work), { timeout: 25_000, intervals: [200] }).toContain('[Session finished · Helper')
        await expect.poll(closedAt, { timeout: 20_000 }).toEqual(expect.any(Number))
    })

    test('a run opens hidden — no sidebar row — and «Open session» brings it into the list', async () => {
        test.setTimeout(180_000)
        const { api, sessionId, ctx: c } = await launch(600_000)

        expect(sessionsIn(c.userDataDir).find((s) => s.id === sessionId)).toMatchObject({ hidden: true })
        await expect.poll(async () => (await api('GET', `/v1/sessions/${sessionId}/output?mode=tail&lines=100`)).json.lines?.join('\n') ?? '', { timeout: 60_000 })
            .toContain('hello background')
        await expect(sidebarRow(c.page, SEEDED)).toBeVisible()
        await expect(sidebarRow(c.page, sessionId)).toHaveCount(0)
        // still hidden a few ticks later (it is working / recently active)
        await c.page.waitForTimeout(3000)
        await expect(sidebarRow(c.page, sessionId)).toHaveCount(0)

        const loop = await openJob(c)
        await expect(loop.getByTestId('autocron-open-session')).toHaveText(/Open session/)
        await loop.getByTestId('autocron-open-session').click()
        await expect.poll(() => sessionsIn(c.userDataDir).find((s) => s.id === sessionId)?.hidden ?? false).toBe(false)
        await expect(sidebarRow(c.page, sessionId)).toBeVisible()
        await expect(c.page.locator(`[data-session-id="${sessionId}"] .xterm`)).toBeVisible()
        expect(await mainWindowShown(c)).toBe(false)
    })

    test('with no other session in the window, the background session is not picked as the one on screen', async () => {
        test.setTimeout(120_000)
        const { api, sessionId, ctx: c } = await launch(600_000, false)
        await expect.poll(async () => (await api('GET', `/v1/sessions/${sessionId}/output?mode=tail&lines=100`)).json.lines?.join('\n') ?? '', { timeout: 60_000 })
            .toContain('hello background')
        await c.page.waitForTimeout(3000)
        expect(sessionsIn(c.userDataDir).find((s) => s.id === sessionId)).toMatchObject({ hidden: true })
        await expect(sidebarRow(c.page, sessionId)).toHaveCount(0)
    })

    test('done and idle → closed with its conversation kept; Resume opens it again in a listed session', async () => {
        test.setTimeout(240_000)
        const { agent, sessionId, ctx: c } = await launch(15_000)

        // the session carries a conversation id while it is still hidden (the injected --session-id; the mock
        // registers that same id)
        await expect.poll(() => sessionsIn(c.userDataDir).find((s) => s.id === sessionId)?.cliSessionId ?? '', { timeout: 40_000 })
            .toMatch(/^[0-9a-f-]{36}$/)
        await expect(sidebarRow(c.page, sessionId)).toHaveCount(0)
        let lastSeenId = ''
        await expect.poll(() => {
            const session = sessionsIn(c.userDataDir).find((s) => s.id === sessionId)
            if (session?.cliSessionId) lastSeenId = session.cliSessionId
            return session !== undefined
        }, { timeout: 90_000 }).toBe(false)
        await expect.poll(() => runsIn(c.userDataDir).find((r) => r.sessionId === sessionId)?.closedAt).toEqual(expect.any(Number))
        const closed = runsIn(c.userDataDir).find((r) => r.sessionId === sessionId)!
        expect(closed.conversation).toMatchObject({ agent: 'claude', id: lastSeenId })
        const conversationId = closed.conversation!.id

        const loop = await openJob(c)
        await expect(loop.getByTestId('autocron-runs')).toContainText('closed when done')
        await expect(loop.getByTestId('autocron-open-session')).toHaveText(/Resume/)
        await loop.getByTestId('autocron-open-session').click()

        await expect.poll(() => runsIn(c.userDataDir).find((r) => r.id === closed.id)?.sessionId, { timeout: 30_000 }).not.toBe(sessionId)
        const resumed = runsIn(c.userDataDir).find((r) => r.id === closed.id)!
        expect(resumed.closedAt).toBeUndefined()
        const session = sessionsIn(c.userDataDir).find((s) => s.id === resumed.sessionId)!
        expect(session.hidden).toBeUndefined()
        expect(session.initialCommand).toContain(`--resume ${conversationId}`)
        expect(session.initialCommand).toContain(agent)
        await expect(sidebarRow(c.page, session.id)).toBeVisible()
        const argsLine = async () => (await c.page.evaluate((id) => document.querySelector(`[data-session-id="${id}"] .xterm-rows`)?.textContent ?? '', session.id))
            .match(/ARGS:[^\n]*?(?=\s{2,}|$)/)?.[0] ?? ''
        await expect.poll(argsLine, { timeout: 30_000 }).toContain(`ARGS: --resume ${conversationId}`)
        expect(await mainWindowShown(c)).toBe(false)
        // nothing else rides along — a real Claude refuses --session-id next to --resume (CLISessionTracker skips it)
        expect(await argsLine()).not.toContain('--session-id')
    })
})
