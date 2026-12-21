import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT } from './helpers'

/**
 * T743 (app) — an agent installs a plugin through the Control API in the real app: POST /v1/plugins/install opens the
 * approval dialog over whatever is on screen (nothing kept on Cancel), the person's Install keeps it and starts it, then
 * POST …/restart · disable · enable change what the app shows (its header button).
 */

const FIXTURE = path.join(REPO_ROOT, 'tests/fixtures/plugins/hello-todos')

let ctx: LaunchResult | null = null
const tempDirs: string[] = []
const tempDir = (prefix: string): string => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
    tempDirs.push(dir)
    return dir
}

test.afterEach(async () => {
    if (ctx) {
        const done = ctx
        ctx = null
        const closed = await Promise.race([closeApp(done).then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 20_000))])
        if (!closed) {
            done.app.process().kill('SIGKILL')
            fs.rmSync(done.userDataDir, { recursive: true, force: true })
        }
    }
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

test('T743 agent install request → person approves in the dialog → restart · disable · enable over the API', async () => {
    test.setTimeout(120_000)
    const climanagerHome = tempDir('climanager-t743-home-')
    const workspaceDir = tempDir('climanager-t743-ws-')
    const pluginDir = path.join(tempDir('climanager-t743-plugin-'), 'hello-todos')
    fs.cpSync(FIXTURE, pluginDir, { recursive: true })
    const otherDir = path.join(tempDir('climanager-t743-other-'), 'other-todos')
    fs.cpSync(FIXTURE, otherDir, { recursive: true })
    const otherManifest = path.join(otherDir, 'climanager-plugin.json')
    fs.writeFileSync(otherManifest, JSON.stringify({ ...JSON.parse(fs.readFileSync(otherManifest, 'utf8')), id: 'other-todos', name: 'Other Todos' }, null, 2))

    ctx = await launchAppWithWorkspaces(
        [{ id: 'ws-t743', name: 'T743', path: workspaceDir, sessions: [{ id: '74300001-0000-4000-8000-000000000001', name: 'T743 shell' }] }],
        {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { CLIMANAGER_HOME: climanagerHome },
            config: { plugins: { enabled: true, list: [] } }
        }
    )
    const { page } = ctx
    const discoveryPath = path.join(climanagerHome, 'control-api.json')
    await expect.poll(() => fs.existsSync(discoveryPath), { timeout: 15_000 }).toBe(true)
    const discovery = JSON.parse(fs.readFileSync(discoveryPath, 'utf8')) as { url: string; token: string }
    const api = async (method: 'GET' | 'POST', route: string, body?: unknown) => {
        const res = await fetch(discovery.url + route, {
            method,
            headers: { Authorization: `Bearer ${discovery.token}`, 'X-Client-Name': 't743-e2e', 'Content-Type': 'application/json' },
            body: body === undefined ? undefined : JSON.stringify(body)
        })
        const text = await res.text()
        return { status: res.status, json: text ? JSON.parse(text) : null }
    }
    const plugins = async () => ((await api('GET', '/v1/plugins')).json as { plugins: Array<{ id: string; state: string; enabled: boolean }> }).plugins

    const dialog = page.getByTestId('plugin-install-dialog')

    // Cancel keeps nothing
    const asked = await api('POST', '/v1/plugins/install', { folder: otherDir })
    expect(asked.status).toBe(202)
    expect(asked.json).toMatchObject({ status: 'awaiting_approval', id: 'other-todos' })
    await expect(dialog).toBeVisible({ timeout: 10_000 })
    await expect(dialog).toContainText('Install Other Todos')
    await expect(dialog.getByTestId('plugin-install-asked-by-agent')).toBeVisible()
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(dialog).toBeHidden()
    expect(await plugins()).toEqual([])

    // Install keeps it and starts it
    expect((await api('POST', '/v1/plugins/install', { folder: pluginDir })).status).toBe(202)
    await expect(dialog).toContainText('Install Hello Todos')
    await dialog.getByTestId('plugin-install-approve').click()
    await expect(dialog).toBeHidden()
    await expect.poll(async () => (await plugins()).map((p) => `${p.id}:${p.state}`), { timeout: 15_000 }).toEqual(['hello-todos:running'])
    const headerButton = page.locator('[data-plugin-header-button="hello-todos"]')
    await expect(headerButton).toBeVisible({ timeout: 15_000 })

    const logLines = async () => (await api('GET', '/v1/plugins/hello-todos/log')).json.lines as string[]
    await expect.poll(logLines, { timeout: 15_000 }).toContain('hello-todos server started')
    expect(await page.evaluate(() => window.api.logPluginPanelError('hello-todos', 'T743-BEFORE-RESTART'))).toBe(true)
    expect(await logLines()).toContain('[panel] T743-BEFORE-RESTART')
    const restarted = await api('POST', '/v1/plugins/hello-todos/restart')
    expect(restarted.status).toBe(200)
    // a new process with a new log: the line from before is gone and the new start is there
    await expect.poll(logLines, { timeout: 15_000 }).toContain('hello-todos server started')
    expect(await logLines()).not.toContain('[panel] T743-BEFORE-RESTART')

    const off = await api('POST', '/v1/plugins/hello-todos/disable')
    expect(off.json).toMatchObject({ enabled: false, state: 'off' })
    await expect(headerButton).toBeHidden({ timeout: 10_000 })

    expect((await api('POST', '/v1/plugins/hello-todos/enable')).status).toBe(200)
    await expect(headerButton).toBeVisible({ timeout: 15_000 })
    await expect.poll(async () => (await plugins())[0].state, { timeout: 15_000 }).toBe('running')
})
