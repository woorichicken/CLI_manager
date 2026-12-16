import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT } from './helpers'

/**
 * T440 (app) — POST /v1/plugins/:id/restart reloads open plugin panels (tab and split pane)
 * after restarting the folder plugin's server, using the same single `plugin-restarted` path
 * as the UI Restart button.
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

test('T440 Electron round-trip: POST /v1/plugins/:id/restart reloads open tab and split pane panels with edited server and HTML', async () => {
    test.setTimeout(120_000)
    const climanagerHome = tempDir('climanager-t440-home-')
    const workspaceDir = tempDir('climanager-t440-ws-')
    const pluginDir = path.join(tempDir('climanager-t440-plugin-'), 'hello-todos')
    fs.cpSync(FIXTURE, pluginDir, { recursive: true })

    ctx = await launchAppWithWorkspaces(
        [{ id: 'ws-t440', name: 'T440', path: workspaceDir, sessions: [{ id: '44000001-0000-4000-8000-000000000001', name: 'T440 shell' }] }],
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

    const postRestart = async (): Promise<{ status: number; json: { id: string; state: string; reason: string | null } }> => {
        const res = await fetch(`${discovery.url}/v1/plugins/hello-todos/restart`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${discovery.token}`, 'X-Client-Name': 't440-e2e' }
        })
        const text = await res.text()
        return { status: res.status, json: JSON.parse(text) }
    }

    // Open the folder plugin's tab
    const headerButton = page.locator('[data-plugin-header-button="hello-todos"]')
    await expect(headerButton).toBeVisible({ timeout: 15_000 })
    await headerButton.click()

    const tabPage = page.locator('[data-plugin-tab-page="hello-todos"]')
    await expect(tabPage).toBeVisible({ timeout: 15_000 })
    const tabFrame = page.frameLocator('[data-plugin-tab-page="hello-todos"] [data-plugin-frame="hello-todos"]')
    await expect(tabFrame.locator('h1')).toHaveText('Todos', { timeout: 15_000 })
    await expect(tabFrame.locator('[data-todo="t1"]')).toHaveText('Write the release notes', { timeout: 15_000 })

    // Edit both panel HTML and server.js on disk, then restart via Control API
    const htmlPath = path.join(pluginDir, 'panel/index.html')
    const serverPath = path.join(pluginDir, 'server.js')
    fs.writeFileSync(htmlPath, fs.readFileSync(htmlPath, 'utf8').replace('<h1>Todos</h1>', '<h1>Todos v2</h1>'))
    fs.writeFileSync(serverPath, fs.readFileSync(serverPath, 'utf8').replace("'Write the release notes'", "'Write the release notes (v2)'"))

    const res1 = await postRestart()
    expect(res1.status).toBe(200)
    expect(res1.json).toEqual({ id: 'hello-todos', state: 'running', reason: null })

    // The already-open tab frame must reload and display both the edited panel text and new server output
    await expect(tabFrame.locator('h1')).toHaveText('Todos v2', { timeout: 5_000 })
    await expect(tabFrame.locator('[data-todo="t1"]')).toHaveText('Write the release notes (v2)', { timeout: 5_000 })

    // Move to split pane and verify API restart also reloads an open split pane
    await tabPage.getByTestId('plugin-tab-beside').click()
    const splitPane = page.locator('[data-plugin-pane="hello-todos"]')
    await expect(splitPane).toBeVisible({ timeout: 15_000 })
    const splitFrame = page.frameLocator('[data-plugin-pane="hello-todos"] [data-plugin-frame="hello-todos"]')
    await expect(splitFrame.locator('h1')).toHaveText('Todos v2', { timeout: 15_000 })

    fs.writeFileSync(htmlPath, fs.readFileSync(htmlPath, 'utf8').replace('<h1>Todos v2</h1>', '<h1>Todos v3</h1>'))
    fs.writeFileSync(serverPath, fs.readFileSync(serverPath, 'utf8').replace("'Write the release notes (v2)'", "'Write the release notes (v3)'"))

    const res2 = await postRestart()
    expect(res2.status).toBe(200)
    expect(res2.json).toEqual({ id: 'hello-todos', state: 'running', reason: null })

    await expect(splitFrame.locator('h1')).toHaveText('Todos v3', { timeout: 5_000 })
    await expect(splitFrame.locator('[data-todo="t1"]')).toHaveText('Write the release notes (v3)', { timeout: 5_000 })

    // UI Restart button still reloads once via the same plugin-restarted path
    fs.writeFileSync(htmlPath, fs.readFileSync(htmlPath, 'utf8').replace('<h1>Todos v3</h1>', '<h1>Todos v4</h1>'))
    fs.writeFileSync(serverPath, fs.readFileSync(serverPath, 'utf8').replace("'Write the release notes (v3)'", "'Write the release notes (v4)'"))
    await splitPane.getByTestId('plugin-pane-restart').click()
    await expect(splitFrame.locator('h1')).toHaveText('Todos v4', { timeout: 10_000 })
    await expect(splitFrame.locator('[data-todo="t1"]')).toHaveText('Write the release notes (v4)', { timeout: 10_000 })
})
