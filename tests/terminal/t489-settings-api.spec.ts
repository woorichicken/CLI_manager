import { test, expect, Page } from '@playwright/test'
import { execFileSync, spawn, type ChildProcess } from 'child_process'
import fs from 'fs'
import net from 'net'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, writeToTerminal, LaunchResult } from './helpers'

/**
 * T489 — settings through the Control API in the app (rule 2026-12-16). `PATCH /v1/settings` saves and applies like
 * Settings › Save: «Keep Sessions Across Restarts» sends the next new pty to the terminal daemon, an open Settings
 * window shows the new value without reopening, and neither its Save nor the status bar's own save puts the old
 * value back. A locked key and a bad value are refused and nothing is written.
 */

const SHOTS = process.env.T489_SHOTS
const LABEL = process.env.T489_LABEL ?? 'after'

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.screenshot({ path: path.join(SHOTS, `${LABEL}-${name}.png`) })
}

const savedSettings = (userDataDir: string): Record<string, any> =>
    (JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8')).settings ?? {}) as Record<string, any>

function parentOf(pid: number): number {
    return Number(execFileSync('ps', ['-o', 'ppid=', '-p', String(pid)]).toString().trim())
}

type Api = (method: string, route: string, body?: unknown) => Promise<{ status: number; json: any }>

async function controlApi(home: string): Promise<Api> {
    const file = path.join(home, 'control-api.json')
    await expect.poll(() => fs.existsSync(file), { timeout: 15_000 }).toBe(true)
    const discovery = JSON.parse(fs.readFileSync(file, 'utf-8')) as { url: string; token: string }
    return async (method, route, body) => {
        const res = await fetch(discovery.url + route, {
            method,
            headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't489' },
            body: body === undefined ? undefined : JSON.stringify(body)
        })
        const text = await res.text()
        return { status: res.status, json: text ? JSON.parse(text) : null }
    }
}

function freePort(): Promise<number> {
    return new Promise((resolve, reject) => {
        const probe = net.createServer()
        probe.listen(0, '127.0.0.1', () => {
            const address = probe.address()
            const port = typeof address === 'object' && address ? address.port : 0
            probe.close(() => resolve(port))
        })
        probe.on('error', reject)
    })
}

test.describe('T489 settings API in the app', () => {
    let ctx: LaunchResult | undefined
    let server: ChildProcess | null = null
    const temps: string[] = []
    const leftovers: number[] = []
    const temp = (prefix: string): string => {
        const made = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
        temps.push(made)
        return made
    }
    test.afterEach(async () => {
        if (ctx) await closeApp(ctx)
        ctx = undefined
        if (server && server.exitCode === null) server.kill('SIGTERM')
        server = null
        for (const pid of leftovers.splice(0)) {
            try {
                process.kill(pid, 'SIGKILL')
            } catch { /* gone */ }
        }
        for (const made of temps.splice(0)) fs.rmSync(made, { recursive: true, force: true })
    })

    test('PATCH turns on Keep Sessions Across Restarts: the open Settings follows, its Save keeps it, the next pty is the daemon\'s', async () => {
        test.setTimeout(150_000)
        const dir = temp('climanger-t489-keep-')
        const manager = path.join(dir, 'manager')
        ctx = await launchAppWithWorkspaces([{ id: 'ws', name: 'T489', path: dir, sessions: [{ id: 's-before', name: 'before' }] }], {
            settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 }, portFilter: { enabled: true, minPort: 3000, maxPort: 9000 } },
            // the switch starts off even when the suite runs with every pty in the daemon
            env: { CLIMANAGER_HOME: manager, CODEX_HOME: path.join(dir, 'codex'), CLIMANAGER_TEST_PTY_DAEMON: '0' }
        })
        const { page, userDataDir } = ctx
        const appPid = ctx.app.process().pid!
        await page.setViewportSize({ width: 1280, height: 860 })
        const api = await controlApi(manager)

        const listed = await api('GET', '/v1/settings')
        expect(listed.status, 'GET /v1/settings exists').toBe(200)
        expect(listed.json.keys.keepSessionsAcrossRestarts).toEqual({ access: 'open' })
        expect(listed.json.keys.agentHooks.access).toBe('locked')
        expect(JSON.stringify(listed.json)).not.toContain(JSON.parse(fs.readFileSync(path.join(manager, 'control-api.json'), 'utf-8')).token)

        await page.locator('button[title^="Settings"]').first().click()
        const modal = page.locator('.w-\\[800px\\]')
        // an unsaved edit in the same window must survive the API change and its Save
        await modal.getByTestId('settings-category-sidebar').click()
        const fontSize = modal.locator('input[type="number"][min="10"][max="18"]')
        await fontSize.fill('16')
        await modal.getByTestId('settings-category-port-monitoring').click()
        const minPort = modal.locator('input[type="number"][min="1"][max="65535"]').first()
        await minPort.fill('4000')
        await modal.getByTestId('settings-category-terminal').click()
        const toggle = modal.locator('[data-setting="keep-sessions-across-restarts"]').getByRole('switch', { name: 'Keep Sessions Across Restarts' })
        await expect(toggle).toHaveAttribute('aria-checked', 'false')
        await shot(page, 'settings-before')

        const hooksBefore = savedSettings(userDataDir).agentHooks
        const locked = await api('PATCH', '/v1/settings', { keepSessionsAcrossRestarts: true, agentHooks: { enabled: true } })
        expect(locked.status).toBe(403)
        expect(locked.json.error).toMatchObject({ code: 'setting_locked', key: 'agentHooks' })
        const bad = await api('PATCH', '/v1/settings', { keepSessionsAcrossRestarts: true, portFilter: { minPort: 9000, maxPort: 10 } })
        expect(bad.status).toBe(400)
        expect(bad.json.error).toMatchObject({ code: 'bad_setting', key: 'portFilter' })
        expect(savedSettings(userDataDir).keepSessionsAcrossRestarts, 'a refused patch writes nothing').not.toBe(true)
        expect(savedSettings(userDataDir).agentHooks).toEqual(hooksBefore)

        const patched = await api('PATCH', '/v1/settings', { keepSessionsAcrossRestarts: true, statusCommand: 'echo t489-status', portFilter: { enabled: false } })
        expect(patched.status, JSON.stringify(patched.json)).toBe(200)
        expect([...patched.json.changed].sort()).toEqual(['keepSessionsAcrossRestarts', 'portFilter', 'statusCommand'])
        expect(savedSettings(userDataDir)).toMatchObject({ keepSessionsAcrossRestarts: true, statusCommand: 'echo t489-status' })
        await expect(toggle, 'the open Settings window follows without reopening').toHaveAttribute('aria-checked', 'true')
        await shot(page, 'settings-after-patch')
        await modal.getByTestId('settings-category-sidebar').click()
        await expect(fontSize, 'the person\'s unsaved edit stays').toHaveValue('16')

        await page.getByRole('button', { name: 'Save', exact: true }).click()
        await expect(modal).toHaveCount(0)
        await page.waitForTimeout(500)
        expect(savedSettings(userDataDir), 'Save in the window opened before the PATCH keeps it').toMatchObject({ keepSessionsAcrossRestarts: true, statusCommand: 'echo t489-status', fontSize: 16 })
        expect(savedSettings(userDataDir).portFilter, 'the API\'s field and the person\'s unsaved field of one object both stay').toEqual({ enabled: false, minPort: 4000, maxPort: 9000 })

        const before = path.join(dir, 'pid-before')
        const after = path.join(dir, 'pid-after')
        await writeToTerminal(page, 's-before', `echo $$ > '${before}'\r`)
        const opened = await api('POST', '/v1/sessions', { path: dir, name: 'T489NEW' })
        const newId: string = opened.json.session?.id ?? opened.json.id
        expect(newId, JSON.stringify(opened.json)).toBeTruthy()
        await expect.poll(async () => (await api('POST', `/v1/sessions/${newId}/input`, { text: `echo $$ > '${after}'` })).status, { timeout: 15_000 }).toBe(200)
        await expect.poll(() => fs.existsSync(after) && fs.existsSync(before), { timeout: 15_000 }).toBe(true)
        const beforePid = Number(fs.readFileSync(before, 'utf8').trim())
        const afterPid = Number(fs.readFileSync(after, 'utf8').trim())
        expect(parentOf(beforePid), 'a pty opened before stays in the app').toBe(appPid)
        const daemonPid = parentOf(afterPid)
        leftovers.push(afterPid, daemonPid)
        expect(daemonPid, 'the new pty is the daemon\'s child').not.toBe(appPid)
        expect(Number(fs.readFileSync(path.join(userDataDir, 'pty-daemon', 'daemon.pid'), 'utf8').split('\n')[0])).toBe(daemonPid)
    })

    test('the window\'s own copy follows: ignoring a port from the status bar does not put old settings back', async () => {
        test.setTimeout(150_000)
        const folder = temp('climanger-t489-srv-')
        const port = await freePort()
        server = spawn(process.execPath, ['-e', `require('http').createServer((q, s) => s.end('ok')).listen(${port}, '127.0.0.1')`], { cwd: folder, stdio: 'ignore' })
        const dir = temp('climanger-t489-copy-')
        const manager = path.join(dir, 'manager')
        ctx = await launchAppWithWorkspaces([{ id: 'ws', name: 'T489B', path: dir, sessions: [{ id: 's-b', name: 'b' }] }], {
            settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 }, portFilter: { enabled: true, minPort: port, maxPort: port } },
            env: { CLIMANAGER_HOME: manager, CODEX_HOME: path.join(dir, 'codex'), CLIMANAGER_TEST_PTY_DAEMON: '0' }
        })
        const { page, userDataDir } = ctx
        await page.setViewportSize({ width: 1280, height: 800 })
        const api = await controlApi(manager)

        const entry = page.locator('span.text-blue-300.font-mono', { hasText: new RegExp(`^${port}$`) })
        await expect.poll(async () => {
            if ((await entry.count()) === 0) await page.locator('button[title="Refresh ports"]').click().catch(() => {})
            return entry.count()
        }, { timeout: 30_000 }).toBe(1)

        const patched = await api('PATCH', '/v1/settings', {
            ignoredProcesses: ['t489-proc'],
            statusCommand: 'echo t489-copy',
            loopDetection: { countMode: 'start' },
            portFilter: { maxPort: port + 1 }
        })
        expect(patched.status, JSON.stringify(patched.json)).toBe(200)
        expect(savedSettings(userDataDir).portFilter).toEqual({ enabled: true, minPort: port, maxPort: port + 1 })
        await expect(page.getByText(`${port}-${port + 1}`), 'the status bar shows the patched filter').toBeVisible()

        await entry.click({ button: 'right' })
        await page.getByTestId('port-menu').getByText(`Ignore Port ${port}`).click()
        await expect.poll(() => savedSettings(userDataDir).ignoredPorts ?? []).toContain(port)
        const after = savedSettings(userDataDir)
        expect(after.ignoredProcesses, 'the status bar saves the window copy whole — the patch must be in it').toEqual(['t489-proc'])
        expect(after.statusCommand).toBe('echo t489-copy')
        expect(after.loopDetection).toMatchObject({ countMode: 'start' })
        expect(after.portFilter).toEqual({ enabled: true, minPort: port, maxPort: port + 1 })
        const loop = await api('GET', '/v1/settings')
        expect(loop.json.settings.loopDetection.countMode).toBe('start')
        await shot(page, 'status-bar-after')
    })
})
