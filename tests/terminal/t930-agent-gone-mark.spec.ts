import { expect, test } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'

/**
 * T930 — real processes: an agent killed while it worked leaves «esc to interrupt» over the shell's prompt. The session
 * stays busy and is marked `agentGone`; a living agent that is silent, also behind a shell its tool put in front, is not.
 */
const AGENT = `#!/usr/bin/env node
const { spawn } = require('child_process'), how = process.argv[2], rule = '─'.repeat(60)
process.stdout.write((/codex$/.test(process.argv[1]) ? ['• Working (7s • esc to interrupt)', '', rule, '› Ask Codex to do anything', rule, '  GPT-6.3-Astra low · ~/work']
    : ['✻ Julienning… (7s · ↓ 380 tokens)', '', rule, '❯ ', rule, '  ⏵⏵ bypass permissions on · esc to interrupt']).join('\\r\\n'))
if (how === 'inbox') process.stdout.write('\\x1b[2A\\r\\x1b[2C')
if (how === 'killed' || how === 'inbox') setTimeout(() => process.kill(process.pid, 'SIGKILL'), 500)
if (how === 'shell') spawn('/bin/zsh', ['-fi'], { stdio: 'inherit' })
setInterval(() => {}, 1000)
`
let ctx: LaunchResult | undefined
let dir = ''
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = undefined
    fs.rmSync(dir, { recursive: true, force: true })
})

test('T930 a killed agent is marked and stays busy; a silent one at work, or work that starts again, is not marked', async () => {
    test.setTimeout(90_000)
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t930-')))
    const home = path.join(dir, 'home')
    fs.mkdirSync(home)
    for (const name of ['claude', 'codex']) fs.writeFileSync(path.join(dir, name), AGENT, { mode: 0o755 })
    ctx = await launchAppWithWorkspaces([{ id: 'ws', name: 'T930WS', path: dir, sessions: [] }], {
        noTerminals: true, settings: { controlApi: { enabled: true, port: 0 } }, env: { CLIMANAGER_HOME: home, CLAUDE_CONFIG_DIR: path.join(dir, 'cfg') }
    })
    const found = path.join(home, 'control-api.json')
    await expect.poll(() => fs.existsSync(found), { timeout: 20_000 }).toBe(true)
    const { url, token } = JSON.parse(fs.readFileSync(found, 'utf-8')) as { url: string; token: string }
    const api = async (route: string, body?: unknown) => (await fetch(url + route, {
        method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't930' }
    })).json() as Promise<any>
    const DEAD = ['claude killed', 'claude inbox', 'codex killed'], ALIVE = ['claude quiet', 'codex quiet', 'claude shell']
    const ids: Record<string, string> = {}
    for (const name of [...DEAD, ...ALIVE]) ids[name] = (await api('/v1/sessions', { workspaceId: 'ws', name, command: `${dir}/${name}` })).session.id
    const marks = async (): Promise<Record<string, [string, unknown]>> => Object.fromEntries((await api('/v1/sessions?scope=all')).map((s: any) => [s.name, [s.state, s.agentGone]]))
    const all = Object.fromEntries([...DEAD.map((name) => [name, ['busy', true]]), ...ALIVE.map((name) => [name, ['busy', undefined]])])
    await expect.poll(marks, { timeout: 30_000 }).toMatchObject(all)
    for (let i = 0; i < 5; i++) {
        await new Promise((r) => setTimeout(r, 700))
        expect(await marks()).toMatchObject(all)
    }
    const one = () => api(`/v1/sessions/${ids['claude killed']}`)
    expect(await one()).toMatchObject({ state: 'busy', agentGone: true })

    await api(`/v1/sessions/${ids['claude killed']}/input`, { text: 'sleep 6', submit: true })
    const started = Date.now()
    while (Date.now() - started < 4_000) {
        expect(await one()).not.toHaveProperty('agentGone')
        await new Promise((r) => setTimeout(r, 400))
    }
    await expect.poll(async () => (await one()).agentGone, { timeout: 15_000 }).toBe(true)
})
