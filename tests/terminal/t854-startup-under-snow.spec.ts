import { expect, test } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, REPO_ROOT, type LaunchResult } from './helpers'

/**
 * T854 in the app: Autocron opens an agent whose screen never stops redrawing. Under snow the prompt goes in; under a
 * decoration the app does not know, an agent that does not take it fails the run after a minute: it says why and leaves no
 * session behind.
 */
const MOCK = path.join(REPO_ROOT, 'tests/terminal/fixtures/snow-mock.cjs')

test('T854 a scheduled run under snow is answered; one that cannot start leaves its reason, not a session', async () => {
    test.setTimeout(180_000)
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t854-')))
    const home = path.join(root, 'home')
    const claudeDir = path.join(root, 'claude')
    let ctx: LaunchResult | undefined
    try {
        for (const dir of [home, claudeDir]) fs.mkdirSync(dir)
        const agents = ['snow', 'unknown'].map((kind) => {
            fs.mkdirSync(path.join(root, kind))
            const agent = path.join(root, kind, 'claude')
            fs.writeFileSync(agent, `#!/bin/bash\nexec -a claude node ${MOCK} ${kind}\n`, { mode: 0o755 })
            return agent
        })
        ctx = await launchAppWithWorkspaces([{ id: 'ws-1', name: 'T854WS', path: root, sessions: [{ id: 't854-person', name: 'Person' }] }], {
            settings: { controlApi: { enabled: true, port: 0 } }, env: { CLIMANAGER_HOME: home, CLAUDE_CONFIG_DIR: claudeDir }
        })
        const file = path.join(home, 'control-api.json')
        await expect.poll(() => fs.existsSync(file), { timeout: 15_000 }).toBe(true)
        const { url, token } = JSON.parse(fs.readFileSync(file, 'utf8')) as { url: string; token: string }
        const call = async (method: string, route: string, body?: unknown): Promise<any> =>
            (await fetch(url + route, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })).json()

        const [snow, unknown] = await Promise.all(agents.map((agent, n) =>
            call('POST', '/v1/crons', { name: `T854 ${n}`, schedule: '0 8 * * 0', agent, cwd: root, prompt: 'hello under snow', runNow: true })))
        expect(snow.run).toMatchObject({ status: 'started' })
        await expect.poll(async () => (await call('GET', `/v1/sessions/${snow.run.sessionId}/output`)).lines?.join('\n') ?? '').toContain('ANSWER: hello under snow')

        expect(unknown.run).toMatchObject({ status: 'failed', note: expect.stringContaining('without taking the prompt') })
        expect(unknown.run.note).toContain('so it was closed.')
        expect(unknown.run.sessionId).toBeUndefined()
        const config = JSON.parse(fs.readFileSync(path.join(ctx.userDataDir, 'config.json'), 'utf8'))
        expect(config.workspaces.find((w: any) => w.id === 'ws-1').sessions.map((s: any) => s.id).sort()).toEqual([snow.run.sessionId, 't854-person'].sort())
    } finally {
        if (ctx) await closeApp(ctx)
        fs.rmSync(root, { recursive: true, force: true })
    }
})
