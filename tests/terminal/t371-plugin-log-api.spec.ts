import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT } from './helpers'

/**
 * T371 (app) — real Electron round-trip for the plugin log API (decision 0016):
 *   sandboxed `climanager-plugin://` iframe (console.error + uncaught throw)
 *   → bridge postMessage → PluginPanelView → IPC → PluginManager
 *   → GET /v1/plugins & GET /v1/plugins/:id/log (with frame token URL stripped)
 */

const FIXTURE = path.join(REPO_ROOT, 'tests/fixtures/plugins/hello-todos')

interface Discovery {
    url: string
    token: string
}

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
        const closed = await Promise.race([
            closeApp(done).then(() => true),
            new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 20_000))
        ])
        if (!closed) {
            done.app.process().kill('SIGKILL')
            fs.rmSync(done.userDataDir, { recursive: true, force: true })
        }
    }
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

test('T371 Electron round-trip: panel console.error and uncaught throw reach GET /v1/plugins/:id/log without leaking frame token', async () => {
    test.setTimeout(120_000)
    const climanagerHome = tempDir('climanager-t371-home-')
    const workspaceDir = tempDir('climanager-t371-ws-')
    const pluginDir = path.join(tempDir('climanager-t371-plugin-'), 'hello-todos')
    fs.cpSync(FIXTURE, pluginDir, { recursive: true })

    const stamp = String(Date.now())
    const consoleMarker = `T371-E2E-${stamp}`
    const throwMarker = `T371-E2E-THROW-${stamp}`
    const htmlPath = path.join(pluginDir, 'panel/index.html')
    const injected = `<script>\nconsole.error(${JSON.stringify(consoleMarker)})\nsetTimeout(function () { throw new Error(${JSON.stringify(throwMarker)}) }, 0)\n</script>\n</body>`
    fs.writeFileSync(htmlPath, fs.readFileSync(htmlPath, 'utf8').replace('</body>', injected))

    ctx = await launchAppWithWorkspaces(
        [{ id: 'ws-t371', name: 'T371', path: workspaceDir, sessions: [{ id: '37100001-0000-4000-8000-000000000001', name: 'T371 shell' }] }],
        {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { CLIMANAGER_HOME: climanagerHome },
            config: {
                plugins: {
                    enabled: true,
                    list: [{ id: 'hello-todos', source: { kind: 'folder', path: pluginDir }, dir: pluginDir, enabled: true, installedAt: 1 }]
                }
            }
        }
    )
    const { page } = ctx

    const discoveryPath = path.join(climanagerHome, 'control-api.json')
    await expect.poll(() => fs.existsSync(discoveryPath), { timeout: 15_000 }).toBe(true)
    const discovery = JSON.parse(fs.readFileSync(discoveryPath, 'utf8')) as Discovery

    const api = async <T = unknown>(route: string): Promise<{ status: number; json: T }> => {
        const res = await fetch(discovery.url + route, {
            headers: { Authorization: `Bearer ${discovery.token}`, 'X-Client-Name': 't371-e2e' }
        })
        const text = await res.text()
        return { status: res.status, json: (text ? JSON.parse(text) : null) as T }
    }

    // wait until the plugin is running and open its panel tab
    const headerButton = page.locator('[data-plugin-header-button="hello-todos"]')
    await expect(headerButton).toBeVisible({ timeout: 15_000 })
    await headerButton.click()

    const iframe = page.locator('iframe[data-plugin-frame="hello-todos"]')
    await expect(iframe).toBeVisible({ timeout: 15_000 })
    const frameSrc = (await iframe.getAttribute('src')) ?? ''
    const tokenMatch = /^climanager-plugin:\/\/plugin\/([^/]+)\//.exec(frameSrc)
    expect(tokenMatch, `unexpected panel src: ${frameSrc}`).not.toBeNull()
    const frameToken = tokenMatch![1]

    // verify the panel still runs normally inside its opaque sandbox
    const panelFrame = page.frameLocator('iframe[data-plugin-frame="hello-todos"]')
    await expect(panelFrame.locator('body')).toHaveAttribute('data-loaded', '3', { timeout: 15_000 })
    await expect(panelFrame.locator('#probe')).toContainText('api:blocked origin:null')

    // both [panel] lines (console.error + uncaught throw) must arrive in GET /v1/plugins/hello-todos/log
    type LogPayload = { id: string; name: string; state: string; reason: string | null; total: number; lines: string[] }
    await expect
        .poll(
            async () => {
                const res = await api<LogPayload>('/v1/plugins/hello-todos/log')
                if (res.status !== 200) return false
                const lines = res.json.lines
                return (
                    lines.some((line) => line.startsWith('[panel] ') && line.includes(consoleMarker)) &&
                    lines.some((line) => line.startsWith('[panel] ') && line.includes(throwMarker))
                )
            },
            { timeout: 15_000 }
        )
        .toBe(true)

    const logRes = await api<LogPayload>('/v1/plugins/hello-todos/log')
    expect(logRes.status).toBe(200)
    expect(logRes.json).toMatchObject({ id: 'hello-todos', name: 'Hello Todos', state: 'running', reason: null })
    const lines = logRes.json.lines
    expect(lines).toContain('hello-todos server started')
    expect(lines).toContain(`[panel] ${consoleMarker}`)
    expect(lines.some((line) => line.startsWith('[panel] ') && line.includes(throwMarker) && line.includes('panel/index.html:'))).toBe(true)
    for (const line of lines) {
        expect(line).not.toContain('climanager-plugin://')
        expect(line).not.toContain(frameToken)
    }

    const listRes = await api<{ enabled: boolean; plugins: Array<{ id: string; state: string; logCount: number }> }>('/v1/plugins')
    expect(listRes.status).toBe(200)
    expect(listRes.json.enabled).toBe(true)
    const entry = listRes.json.plugins.find((p) => p.id === 'hello-todos')
    expect(entry).toMatchObject({ id: 'hello-todos', state: 'running' })
    expect(entry!.logCount).toBeGreaterThanOrEqual(3)
})
