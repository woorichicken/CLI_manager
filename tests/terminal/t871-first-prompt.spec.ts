import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { APP_ROOT, closeApp, fakeAgentShell, launchAppWithWorkspaces, REPO_ROOT, termText, type LaunchResult } from './helpers'

/**
 * T871 — the first prompt given with the start command, in the app (decision 0033): the window's typed line, a real login
 * zsh and first-prompt-agent.cjs in the place of `claude`/`codex`. What the agent took is read from its own log.
 */
const AGENT = path.join(REPO_ROOT, 'tests/terminal/fixtures/first-prompt-agent.cjs')
const AWKWARD = `T871 "double" 'single' $HOME \`touch PWNED1\` $(touch PWNED2) ; touch PWNED3\n둘째 줄 🙂`

interface Turn { start?: string[]; via?: 'given' | 'typed'; words?: string }
interface Ctx {
    app: LaunchResult
    root: string
    project: string
    call: (method: string, route: string, body?: unknown, caller?: string) => Promise<any>
    log: () => Turn[]
    turns: () => string[]
    config: () => any
    prompts: () => string[]
    env: Record<string, string>
}
let ctx: Ctx | undefined
const kept: string[] = []
test.afterEach(async () => {
    if (ctx) await closeApp(ctx.app)
    ctx = undefined
    for (const dir of kept.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

async function start(mode: string, extra: Record<string, string> = {}): Promise<Ctx> {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t871-')))
    kept.push(root)
    const project = path.join(root, 'project')
    const home = path.join(root, 'api')
    for (const dir of [project, home, path.join(root, 'claude')]) fs.mkdirSync(dir, { recursive: true })
    const shell = fakeAgentShell(root)
    for (const name of ['claude', 'codex']) fs.writeFileSync(path.join(shell.bin, name), `#!/bin/bash\nexec -a ${name} node ${AGENT} ${name} "$@"\n`, { mode: 0o755 })
    const agentLog = path.join(root, 'agent.jsonl')
    const env = { ...shell.env, CLIMANAGER_HOME: home, CLAUDE_CONFIG_DIR: path.join(root, 'claude'), CODEX_HOME: path.join(root, 'codex'), AGENT_LOG: agentLog, AGENT_MODE: mode, ...extra }
    const app = await launchAppWithWorkspaces([{ id: 'ws', name: 'T871', path: project, sessions: [{ id: 'lead', name: 'Lead' }] }], {
        settings: { controlApi: { enabled: true, port: 0 } },
        customTemplates: [{ id: 'tpl', name: 'work', icon: 'terminal', description: '', command: 'claude --dangerously-skip-permissions --model opus --effort high' }],
        env
    } as never)
    const discovery = path.join(home, 'control-api.json')
    await expect.poll(() => fs.existsSync(discovery), { timeout: 15_000 }).toBe(true)
    const { url, token } = JSON.parse(fs.readFileSync(discovery, 'utf8')) as { url: string; token: string }
    const log = (): Turn[] => (fs.existsSync(agentLog) ? fs.readFileSync(agentLog, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [])
    return {
        app, root, project, log, env,
        turns: () => log().filter((entry) => entry.via).map((entry) => `${entry.via}: ${entry.words}`),
        config: () => JSON.parse(fs.readFileSync(path.join(app.userDataDir, 'config.json'), 'utf8')),
        prompts: () => { try { return fs.readdirSync(path.join(app.userDataDir, 'first-prompts')) } catch { return [] } },
        call: async (method, route, body, caller = 'lead') => (await fetch(url + route, {
            method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Client-Name': 'clim', ...(caller ? { 'X-Caller-Session': caller } : {}) },
            body: body === undefined ? undefined : JSON.stringify(body)
        })).json()
    }
}
const debugReady = (page: Page): Promise<unknown> =>
    page.waitForFunction(() => Boolean((window as unknown as { __termDebug?: unknown }).__termDebug), undefined, { timeout: 30_000 })

/** The app again on the same profile, after a SIGKILL. */
async function restart(from: Ctx): Promise<{ app: ElectronApplication; page: Page }> {
    from.app.app.process().kill('SIGKILL')
    await sleep(500)
    const app = await electron.launch({
        args: [path.join(APP_ROOT, 'out/main/index.js')],
        env: { ...process.env, ...from.env, CLIMANGER_TEST_USERDATA: from.app.userDataDir, CLIMANGER_TERM_DEBUG: '1', CLIMANGER_TEST_HEADLESS: '1' } as Record<string, string>
    })
    const page = await app.firstWindow()
    await debugReady(page)
    from.app = { ...from.app, app, page }
    return { app, page }
}
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

test('T871 the words go in untouched with the command, once, and are stored nowhere', async () => {
    test.setTimeout(90_000)
    ctx = await start('')
    const { call, turns, config, prompts, project, app } = ctx
    expect((await call('GET', '/v1/health')).features).toContain('first-prompt-in-command:claude')
    const opened = await call('POST', '/v1/sessions', { path: project, template: 'work', prompt: AWKWARD, role: 'work' })
    expect(opened).toMatchObject({ terminalStarted: true, promptSent: true })
    expect(opened.promptPending).toBeUndefined()
    expect(turns()).toEqual([`given: ${AWKWARD}`])
    expect(fs.readdirSync(project)).toEqual([])
    expect(prompts()).toEqual([])

    const id = opened.session.id
    const stored = (): any => config().workspaces.flatMap((w: any) => w.sessions).find((s: any) => s.id === id)
    await expect.poll(() => stored()?.cliSessionId).toBeTruthy()
    expect(JSON.stringify(config())).not.toMatch(/T871 \\"double|first-prompts/)
    expect(stored().cliCommand).toBe('claude --dangerously-skip-permissions --model opus --effort high')

    // the window drawn again finds the session running: nothing is started, nothing is said again
    await app.page.reload()
    await debugReady(app.page)
    await expect.poll(() => termText(app.page, id), { timeout: 20_000 }).toContain('PONG')
    await sleep(2_000)
    expect(turns()).toHaveLength(1)

    // the opener may close its own finished work: the given prompt is on record as its own
    await expect.poll(async () => (await call('GET', `/v1/sessions/${id}`)).state, { timeout: 15_000 }).toBe('idle')
    expect(await call('POST', `/v1/sessions/${id}/close-owned-work`)).toEqual({ ok: true })
})

test('T871 a new folder: the prompt waits for the trust answer, and `clim open --template` sending it again does not double it', async () => {
    test.setTimeout(90_000)
    ctx = await start('trust')
    const { call, turns, prompts, project } = ctx
    const opened = await call('POST', '/v1/sessions', { path: project, template: 'work', prompt: 'T871 do the work', role: 'work' })
    expect(opened).toMatchObject({ promptSent: false, promptPending: true })
    expect(opened.session.awaitingInput).toBe(true)
    expect(turns()).toEqual([])
    expect(prompts()).toEqual([])

    // what clim does: answer, wait for a still screen, send the same words
    const id = opened.session.id
    await call('POST', `/v1/sessions/${id}/input`, { keys: ['down', 'enter'] })
    await call('POST', `/v1/sessions/${id}/wait`, { timeoutMs: 30_000, quietMs: 2_000 })
    expect(turns()).toEqual(['given: T871 do the work'])
    expect(await call('POST', `/v1/sessions/${id}/input`, { text: 'T871 do the work' })).toMatchObject({ submitted: true, note: expect.stringContaining('Not typed') })
    await sleep(1_500)
    expect(turns()).toHaveLength(1)

    await expect.poll(async () => (await call('GET', `/v1/sessions/${id}`)).state, { timeout: 15_000 }).toBe('idle')
    // said on purpose a second time, it is typed
    await call('POST', `/v1/sessions/${id}/input`, { text: 'T871 do the work' })
    await expect.poll(turns).toEqual(['given: T871 do the work', 'typed: T871 do the work'])
    await expect.poll(async () => (await call('GET', `/v1/sessions/${id}`)).state, { timeout: 15_000 }).toBe('idle')
    expect(await call('POST', `/v1/sessions/${id}/close-owned-work`)).toEqual({ ok: true })
})

test('T871 Codex takes it as its last argument, untouched and once', async () => {
    test.setTimeout(120_000)
    ctx = await start('')
    const { call, turns, log, project, config } = ctx
    const command = 'codex --dangerously-bypass-approvals-and-sandbox -c check_for_update_on_startup=false -m gpt-6-sol'
    const opened = await call('POST', '/v1/sessions', { path: project, command, prompt: AWKWARD })
    expect(opened).toMatchObject({ promptSent: true })
    expect(turns()).toEqual([`given: ${AWKWARD}`])
    expect(log()[0].start!.slice(0, 5)).toEqual(['--dangerously-bypass-approvals-and-sandbox', '-c', 'check_for_update_on_startup=false', '-m', 'gpt-6-sol'])
    expect(fs.readdirSync(project)).toEqual([])
    expect(JSON.stringify(config())).not.toMatch(/T871 \\"double|first-prompts/)
})

test('T871 Codex behind its trust question: in after the answer, once', async () => {
    test.setTimeout(90_000)
    ctx = await start('trust')
    const { call, turns, project, prompts } = ctx
    const opened = await call('POST', '/v1/sessions', { path: project, command: 'codex', prompt: 'T871 codex work' })
    expect(opened).toMatchObject({ promptSent: false, promptPending: true })
    expect(turns()).toEqual([])
    expect(prompts()).toEqual([])
    await call('POST', `/v1/sessions/${opened.session.id}/input`, { keys: ['down', 'enter'] })
    await expect.poll(turns).toEqual(['given: T871 codex work'])
    expect((await call('POST', `/v1/sessions/${opened.session.id}/input`, { text: 'T871 codex work' })).note).toContain('Not typed')
    await sleep(1_500)
    expect(turns()).toHaveLength(1)
})

test('T871 an agent that ends, or no longer takes it this way: said why, never typed again', async () => {
    test.setTimeout(120_000)
    ctx = await start('deaf')
    const { call, turns, project } = ctx
    const deaf = await call('POST', '/v1/sessions', { path: project, command: 'claude', prompt: 'T871 deaf' })
    expect(deaf).toMatchObject({ promptSent: false, promptPending: true, note: expect.stringContaining('without taking the prompt') })
    expect(turns()).toEqual([])
    // sent again it is held back once, and says so; the next one is typed
    expect((await call('POST', `/v1/sessions/${deaf.session.id}/input`, { text: 'T871 deaf' })).note).toContain('send it once more')
    await call('POST', `/v1/sessions/${deaf.session.id}/input`, { text: 'T871 deaf' })
    await expect.poll(turns).toEqual(['typed: T871 deaf'])
})

/** Every line the app typed into the shell shows on its screen: none of them names the prompt or its file. */
async function expectNoPromptOnScreen(page: Page, id: string, words: string): Promise<void> {
    const typed = (await termText(page, id)).split('Restored from previous session').pop()!.replace(/\n/g, '')
    expect(typed).not.toContain('first-prompts')
    expect(typed).not.toContain(words)
}

test('T871 the app killed and started again resumes the conversation and does not say the prompt again', async () => {
    test.setTimeout(120_000)
    ctx = await start('', { CLIMANAGER_TEST_PTY_DAEMON: '0' })
    const { call, turns, log, config, project } = ctx
    const { session } = await call('POST', '/v1/sessions', { path: project, template: 'work', prompt: 'T871 once only' })
    expect(turns()).toEqual(['given: T871 once only'])
    await expect.poll(() => JSON.stringify(config())).toMatch(/cliSessionId/)

    const { page } = await restart(ctx)
    await expect.poll(() => log().filter((entry) => entry.start).length, { timeout: 40_000 }).toBe(2)
    const [first, second] = log().filter((entry) => entry.start).map((entry) => entry.start!)
    const id = first[first.indexOf('--session-id') + 1]
    expect(second).toEqual(['--dangerously-skip-permissions', '--model', 'opus', '--effort', 'high', '--resume', id])
    await sleep(3_000)
    expect(turns()).toHaveLength(1)
    await expectNoPromptOnScreen(page, session.id, 'T871 once only')
    expect(JSON.stringify(config())).not.toMatch(/T871 once only|first-prompts/)
})

test('T871 killed while the trust question holds the prompt: the start command comes back without it', async () => {
    test.setTimeout(120_000)
    ctx = await start('trust', { CLIMANAGER_TEST_PTY_DAEMON: '0' })
    const { call, turns, log, project, app } = ctx
    // a file of a start that never got to read it
    const { session, promptPending } = await call('POST', '/v1/sessions', { path: project, template: 'work', prompt: 'T871 held back' })
    expect(promptPending).toBe(true)
    fs.writeFileSync(path.join(app.userDataDir, 'first-prompts', 'left-over.txt'), 'x')

    const { page } = await restart(ctx)
    await expect.poll(() => log().filter((entry) => entry.start).length, { timeout: 40_000 }).toBe(2)
    await expect.poll(() => fs.readdirSync(path.join(app.userDataDir, 'first-prompts'))).toEqual([])
    await sleep(3_000)
    expect(turns()).toEqual([])
    await expectNoPromptOnScreen(page, session.id, 'T871 held back')
})

test('T871 a session the terminal daemon kept: the held prompt still goes in once, after the answer', async () => {
    test.setTimeout(120_000)
    ctx = await start('trust', { CLIMANAGER_TEST_PTY_DAEMON: '1' })
    const { call, turns, log, project } = ctx
    const { session, promptPending } = await call('POST', '/v1/sessions', { path: project, template: 'work', prompt: 'T871 kept' })
    expect(promptPending).toBe(true)

    const { page } = await restart(ctx)
    await expect.poll(() => termText(page, session.id), { timeout: 40_000 }).toContain('Yes, I trust this folder')
    expect(turns()).toEqual([])
    await page.evaluate((id) => (window as any).api.writeTerminal(id, '\r'), session.id)
    await expect.poll(turns, { timeout: 15_000 }).toEqual(['given: T871 kept'])
    await sleep(2_000)
    expect(turns()).toHaveLength(1)
    expect(log().filter((entry) => entry.start)).toHaveLength(1)
})
