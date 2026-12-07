import { test, expect, _electron as electron } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, chooseSidebarView, LaunchResult, APP_ROOT } from './helpers'
import { sandbox, type Sandbox } from './fixtures/fake-ssh-host'
import { PtyDaemonClient, ptyDaemonPaths } from '../../src/main/ptyDaemon/PtyDaemonClient'

const electronBinary = require('electron') as unknown as string
const entry = path.join(APP_ROOT, 'out/main/ptyDaemon.js')

/**
 * T407 — QA-07 (qa/pty-daemon-usecases-1207 G27 · G16): a remote session the terminal daemon kept across an app restart.
 * The launcher is not run again for a pty that kept running, so the new app never saw the connection markers it printed:
 * the session stayed «still connecting» for the Control API (409) and later drops and reconnects were not seen either.
 * Fake ssh host (`CLIMANAGER_TEST_SSH`, T237's sandbox), terminal daemon on.
 */

type Discovery = { url: string; token: string }

async function controlApi(home: string): Promise<(method: string, route: string, body?: unknown) => Promise<{ status: number; json: any }>> {
    const file = path.join(home, 'control-api.json')
    await expect.poll(() => fs.existsSync(file), { timeout: 15_000 }).toBe(true)
    return async (method, route, body) => {
        // Read each time: the restarted app writes a new port and token.
        const discovery = JSON.parse(fs.readFileSync(file, 'utf-8')) as Discovery
        const res = await fetch(discovery.url + route, {
            method,
            headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't407' },
            body: body === undefined ? undefined : JSON.stringify(body)
        })
        const text = await res.text()
        return { status: res.status, json: text ? JSON.parse(text) : null }
    }
}

function daemonPid(userDataDir: string): number | null {
    try {
        return Number(fs.readFileSync(path.join(userDataDir, 'pty-daemon', 'daemon.pid'), 'utf8').split('\n')[0]) || null
    } catch {
        return null
    }
}

test.describe('T407 unit: the daemon holds a remote launcher\'s connection state (Orca daemon-create-or-attach-result.ts)', () => {
    const pids: number[] = []
    const dirs: string[] = []
    test.afterEach(() => {
        for (const pid of pids.splice(0)) {
            try {
                process.kill(pid, 'SIGKILL')
            } catch { /* gone */ }
        }
        for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
    })

    test('the attach answer carries the last state the launcher printed, also when its marker came split across reads', async () => {
        const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t407-u-'))
        dirs.push(userData)
        const paths = ptyDaemonPaths(userData)
        const client = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        process.env.CLIMANGER_TEST_USERDATA = userData
        try {
            await client.ensure()
        } finally {
            delete process.env.CLIMANGER_TEST_USERDATA
        }
        pids.push(client.daemon!.pid)
        const osc = (state: string): string => `\\033]6973;climanager-remote;${state}\\007`
        // connecting, connected, then a drop printed in two pieces a moment apart.
        const script = `printf '${osc('connecting')}'; printf '${osc('connected')}'; sleep 0.3; printf '\\033]6973;clima'; sleep 0.3; printf 'nager-remote;waiting:5\\007'; sleep 60`
        const p = await client.spawn({ id: 'r1', file: '/bin/sh', args: ['-c', script], cwd: os.tmpdir(), cols: 80, rows: 24, env: { PATH: process.env.PATH ?? '/usr/bin:/bin', TERM: 'xterm-256color' } })
        pids.push(p.pid)
        await new Promise((resolve) => setTimeout(resolve, 1_500))
        const other = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        const taken = await other.attach('r1')
        expect(taken?.attach.remote).toMatchObject({ state: 'waiting', retryIn: 5, everConnected: true })
        taken?.pty.confirmAttached()
        other.disconnect()
        client.disconnect()
    })

    test('a pty that never printed one has none', async () => {
        const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t407-u-'))
        dirs.push(userData)
        const paths = ptyDaemonPaths(userData)
        const client = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        process.env.CLIMANGER_TEST_USERDATA = userData
        try {
            await client.ensure()
        } finally {
            delete process.env.CLIMANGER_TEST_USERDATA
        }
        pids.push(client.daemon!.pid)
        const p = await client.spawn({ id: 'l1', file: '/bin/sh', args: ['-c', 'echo LOCAL; sleep 60'], cwd: os.tmpdir(), cols: 80, rows: 24, env: { PATH: process.env.PATH ?? '/usr/bin:/bin' } })
        pids.push(p.pid)
        const other = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        const taken = await other.attach('l1')
        expect(taken?.attach.remote).toBeUndefined()
        taken?.pty.confirmAttached()
        other.disconnect()
        client.disconnect()
    })
})

test.describe('T407 a remote session kept by the terminal daemon', () => {
    let ctx: LaunchResult | null = null
    const temps: string[] = []
    const leftovers: number[] = []

    test.afterEach(async () => {
        if (ctx) await closeApp(ctx)
        ctx = null
        for (const pid of leftovers.splice(0)) {
            try {
                process.kill(pid, 'SIGKILL')
            } catch { /* gone */ }
        }
        for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
    })

    test('QA-07: after the app restarts it knows the connection — the API can type into it, and a drop and a reconnect show', async () => {
        test.setTimeout(150_000)
        const box: Sandbox = sandbox()
        temps.push(box.root)
        const apiHome = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t407-api-'))
        const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t407-ws-'))
        temps.push(apiHome, folder)
        const env = { CLIMANAGER_HOME: apiHome, CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh') }
        ctx = await launchAppWithWorkspaces([{ id: 'ws-t407', name: 'T407', path: folder, sessions: [] }], {
            settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 }, keepSessionsAcrossRestarts: true },
            env,
            noTerminals: true
        })
        await chooseSidebarView(ctx.page, 'list')
        const api = await controlApi(apiHome)
        const id = (await api('POST', '/v1/sessions', { path: folder, host: 'fakehost', name: 'T407 remote', focus: true })).json.session.id as string
        const markOf = (page: import("@playwright/test").Page) => page.locator(`[data-session-item="${id}"] [data-session-host]`)
        await expect(markOf(ctx.page)).toHaveAttribute('data-remote-state', 'connected', { timeout: 15_000 })
        expect((await api('POST', `/v1/sessions/${id}/input`, { text: 'echo BEFORE-UPDATE' })).status).toBe(200)
        await expect.poll(() => daemonPid(ctx!.userDataDir), { timeout: 10_000 }).not.toBeNull()
        leftovers.push(daemonPid(ctx.userDataDir)!)

        // The app goes away (an update installs, a crash) and comes back; the daemon kept the pty and its launcher.
        const proc = ctx.app.process()
        const gone = new Promise((resolve) => proc.once('exit', resolve))
        proc.kill('SIGKILL')
        await gone
        fs.rmSync(path.join(apiHome, 'control-api.json'), { force: true })
        const again = await electron.launch({
            args: [path.join(APP_ROOT, 'out/main/index.js')],
            env: { ...process.env, CLIMANGER_TEST_USERDATA: ctx.userDataDir, CLIMANGER_TERM_DEBUG: '1', CLIMANGER_TEST_HEADLESS: '1', ...env } as Record<string, string>
        })
        ctx = { ...ctx, app: again, page: await again.firstWindow() }
        await chooseSidebarView(ctx.page, 'list')
        const mark = markOf(ctx.page)
        await expect(mark, 'connected after the restart').toHaveAttribute('data-remote-state', 'connected', { timeout: 20_000 })
        const typed = await api('POST', `/v1/sessions/${id}/input`, { text: 'echo AFTER-UPDATE-$((3*3))' })
        expect(typed.status, JSON.stringify(typed.json)).toBe(200)
        await expect.poll(async () => (await api('GET', `/v1/sessions/${id}/output?mode=tail`)).json?.lines?.join('\n') ?? '', { timeout: 10_000 })
            .toContain('AFTER-UPDATE-9')

        // The connection drops and comes back: both show, as for a session started in this run.
        fs.writeFileSync(path.join(box.root, 'ssh-hold'), '')
        await api('POST', `/v1/sessions/${id}/input`, { text: 'exit 255' })
        await expect(mark).toHaveAttribute('data-remote-state', 'waiting', { timeout: 15_000 })
        expect((await api('POST', `/v1/sessions/${id}/input`, { text: 'echo WHILE-WAITING' })).status).toBe(409)
        fs.rmSync(path.join(box.root, 'ssh-hold'))
        await expect(mark).toHaveAttribute('data-remote-state', 'connected', { timeout: 15_000 })
        expect((await api('POST', `/v1/sessions/${id}/input`, { text: 'echo AFTER-RECONNECT' })).status).toBe(200)
    })
})
