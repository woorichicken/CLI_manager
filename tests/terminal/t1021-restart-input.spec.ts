import { expect, test } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT } from './helpers'

/**
 * T1021 — the app starts again with an Autocron run it missed (june, 12-23 22:47): three seconds in, the bot's agent is
 * not back and its shell still reads a slow .zshrc. The line went into that shell, ran as a command, and kept the resume
 * from being typed; the run said «started». The same for `POST /input` to an agent session.
 * Each line here is a `touch`: its file exists only when a shell ran it.
 */
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/agent-mock.cjs')
const CONVERSATION = { bot: '00000000-0000-4000-8000-000000001021', agent: '00000000-0000-4000-8000-000000001022' }

let ctx: LaunchResult | undefined
let root = ''
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = undefined
    if (root) fs.rmSync(root, { recursive: true, force: true })
})

async function restart(options: { profile: string; claude: string; env?: Record<string, string> }) {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t1021-')))
    const dir = (...names: string[]) => {
        const made = path.join(root, ...names)
        fs.mkdirSync(made, { recursive: true })
        return made
    }
    const claude = path.join(dir('bin'), 'claude')
    fs.writeFileSync(claude, `#!/bin/sh\necho "$@" >> ${root}/starts\n${options.claude}\n`, { mode: 0o755 })
    fs.writeFileSync(path.join(dir('zdot'), '.zshrc'), options.profile)
    const home = dir('clim')
    const keeper = dir('clim', 'bots', 'keeper')
    fs.writeFileSync(path.join(keeper, 'SOUL.md'), 'Keeps things.\n')
    const projects = dir('claude', 'projects', 'seeded')
    for (const id of Object.values(CONVERSATION)) fs.writeFileSync(path.join(projects, `${id}.jsonl`), '{"type":"seed"}\n')
    const now = Date.now()
    const hourAgo = new Date(now - 3600_000)
    const marker = (name: string) => path.join(root, `ran-${name}`)
    const resumes = (id: string) => ({ cliSessionId: id, cliToolName: 'claude', cliCommand: claude })
    ctx = await launchAppWithWorkspaces([
        { id: 'w-t1021', name: 'T1021WS', path: dir('project'), sessions: [
            { id: 's-shell', name: 'Shell' }, { id: 's-agent', name: 'Agent', ...resumes(CONVERSATION.agent) }, { id: 's-fresh', name: 'Fresh', initialCommand: claude }
        ] },
        { id: 'w-keeper', name: 'keeper', path: keeper, sessions: [{ id: 's-bot', name: 'keeper', bot: 'keeper', ...resumes(CONVERSATION.bot) }] }
    ], {
        settings: { controlApi: { enabled: true, port: 0 } },
        env: { CLIMANAGER_HOME: home, CLAUDE_CONFIG_DIR: path.join(root, 'claude'), ZDOTDIR: path.join(root, 'zdot'), ...options.env },
        config: {
            autocrons: [{
                id: 'job-check', name: 'Check', enabled: true, schedule: `${hourAgo.getMinutes()} ${hourAgo.getHours()} * * *`, mode: 'bot', bot: 'keeper',
                prompt: `touch ${marker('bot')}`, missed: { policy: 'once', withinMinutes: 360 }, createdAt: now - 4 * 3600_000, updatedAt: now - 4 * 3600_000, createdBy: 'app'
            }],
            autocronCheckedAt: { 'job-check': now - 3 * 3600_000 }
        }
    })
    const discoveryPath = path.join(home, 'control-api.json')
    await expect.poll(() => fs.existsSync(discoveryPath), { timeout: 15_000 }).toBe(true)
    const discovery = JSON.parse(fs.readFileSync(discoveryPath, 'utf-8')) as { url: string; token: string }
    const api = async (method: string, route: string, body?: unknown) => {
        const res = await fetch(discovery.url + route, {
            method, headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't1021' },
            body: body === undefined ? undefined : JSON.stringify(body)
        })
        return { status: res.status, json: await res.json() as any }
    }
    const shown = async (id: string) => ((await api('GET', `/v1/sessions/${id}/output?mode=tail&lines=200`)).json.lines ?? []).join('')
    const lastRun = async () => (await api('GET', '/v1/crons/job-check')).json.cron.lastRun
    const starts = () => (fs.existsSync(`${root}/starts`) ? fs.readFileSync(`${root}/starts`, 'utf8') : '')
    return { api, shown, lastRun, starts, marker, claude }
}

test('T1021 a missed run and API input wait for the agents the restart opens again', async () => {
    test.setTimeout(100_000)
    const { api, shown, lastRun, starts, marker } = await restart({ profile: 'sleep 8\n', claude: `exec node ${MOCK} --box --work-ms 200` })
    const send = (id: string, name: string) => api('POST', `/v1/sessions/${id}/input`, { text: `touch ${marker(name)}` })
    const [agent, fresh] = await Promise.all([send('s-agent', 'agent'), send('s-fresh', 'fresh'), send('s-shell', 'shell')])
    await expect.poll(async () => (await lastRun())?.status, { timeout: 60_000 }).toBeDefined()
    await expect.poll(() => fs.existsSync(marker('shell')), { timeout: 15_000 }).toBe(true)

    for (const name of ['bot', 'agent', 'fresh']) expect.soft(fs.existsSync(marker(name)), `${name}: the shell ran the line`).toBe(false)
    expect.soft(starts(), 'the bot was resumed').toContain(`--resume ${CONVERSATION.bot}`)
    expect.soft(starts(), 'the agent was resumed').toContain(`--resume ${CONVERSATION.agent}`)
    expect.soft([agent.status, fresh.status]).toEqual([200, 200])
    expect.soft(await lastRun()).toMatchObject({ trigger: 'caught-up', status: 'started', sessionId: 's-bot' })
    for (const [id, name] of [['s-bot', 'bot'], ['s-agent', 'agent'], ['s-fresh', 'fresh']]) {
        await expect.poll(() => shown(id), { timeout: 10_000 }).toContain(`ANSWER[1]: touch ${marker(name)}`)
    }
})

test('T1021 a bot that does not come back: the run failed with why, nothing ran, and Run now delivers the prompt', async () => {
    test.setTimeout(100_000)
    const { api, shown, lastRun, starts, marker, claude } = await restart({
        profile: '', claude: `[ -f "$(dirname "$0")/works" ] || exit 1\nexec node ${MOCK} --box --work-ms 200`, env: { CLIMANAGER_TEST_REOPEN_MS: '7000' }
    })
    await expect.poll(async () => (await lastRun())?.status, { timeout: 60_000 }).toBeDefined()
    expect.soft(await lastRun()).toMatchObject({ status: 'failed', note: expect.stringContaining('othing was typed') })
    expect.soft(fs.existsSync(marker('bot')), 'the shell ran the line').toBe(false)
    expect(starts(), 'the resume was typed').toContain(`--resume ${CONVERSATION.bot}`)
    expect((await api('GET', '/v1/crons/job-check')).json.cron.prompt).toBe(`touch ${marker('bot')}`)

    fs.writeFileSync(path.join(path.dirname(claude), 'works'), '')
    await expect.poll(async () => {
        await api('POST', '/v1/sessions/s-bot/input', { text: claude })
        return shown('s-bot')
    }, { timeout: 30_000, intervals: [3_000] }).toContain('agent-mock ready')
    const again = await api('POST', '/v1/crons/job-check/run')
    expect(again.status).toBe(200)
    await expect.poll(async () => (await lastRun()).status, { timeout: 30_000 }).toBe('started')
    await expect.poll(() => shown('s-bot'), { timeout: 10_000 }).toContain(`touch ${marker('bot')}`)
    expect(fs.existsSync(marker('bot'))).toBe(false)
})
