import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, termText, waitForBufferText, type LaunchResult } from './helpers'

/**
 * T978 — 70031d35 beside what came after it (decision 0037), with stand-ins named `claude` and the real Control API:
 *  · work given as the prompt of a new session goes in with the start command (decision 0033): one line all the same,
 *    also when Claude's seasonal snow never lets the finished screen go quiet
 *  · the line the app typed into a worker is nobody's input: the session that opened the worker may still close it
 */

const MOCKS = path.join(__dirname, '../../scripts/mock-cli')
const SNOW = path.join(__dirname, 'fixtures/snow-mock.cjs')

let result: LaunchResult | null = null
let home = ''
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
    if (home) fs.rmSync(home, { recursive: true, force: true })
})

const STAND_IN = (projects: string): string => `#!/usr/bin/env node
const args = process.argv.slice(2)
if (args.includes('snow')) {
    process.argv = [process.argv[0], process.argv[1], 'snow', 'again']
    require(${JSON.stringify(SNOW)})
} else {
    const id = args[args.indexOf('--session-id') + 1]
    process.argv = [process.argv[0], process.argv[1], '--transcript', ${JSON.stringify(projects)} + '/' + id + '.jsonl', '--work-ms', '600']
    require(${JSON.stringify(path.join(MOCKS, 'chat-mock.cjs'))})
}
`

test('T978 work given with the start command, under snow; the worker told of it can still be closed by its opener', async () => {
    test.setTimeout(150_000)
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t978-')))
    const project = path.join(home, 'project')
    const bin = path.join(home, 'bin')
    const projects = path.join(home, 'claude/projects', project.replace(/[^A-Za-z0-9]/g, '-'))
    for (const dir of [project, bin, projects]) fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(bin, 'claude'), STAND_IN(projects), { mode: 0o755 })
    fs.writeFileSync(path.join(home, '.zshrc'), `export PATH="${bin}:$PATH"\n`)
    result = await launchAppWithWorkspaces(
        [{ id: 'w978', name: 'T978', path: project, sessions: [{ id: 'lead', name: 'Release lead', initialCommand: 'claude --model haiku' }] }],
        {
            settings: { controlApi: { enabled: true, port: 0 }, tellParentWhenDone: undefined },
            env: {
                ZDOTDIR: home, CLAUDE_CONFIG_DIR: path.join(home, 'claude'), CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim'),
                CLIMANAGER_TEST_FINISHED_TICK_MS: '400', CLIMANAGER_TEST_FINISHED_QUIET_MS: '2500'
            }
        }
    )
    const { page } = result
    await waitForBufferText(page, 'lead', 'Claude Code (mock)', 20_000)
    const discovery = JSON.parse(fs.readFileSync(path.join(home, 'clim', 'control-api.json'), 'utf8')) as { url: string; token: string }
    const call = async (route: string, body: unknown, caller: string): Promise<any> => (await fetch(`${discovery.url}${route}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't978', 'X-Caller-Session': caller },
        body: JSON.stringify(body)
    })).json()
    const told = async (id: string, name: string): Promise<number> => (await termText(page, id)).split(`[Session finished · ${name}`).length - 1

    const worker = await call('/v1/sessions', { path: project, command: 'claude --model haiku', name: 'Middle', role: 'work', prompt: 'plan it' }, 'lead')
    expect(worker).toMatchObject({ terminalStarted: true, promptSent: true })
    const middle = worker.session.id as string
    await expect.poll(() => told('lead', 'Middle'), { timeout: 20_000 }).toBeGreaterThan(0)

    const under = await call('/v1/sessions', { path: project, command: 'claude snow', name: 'Digger', role: 'work', prompt: 'dig here' }, middle)
    expect(under).toMatchObject({ terminalStarted: true, promptSent: true })
    await waitForBufferText(page, under.session.id, 'ANSWER: dig here', 20_000)
    await expect.poll(() => told(middle, 'Digger'), { timeout: 20_000, message: 'finished while the snow falls' }).toBeGreaterThan(0)

    await page.waitForTimeout(5000)
    expect(await call(`/v1/sessions/${middle}/close-owned-work`, {}, 'lead')).toEqual({ ok: true })
})
