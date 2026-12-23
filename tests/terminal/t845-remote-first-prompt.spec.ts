import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { sandbox } from './fixtures/fake-ssh-host'
import { launchAppWithWorkspaces, closeApp, type LaunchResult, APP_ROOT, REPO_ROOT } from './helpers'

/**
 * T845 — the first words for an agent this Mac just opened on another Mac: the prompt given with `POST /v1/sessions`, and
 * input sent as soon as that call answers. Both reach the agent, once, soon after it is up — also Codex and OpenCode,
 * which have no conversation to be found until their first message. Two real apps as T838; the agents are the mocks under
 * their real names.
 */

// eslint-disable-next-line @typescript-eslint/no-var-requires
const electronBinary = require('electron') as unknown as string
const bridgeEntry = path.join(APP_ROOT, 'out/main/ptyDaemonBridge.js')
const mocks = path.join(REPO_ROOT, 'scripts/mock-cli')
const q = (text: string): string => `'${text.replace(/'/g, `'\\''`)}'`
/** The 20 s an agent that is not recognised is waited for stays out of reach. */
const SOON_MS = 12_000

const agents = {
    claude: `
const id = require('crypto').randomUUID()
fs.mkdirSync(home + '/.claude/sessions', { recursive: true })
fs.mkdirSync(home + '/.claude/projects/-h', { recursive: true })
fs.writeFileSync(home + '/.claude/sessions/' + process.pid + '.json', JSON.stringify({ pid: process.pid, sessionId: id, kind: 'interactive', entrypoint: 'cli' }))
process.argv.push('--transcript', home + '/.claude/projects/-h/' + id + '.jsonl', '--work-ms', '200')
require(${JSON.stringify(path.join(mocks, 'chat-mock.cjs'))})`,
    codex: `
process.argv.push('--agent', 'codex', '--transcript', home + '/codex-' + process.pid + '.jsonl', '--work-ms', '200')
require(${JSON.stringify(path.join(mocks, 'chat-mock.cjs'))})`,
    opencode: `
process.env.OPENCODE_MOCK_WORK_MS = '200'
require(${JSON.stringify(path.join(mocks, 'opencode-mock.cjs'))})`
}

for (const agent of ['claude', 'codex', 'opencode'] as const) {
    test(`T845 the first words for a new ${agent} on another Mac reach it soon`, async () => {
        test.setTimeout(150_000)
        const apps: LaunchResult[] = []
        const temps: string[] = []
        const pids: number[] = []
        const temp = (prefix: string): string => {
            const made = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
            temps.push(made)
            return made
        }
        try {
            const box = sandbox({ tmux: false, apiForward: true })
            temps.push(box.root)
            const program = path.join(box.home, agent)
            fs.writeFileSync(program, `#!${process.execPath}\nconst fs = require('fs')\nconst home = ${JSON.stringify(box.home)}\n${agents[agent]}\n`, { mode: 0o755 })
            fs.writeFileSync(path.join(box.home, '.zshrc'), '')
            const mini = await launchAppWithWorkspaces([{ id: 'ws-mini', path: temp('climanager-t845-mini-'), name: 'Mini work', sessions: [{ id: 'mini-lead', name: 'Mini lead' }] }], {
                env: { HOME: box.home, ZDOTDIR: box.home, CLIMANAGER_HOME: path.join(box.home, '.climanager'), CLIMANAGER_TEST_PTY_DAEMON: '1', XDG_DATA_HOME: '', OPENCODE_DB: '', CODEX_HOME: '' }
            })
            apps.push(mini)
            const pidFile = path.join(mini.userDataDir, 'pty-daemon', 'daemon.pid')
            const daemonPid = (): number => { try { return Number(fs.readFileSync(pidFile, 'utf8').split('\n')[0]) } catch { return 0 } }
            await expect.poll(daemonPid, { timeout: 15_000 }).toBeGreaterThan(0)
            pids.push(daemonPid())
            const macApi = temp('climanager-t845-api-')
            const mac = await launchAppWithWorkspaces([{ id: 'ws-mac', path: temp('climanager-t845-mac-'), name: 'MacBook work', sessions: [{ id: 'mac-boss', name: 'Boss' }] }], {
                settings: { controlApi: { enabled: true, port: 0 } },
                env: {
                    HOME: temp('climanager-t845-home-'), CLIMANAGER_HOME: macApi, CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh'),
                    CLIMANAGER_TEST_REMOTE_BRIDGE: `HOME=${q(box.home)} ELECTRON_RUN_AS_NODE=1 exec ${q(electronBinary)} ${q(bridgeEntry)} --user-data ${q(mini.userDataDir)}`
                },
                config: { remoteHosts: [{ id: 'h-mini', name: 'Mini', target: 'mini-host', enabled: true, runsCliManager: true, createdAt: 1 }] }
            })
            apps.push(mac)
            const file = path.join(macApi, 'control-api.json')
            await expect.poll(() => fs.existsSync(file), { timeout: 15_000 }).toBe(true)
            const { url, token } = JSON.parse(fs.readFileSync(file, 'utf8'))
            const api = async (method: string, route: string, body?: unknown): Promise<{ status: number; json: any }> => {
                const res = await fetch(url + route, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
                return { status: res.status, json: await res.json().catch(() => null) }
            }
            const screen = async (id: string): Promise<string> => JSON.stringify((await api('GET', `/v1/sessions/${id}/output?mode=tail&lines=200`)).json)
            const open = (name: string, more = {}) => api('POST', '/v1/sessions', { workspaceId: 'ws-mac', host: 'Mini', name, command: program, focus: true, ...more })

            const from = Date.now()
            const prompted = await open('with a prompt', { prompt: 'first words' })
            expect(prompted.json).toMatchObject({ promptSent: true })
            expect(Date.now() - from).toBeLessThan(SOON_MS)
            await expect.poll(() => screen(prompted.json.session.id), { timeout: 10_000 }).toContain('ANSWER[1]: first words')

            const again = Date.now()
            const id = (await open('then input')).json.session.id as string
            const send = () => api('POST', `/v1/sessions/${id}/input`, { text: 'quick words' })
            expect((await api('GET', `/v1/sessions/${id}`)).json.state, 'waiting for its agent is not idle').toBe('starting')
            expect(await send(), 'before the agent is up').toMatchObject({ status: 409, json: { error: { code: 'agent_starting', written: false } } })
            await expect.poll(async () => (await send()).status, { timeout: SOON_MS, intervals: [200] }).toBe(200)
            expect(Date.now() - again).toBeLessThan(SOON_MS)
            await expect.poll(() => screen(id), { timeout: 10_000 }).toContain('ANSWER[1]: quick words')
            await mac.page.waitForTimeout(1500)
            expect(await screen(id), 'once').not.toContain('ANSWER[2]')
        } finally {
            for (const ctx of apps.splice(0).reverse()) await closeApp(ctx).catch(() => undefined)
            for (const pid of pids) try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
            for (const made of temps) fs.rmSync(made, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
        }
    })
}
