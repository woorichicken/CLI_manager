import { test, expect } from '@playwright/test'
import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { activateSession, closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, writeToTerminal } from './helpers'

/**
 * T1552 (app) — Enter over the Control API in a session whose shell the terminal daemon took down with it. A test
 * daemon of this app's own is killed; nothing else is touched. Lines meant for no shell are a `touch`: the file exists
 * only when a shell ran it.
 */

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/agent-mock.cjs')
const CONVERSATION = '00000000-0000-4000-8000-000000001552'

interface Answer {
    status: number
    json: Record<string, unknown> & { error?: { code?: string } }
}

let ctx: LaunchResult | null = null
let root = ''
const started: number[] = []

function daemonPid(): number | null {
    try {
        return Number(fs.readFileSync(path.join(ctx!.userDataDir, 'pty-daemon', 'daemon.pid'), 'utf8').split('\n')[0]) || null
    } catch {
        return null
    }
}

const parentOf = (pid: number): number => Number(execFileSync('ps', ['-o', 'ppid=', '-p', String(pid)]).toString().trim())

test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    for (const pid of started.splice(0)) {
        try {
            process.kill(pid, 'SIGKILL')
        } catch { /* it ended with the app */ }
    }
    if (root) fs.rmSync(root, { recursive: true, force: true })
    root = ''
})

async function launch(sessions: Array<Record<string, unknown> & { id: string; name: string }>) {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t1552-')))
    const dir = (...names: string[]): string => {
        const made = path.join(root, ...names)
        fs.mkdirSync(made, { recursive: true })
        return made
    }
    const claude = path.join(dir('bin'), 'claude')
    fs.writeFileSync(claude, `#!/bin/sh\necho "$@" >> '${root}/starts'\nexec node '${MOCK}' --box\n`, { mode: 0o755 })
    fs.writeFileSync(path.join(dir('zdot'), '.zshrc'), "PS1='%% '\n")
    fs.writeFileSync(path.join(dir('claude', 'projects', 'seeded'), `${CONVERSATION}.jsonl`), '{"type":"seed"}\n')
    const home = dir('clim')
    ctx = await launchAppWithWorkspaces([{ id: 'ws', name: 'T1552WS', path: dir('project'), sessions: sessions.map((one) => ('cliToolName' in one ? { ...one, cliCommand: claude } : one)) }], {
        settings: { keepSessionsAcrossRestarts: true, controlApi: { enabled: true, port: 0 } },
        env: { CLIMANAGER_HOME: home, CLAUDE_CONFIG_DIR: path.join(root, 'claude'), CODEX_HOME: path.join(root, 'codex'), ZDOTDIR: path.join(root, 'zdot'), CLIMANAGER_TEST_PTY_DAEMON: '1' }
    })
    const file = path.join(home, 'control-api.json')
    await expect.poll(() => fs.existsSync(file), { timeout: 15_000 }).toBe(true)
    const { url, token } = JSON.parse(fs.readFileSync(file, 'utf8')) as { url: string; token: string }
    const api = async (method: string, route: string, body?: unknown): Promise<Answer> => {
        const answer = await fetch(url + route, {
            method,
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't1552' },
            body: body === undefined ? undefined : JSON.stringify(body)
        })
        return { status: answer.status, json: JSON.parse(await answer.text()) }
    }
    const input = (id: string, body: unknown): Promise<Answer> => api('POST', `/v1/sessions/${id}/input`, body)
    const tail = async (id: string): Promise<string> => ((await api('GET', `/v1/sessions/${id}/output?mode=tail&lines=200`)).json.lines as string[]).join('\n')
    await expect.poll(daemonPid, { timeout: 20_000 }).not.toBeNull()
    started.push(daemonPid()!)
    return { api, input, tail, marker: (name: string) => path.join(root, name) }
}

async function killDaemon(api: (method: string, route: string) => Promise<Answer>, ids: string[]): Promise<number> {
    const first = daemonPid()!
    process.kill(first, 'SIGKILL')
    for (const id of ids) await expect.poll(async () => (await api('GET', `/v1/sessions/${id}`)).json.state, { timeout: 20_000 }).toBe('exited')
    await expect.poll(() => daemonPid() !== null && daemonPid() !== first, { timeout: 20_000 }).toBe(true)
    started.push(daemonPid()!)
    return daemonPid()!
}

test('Enter starts a new shell in the new daemon, under the history, on screen or never shown', async () => {
    test.setTimeout(110_000)
    const ids = ['s-seen', 's-unseen']
    const { api, input, tail, marker } = await launch([{ id: 's-seen', name: 'seen' }, { id: 's-unseen', name: 'unseen' }])
    await activateSession(ctx!.page, 'seen')
    for (const id of ids) {
        expect((await input(id, { text: 'echo BEFORE-$((1+1))' })).status).toBe(200)
        await expect.poll(() => tail(id), { timeout: 20_000 }).toContain('BEFORE-2')
    }
    const daemon = await killDaemon(api, ids)
    for (const id of ids) {
        expect((await api('GET', `/v1/sessions/${id}`)).json, id).toMatchObject({ state: 'exited', hostLost: true })
        const refused = await input(id, { text: `touch '${marker(`lost-${id}`)}'` })
        expect(refused, id).toMatchObject({ status: 409, json: { error: { code: 'host_lost' } } })

        expect(await input(id, { keys: ['enter'] }), id).toMatchObject({ status: 200, json: { id, restarted: true, hostLost: false } })
        expect((await input(id, { text: `echo $$ > '${marker(`pid-${id}`)}'; echo AFTER-$((2+3))` })).status).toBe(200)
        await expect.poll(() => tail(id), { timeout: 20_000 }).toContain('AFTER-5')
        const shell = Number(fs.readFileSync(marker(`pid-${id}`), 'utf8'))
        expect(parentOf(shell), `${id}: its shell runs in the new daemon`).toBe(daemon)
        const text = await tail(id)
        expect(text.indexOf('BEFORE-2'), id).toBeGreaterThanOrEqual(0)
        expect(text.indexOf('BEFORE-2'), id).toBeLessThan(text.indexOf('AFTER-5'))
        expect(fs.existsSync(marker(`lost-${id}`)), id).toBe(false)
    }
})

test('a shell that ended with exit stays ended, for the API as in its terminal', async () => {
    test.setTimeout(60_000)
    const { api, input } = await launch([{ id: 's-exit', name: 'exit' }])
    await activateSession(ctx!.page, 'exit')
    expect((await input('s-exit', { text: 'exit' })).status).toBe(200)
    await expect.poll(async () => (await api('GET', '/v1/sessions/s-exit')).json, { timeout: 20_000 }).toMatchObject({ state: 'exited', hostLost: false })
    expect(await input('s-exit', { keys: ['enter'] })).toMatchObject({ status: 409, json: { error: { code: 'exited' } } })
    await writeToTerminal(ctx!.page, 's-exit', '\r')
    await ctx!.page.waitForTimeout(1_500)
    expect((await api('GET', '/v1/sessions/s-exit')).json.state).toBe('exited')
})

test("an agent's session comes back as a shell, says so, and runs no line sent to the agent before that", async () => {
    test.setTimeout(110_000)
    const { api, input, tail, marker } = await launch([{ id: 's-agent', name: 'agent', cliToolName: 'claude', cliSessionId: CONVERSATION }])
    await expect.poll(() => fs.existsSync(marker('starts')), { timeout: 20_000 }).toBe(true)
    await expect.poll(async () => (await api('GET', '/v1/sessions/s-agent')).json.state, { timeout: 20_000 }).toBe('idle')
    const starts = fs.readFileSync(marker('starts'), 'utf8')
    await killDaemon(api, ['s-agent'])

    expect(await input('s-agent', { keys: ['enter'], requireAgent: true })).toMatchObject({ status: 409, json: { error: { code: 'host_lost' } } })
    // five at once: one starts the shell, and what came with it goes to no shell
    const [first, ...rest] = await Promise.all([
        input('s-agent', { keys: ['enter'] }),
        ...[1, 2, 3, 4].map((n) => input('s-agent', { text: `touch '${marker(`ran-${n}`)}'` }))
    ])
    expect(first).toMatchObject({ status: 200, json: { restarted: true, note: expect.stringContaining('agent') } })
    expect(rest.map((one) => one.status)).toEqual([409, 409, 409, 409])
    expect(await input('s-agent', { text: `touch '${marker('ran-later')}'`, requireAgent: true })).toMatchObject({ status: 409, json: { error: { code: 'no_foreground' } } })

    expect(await input('s-agent', { text: `touch '${marker('ran-words')}'` })).toMatchObject({ status: 409, json: { error: { code: 'no_foreground' } } })

    // the app typed nothing into it either, and the shell reads: Enter in the terminal does the same
    expect((await input('s-agent', { text: 'echo SHELL-$((3+4))', force: true })).status).toBe(200)
    await expect.poll(() => tail('s-agent'), { timeout: 20_000 }).toContain('SHELL-7')
    expect(fs.readFileSync(marker('starts'), 'utf8')).toBe(starts)
    expect(fs.readdirSync(root).filter((name) => name.startsWith('ran-'))).toEqual([])
})
