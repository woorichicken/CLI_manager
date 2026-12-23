import { expect, test } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'

/**
 * T930 — real processes: an agent killed while it worked leaves «esc to interrupt» over the shell's prompt. The
 * Control API must say idle (a watcher then tells the lead), and must keep saying busy for a living agent that is
 * silent while its tool runs in a shell of its own.
 */
const AGENT = `#!/usr/bin/env node
const rule = '─'.repeat(60)
process.stdout.write(['✻ Julienning… (7s · ↓ 380 tokens)', '', rule, '❯ ', rule, '  ⏵⏵ bypass permissions on · esc to interrupt'].join('\\r\\n'))
if (process.argv[2] === 'killed') setTimeout(() => process.kill(process.pid, 'SIGKILL'), 500)
else require('child_process').spawn('/bin/zsh', ['-c', 'sleep 60'], { stdio: 'ignore' })
setInterval(() => {}, 1000)
`
let ctx: LaunchResult | undefined
let dir = ''
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = undefined
    fs.rmSync(dir, { recursive: true, force: true })
})

test('T930 a killed agent goes idle, a silent one at work stays busy', async () => {
    test.setTimeout(90_000)
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t930-')))
    const home = path.join(dir, 'home')
    fs.mkdirSync(home)
    fs.writeFileSync(path.join(dir, 'claude'), AGENT, { mode: 0o755 })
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
    const open = async (how: string): Promise<string> => (await api('/v1/sessions', { workspaceId: 'ws', name: how, command: `${path.join(dir, 'claude')} ${how}` })).session.id
    const [killed, working] = [await open('killed'), await open('working')]
    const screen = async (id: string): Promise<string> => (await api(`/v1/sessions/${id}/output?lines=12`)).lines.join('\n')
    await expect.poll(() => screen(killed), { timeout: 20_000 }).toMatch(/esc to interrupt[\s\S]*killed/)
    await expect.poll(() => screen(working), { timeout: 20_000 }).toContain('esc to interrupt')
    const states = async (): Promise<Record<string, string>> => Object.fromEntries((await api('/v1/sessions?scope=all')).map((s: any) => [s.name, s.state]))
    await expect.poll(async () => (await states()).killed, { timeout: 10_000 }).toBe('idle')
    for (let i = 0; i < 6; i++) {
        expect((await states()).working).toBe('busy')
        await new Promise((r) => setTimeout(r, 700))
    }
})
