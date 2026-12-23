import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, resizeMainWindow, termText, waitForBufferText, writeToTerminal } from './helpers'

/**
 * T977 — 70031d35 in the app (decision 0037), chat-mock agents and the real Control API:
 *  · a lead that typed into its worker gets one line once the worker rests — in its conversation once, shown in Chat
 *    as «From <worker>»; nothing while the worker works, nor while the lead holds a draft
 *  · no line when the lead waited for the worker, or the worker reported to the lead itself
 *  · no line into the shell an ended lead left behind, and no command in the worker's answer runs there
 *  · Settings › Agents has the switch, on when nothing is saved, marked Preview; off and saved, nothing is typed
 *
 * T977_SHOTS=<dir> (+ T977_LABEL) saves <name>-<label>.png. T977_BEFORE=1: only the captures, for a build without it.
 */

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const FIXTURES = path.join(__dirname, 'fixtures/transcripts')
const LABEL = process.env.T977_LABEL ?? 'after'
const BEFORE = process.env.T977_BEFORE === '1'
const TITLE = 'Tell the session above when one finishes'
const FINISHED = /ANSWER\[\d+\]: \[Session finished/g

let result: LaunchResult | null = null
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
})

async function shot(page: Page, name: string): Promise<void> {
    const dir = process.env.T977_SHOTS
    if (!dir) return
    fs.mkdirSync(dir, { recursive: true })
    await page.waitForTimeout(500)
    await page.screenshot({ path: path.join(dir, `${name}-${LABEL}.png`) })
}

type Call = (method: string, route: string, body?: unknown, caller?: string) => Promise<{ status: number; json: any }>

async function launch(options: { leadLeavesShell?: boolean; unset?: boolean } = {}): Promise<{ call: Call; transcriptOf: (id: string) => string; configFile: string; page: Page; project: string; leadPidFile: string }> {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t977-'))
    fs.writeFileSync(path.join(home, '.zshrc'), '')
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const transcriptOf = (id: string): string => path.join(claudeDir, 'projects', project.replace(/[^A-Za-z0-9]/g, '-'), `${conversations[id]}.jsonl`)
    const conversations: Record<string, string> = {
        lead: '00000000-0000-4000-8000-0000000977a1', worker: '00000000-0000-4000-8000-0000000977a2'
    }
    const agent = (id: string, name: string, extra: string): object => {
        fs.mkdirSync(path.dirname(transcriptOf(id)), { recursive: true })
        fs.copyFileSync(path.join(FIXTURES, 'claude/tools.jsonl'), transcriptOf(id))
        return { id, name, cliSessionId: conversations[id], cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcriptOf(id)} --continue ${extra}` }
    }
    const lead = agent('lead', 'Release lead', '--work-ms 300') as { cliCommand: string }
    const leadPidFile = path.join(home, 'lead.pid')
    if (options.leadLeavesShell) {
        const wrapper = path.join(home, 'wrapped', 'claude')
        fs.mkdirSync(path.dirname(wrapper))
        fs.writeFileSync(wrapper, `#!/bin/sh\n/bin/sh -c 'echo $$ > ${leadPidFile}; exec ${lead.cliCommand}'\n/bin/zsh -f -i\n`, { mode: 0o755 })
        lead.cliCommand = wrapper
    }
    result = await launchAppWithWorkspaces(
        [{ id: 'w977', name: 'T977 project', path: project, sessions: [lead, agent('worker', 'Login fix', '--work-ms 4000')] }] as never,
        {
            settings: { controlApi: { enabled: true, port: 0 }, tellParentWhenDone: options.unset ? undefined : true } as never,
            config: { sessionRelations: [{ from: 'lead', to: 'worker', kind: 'opened', at: Date.now() - 60_000 }] },
            env: {
                HOME: home, CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim'),
                CLIMANAGER_TEST_FINISHED_TICK_MS: '400', CLIMANAGER_TEST_FINISHED_QUIET_MS: '3500'
            }
        }
    )
    const { app, page } = result
    await resizeMainWindow(app, 1200, 800)
    for (const id of ['lead', 'worker']) await waitForBufferText(page, id, 'Claude Code (mock)', 20_000)
    const discoveryPath = path.join(home, 'clim', 'control-api.json')
    await expect.poll(() => fs.existsSync(discoveryPath), { timeout: 15_000 }).toBe(true)
    const discovery = JSON.parse(fs.readFileSync(discoveryPath, 'utf8')) as { url: string; token: string }
    const call: Call = async (method, route, body, caller) => {
        const res = await fetch(`${discovery.url}${route}`, {
            method,
            headers: {
                Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't977',
                ...(caller ? { 'X-Caller-Session': caller } : {})
            },
            ...(body !== undefined ? { body: JSON.stringify(body) } : {})
        })
        return { status: res.status, json: await res.json().catch(() => null) }
    }
    return { call, transcriptOf, configFile: path.join(result.userDataDir, 'config.json'), page, project, leadPidFile }
}

const finishedLines = async (page: Page): Promise<number> => ((await termText(page, 'lead')).match(FINISHED) ?? []).length
const send = (call: Call, to: string, text: string, from: string): ReturnType<Call> => call('POST', `/v1/sessions/${to}/input`, { text }, from)

test('T977 the lead hears once that its worker finished, and Chat says who it was from', async () => {
    test.setTimeout(180_000)
    const { call, transcriptOf, page } = await launch()
    await page.locator('[data-session-item="lead"]').click()
    await page.getByTestId('view-toggle-chat').first().click()
    await expect(page.locator('.chat-view:visible')).toBeVisible()

    expect((await send(call, 'worker', 'fix the login bug', 'lead')).status).toBe(200)
    await waitForBufferText(page, 'worker', 'ANSWER[1]: fix the login bug', 15_000)
    if (BEFORE) {
        await page.waitForTimeout(8000)
        await shot(page, '70031d35-parent-chat')
        return
    }
    await waitForBufferText(page, 'lead', 'ANSWER[1]: [Session finished · Login fix · climanager://session/worker]', 20_000)
    await page.waitForTimeout(3000)
    expect(await finishedLines(page)).toBe(1)
    const prompts = fs.readFileSync(transcriptOf('lead'), 'utf8').split('\n').filter((row) => row.includes('"user"') && row.includes('[Session finished'))
    expect(prompts).toHaveLength(1)
    await expect(page.locator('.chat-view:visible').getByTestId('chat-api-mark').filter({ hasText: 'From Login fix' })).toHaveCount(1)
    await shot(page, '70031d35-parent-chat')

    await writeToTerminal(page, 'lead', 'half typed')
    await waitForBufferText(page, 'lead', 'half typed', 10_000)
    await send(call, 'worker', 'now the tests', 'lead')
    await waitForBufferText(page, 'worker', 'ANSWER[2]: now the tests', 15_000)
    await page.waitForTimeout(6000)
    expect(await finishedLines(page), 'never over a draft').toBe(1)
    await writeToTerminal(page, 'lead', '\x15')
    await expect.poll(() => finishedLines(page), { timeout: 15_000 }).toBe(2)
    expect(await termText(page, 'lead')).not.toContain('half typed[Session')

    await send(call, 'worker', 'waited for', 'lead')
    const waited = await call('POST', '/v1/sessions/worker/wait', { timeoutMs: 20_000 }, 'lead')
    expect(waited.json.timedOut).toBe(false)
    await waitForBufferText(page, 'worker', 'ANSWER[3]: waited for', 15_000)
    await page.waitForTimeout(6000)
    expect(await finishedLines(page), 'its wait already told it').toBe(2)

    await send(call, 'worker', 'report yourself', 'lead')
    await send(call, 'lead', 'worker here: done', 'worker')
    await waitForBufferText(page, 'worker', 'ANSWER[4]: report yourself', 15_000)
    await page.waitForTimeout(8000)
    expect(await finishedLines(page), 'the worker said so itself').toBe(2)
})

test('T977 an agent that ended and left a shell gets no line, and nothing in the answer runs', async () => {
    test.setTimeout(120_000)
    const { call, page, project, leadPidFile } = await launch({ leadLeavesShell: true })
    expect((await send(call, 'worker', 'fixed $(touch ran) now', 'lead')).status).toBe(200)
    process.kill(Number(fs.readFileSync(leadPidFile, 'utf8')), 'SIGKILL')
    await waitForBufferText(page, 'worker', 'ANSWER[1]: fixed', 15_000)
    await page.waitForTimeout(12_000)
    expect(await termText(page, 'lead')).not.toContain('[Session finished')
    expect(fs.readdirSync(project)).toEqual([])
})

test('T977 Settings › Agents: off unless turned on, marked Preview; off types nothing', async () => {
    test.setTimeout(150_000)
    const { call, configFile, page } = await launch({ unset: true })
    const openAgents = async (): Promise<void> => {
        await page.locator('button[title^="Settings"]').first().click()
        await page.getByTestId('settings-category-agents').click()
    }
    if (!BEFORE) {
        await send(call, 'worker', 'quiet work', 'lead')
        await waitForBufferText(page, 'worker', 'ANSWER[1]: quiet work', 15_000)
        await page.waitForTimeout(8000)
        expect(await finishedLines(page)).toBe(0)
    }
    await openAgents()
    if (BEFORE) {
        await page.getByText('Agent Skill', { exact: true }).first().scrollIntoViewIfNeeded()
        await shot(page, '70031d35-settings')
        return
    }
    const toggle = page.getByRole('switch', { name: TITLE })
    await toggle.scrollIntoViewIfNeeded()
    await expect(toggle).toHaveAttribute('aria-checked', 'false')
    await expect(page.locator('[data-setting="tell-parent-when-done"] [data-preview-mark]')).toHaveCount(1)
    await shot(page, '70031d35-settings')
    await toggle.click()
    await page.getByRole('button', { name: 'Save', exact: true }).last().click()
    await expect.poll(() => JSON.parse(fs.readFileSync(configFile, 'utf8')).settings.tellParentWhenDone).toBe(true)
    expect((await call('GET', '/v1/settings')).json.settings.tellParentWhenDone).toBe(true)

    await send(call, 'worker', 'told work', 'lead')
    await expect.poll(() => finishedLines(page), { timeout: 30_000 }).toBe(1)
})
