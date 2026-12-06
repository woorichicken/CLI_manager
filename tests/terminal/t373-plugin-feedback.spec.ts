import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { activateSession, closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, waitForBufferText, writeToTerminal } from './helpers'

/**
 * T373 (app) — plugin panel feedback (decision 0016, amended 2026-12-06):
 *   tab header button → pick an element inside the sandboxed panel → one line → Save
 *   → a 0600 file under userData/plugin-feedback/<id>/ and the same item from GET /v1/plugins/:id/feedback
 *   → the list: Edit · Delete · an agent's working/done (with its note) followed without a click
 *   → the panel's own `window.climanager.feedback.open()` starts the same pick.
 */

const FIXTURE = path.join(REPO_ROOT, 'tests/fixtures/plugins/hello-todos')
const SHOTS = process.env.T373_SHOTS ?? ''
const LABEL = process.env.T373_LABEL ?? 'after'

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

const shot = async (page: Page, name: string): Promise<void> => {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.screenshot({ path: path.join(SHOTS, `${LABEL}-${name}.png`) })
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

test('T373 pick a spot in the panel, save one line, an agent reads it and marks it done', async () => {
    test.setTimeout(180_000)
    const climanagerHome = tempDir('climanager-t373-home-')
    const workspaceDir = tempDir('climanager-t373-ws-')
    const pluginDir = path.join(tempDir('climanager-t373-plugin-'), 'hello-todos')
    fs.cpSync(FIXTURE, pluginDir, { recursive: true })
    // the panel's own button: `window.climanager.feedback.open()` — one line for a plugin author
    const htmlPath = path.join(pluginDir, 'panel/index.html')
    fs.writeFileSync(
        htmlPath,
        fs.readFileSync(htmlPath, 'utf8').replace('</body>', '<button id="own-feedback" onclick="window.climanager.feedback.open()">Feedback</button>\n</body>')
    )

    ctx = await launchAppWithWorkspaces(
        [{ id: 'ws-t373', name: 'T373', path: workspaceDir, sessions: [{ id: '37300001-0000-4000-8000-000000000001', name: 'plugin dev' }] }],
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
    const { page, userDataDir } = ctx
    await page.setViewportSize({ width: 1280, height: 800 })

    const discoveryPath = path.join(climanagerHome, 'control-api.json')
    await expect.poll(() => fs.existsSync(discoveryPath), { timeout: 15_000 }).toBe(true)
    const discovery = JSON.parse(fs.readFileSync(discoveryPath, 'utf8')) as Discovery
    const api = async <T = unknown>(route: string, init: { method?: string; body?: unknown; caller?: string } = {}): Promise<{ status: number; json: T }> => {
        const res = await fetch(discovery.url + route, {
            method: init.method ?? 'GET',
            headers: {
                Authorization: `Bearer ${discovery.token}`,
                'X-Client-Name': 't373-e2e',
                ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
                ...(init.caller ? { 'X-Caller-Session': init.caller } : {})
            },
            body: init.body !== undefined ? JSON.stringify(init.body) : undefined
        })
        const text = await res.text()
        return { status: res.status, json: (text ? JSON.parse(text) : null) as T }
    }

    // open the plugin's tab
    const headerButton = page.locator('[data-plugin-header-button="hello-todos"]')
    await expect(headerButton).toBeVisible({ timeout: 15_000 })
    await headerButton.click()
    const iframe = page.locator('iframe[data-plugin-frame="hello-todos"]')
    await expect(iframe).toBeVisible({ timeout: 15_000 })
    const panel = page.frameLocator('iframe[data-plugin-frame="hello-todos"]')
    await expect(panel.locator('body')).toHaveAttribute('data-loaded', '3', { timeout: 15_000 })
    await shot(page, 'tab')

    // ① the tab header's feedback button (Reload's left), no badge yet: with nothing kept it starts picking at once
    const button = page.locator('[data-testid="plugin-tab-feedback"]')
    await expect(button).toBeVisible()
    await expect(button.locator('[data-feedback-badge]')).toHaveCount(0)
    const reload = page.locator('[data-testid="plugin-tab-reload"]')
    expect((await button.boundingBox())!.x).toBeLessThan((await reload.boundingBox())!.x)
    await button.click()
    await expect(page.locator('[data-plugin-feedback-picking="hello-todos"]')).toBeVisible()

    // ② hover then click the first todo with the real mouse (the frame is an opaque origin: the host never reads its DOM)
    const firstTodo = panel.locator('#list > li').first()
    const box = (await firstTodo.boundingBox())!
    await page.mouse.move(box.x + 20, box.y + box.height / 2)
    await expect(page.locator('[data-plugin-feedback-hover]')).toBeVisible()
    await page.mouse.click(box.x + 20, box.y + box.height / 2)
    const sheet = page.locator('[data-plugin-feedback-sheet]')
    await expect(sheet).toBeVisible()
    await expect(page.locator('[data-plugin-feedback-spot]')).toBeVisible()
    await expect(sheet).toContainText('Hello Todos · #list > li:nth-child(1)')
    await expect(sheet).toContainText('/v1/plugins/hello-todos/feedback')
    // the click was swallowed: the panel saw no click on the todo (it would not navigate anyway — the frame is still there)
    await expect(panel.locator('body')).toHaveAttribute('data-loaded', '3')
    const input = page.locator('[data-testid="plugin-feedback-input"]')
    await expect(input).toBeFocused()
    await input.fill('Show the due date next to each todo')
    await shot(page, 'sheet')
    await page.locator('[data-testid="plugin-feedback-save"]').click()
    await expect(sheet).toHaveCount(0)
    await expect(page.locator('[data-plugin-feedback-picking]')).toHaveCount(0)
    await expect(button.locator('[data-feedback-badge]')).toHaveText('1')

    // ③ on disk: userData/plugin-feedback/hello-todos/<id>.json, 0600 in a 0700 folder
    const folder = path.join(userDataDir, 'plugin-feedback', 'hello-todos')
    await expect.poll(() => (fs.existsSync(folder) ? fs.readdirSync(folder).filter((f) => f.endsWith('.json')).length : 0)).toBe(1)
    expect(fs.statSync(folder).mode & 0o777).toBe(0o700)
    const file = fs.readdirSync(folder).find((f) => f.endsWith('.json'))!
    expect(fs.statSync(path.join(folder, file)).mode & 0o777).toBe(0o600)
    const kept = JSON.parse(fs.readFileSync(path.join(folder, file), 'utf8'))
    expect(kept).toMatchObject({
        status: 'open',
        text: 'Show the due date next to each todo',
        target: { selector: '#list > li:nth-child(1)', text: 'Write the release notes' },
        version: { version: '0.1.0', source: { kind: 'folder', path: pluginDir } }
    })
    expect(kept.log).toContain('hello-todos server started')
    // the picture of the spot is best effort (a hidden test window may give none); when kept it is 0600 beside the item
    console.log(`T373 capture kept: ${kept.capture}`)
    if (kept.capture) expect(fs.statSync(path.join(folder, `${kept.id}.png`)).mode & 0o777).toBe(0o600)
    // the plugin's own folder holds nothing new
    expect(fs.existsSync(path.join(pluginDir, '.feedback'))).toBe(false)

    // ④ the agent reads the same item
    type Item = { id: string; status: string; text: string; target: { selector: string; text: string }; log: string[]; working: { by: string } | null; done: { note: string } | null; capturePath: string | null }
    const listed = await api<{ id: string; enabled: boolean; total: number; items: Item[] }>('/v1/plugins/hello-todos/feedback?open=1')
    expect(listed.status).toBe(200)
    expect(listed.json).toMatchObject({ id: 'hello-todos', enabled: true, total: 1 })
    expect(listed.json.items[0]).toMatchObject({ id: kept.id, status: 'open', text: 'Show the due date next to each todo', target: { selector: '#list > li:nth-child(1)' } })
    const fid = kept.id as string

    // ⑤ the list: the same button opens it now; Edit keeps the row, changes the words
    await button.click()
    const list = page.locator('[data-plugin-feedback-list="hello-todos"]')
    await expect(list).toBeVisible()
    const row = list.locator(`[data-plugin-feedback-row="${fid}"]`)
    await expect(row).toHaveAttribute('data-status', 'open')
    await expect(row).toContainText('#list > li:nth-child(1)')
    await row.locator('[data-testid="plugin-feedback-edit"]').click()
    const editInput = row.locator('[data-testid="plugin-feedback-edit-input"]')
    await expect(editInput).toBeFocused()
    await editInput.fill('Show the due date next to each todo, in grey')
    await editInput.press('Enter')
    await expect(row).toContainText('Show the due date next to each todo, in grey')
    await expect.poll(() => JSON.parse(fs.readFileSync(path.join(folder, file), 'utf8')).text).toBe('Show the due date next to each todo, in grey')

    // ⑥ the agent picks it up and marks it done — the list follows without a click
    const caller = '37300001-0000-4000-8000-000000000001'
    expect((await api(`/v1/plugins/hello-todos/feedback/${fid}/working`, { method: 'POST', caller })).status).toBe(200)
    await expect(row).toHaveAttribute('data-status', 'working')
    await expect(row).toContainText('Agent working')
    await expect(row).toContainText('plugin dev')
    const done = await api<Item>(`/v1/plugins/hello-todos/feedback/${fid}/done`, { method: 'POST', caller, body: { note: 'Added a grey due date — check and Reopen if not right' } })
    expect(done.status).toBe(200)
    await expect(row).toHaveAttribute('data-status', 'done')
    await expect(row).toContainText('Added a grey due date — check and Reopen if not right')
    await expect(row.locator('[data-testid="plugin-feedback-reopen"]')).toBeVisible()
    await expect(button.locator('[data-feedback-badge]')).toHaveCount(0)
    expect((await api<{ total: number }>('/v1/plugins/hello-todos/feedback?open=1')).json.total).toBe(0)
    await shot(page, 'list')

    // ⑦ Show spot: the box comes back over the todo
    await row.locator('[data-testid="plugin-feedback-show"]').click()
    await expect(page.locator('[data-plugin-feedback-spot]')).toBeVisible()

    // ⑧ Delete asks twice, then the file and the API item are gone
    const del = row.locator('[data-testid="plugin-feedback-delete"]')
    await del.click()
    await expect(del).toHaveAttribute('data-state', 'confirm')
    await del.click()
    await expect(row).toHaveCount(0)
    await expect.poll(() => fs.readdirSync(folder).filter((f) => f.endsWith('.json')).length).toBe(0)
    expect((await api<{ total: number }>('/v1/plugins/hello-todos/feedback')).json.total).toBe(0)
    await page.locator('[data-testid="plugin-feedback-list-close"]').click()
    await expect(list).toHaveCount(0)

    // ⑨ the panel's own button calls window.climanager.feedback.open(): the same pick, Esc cancels it
    await panel.locator('#own-feedback').click()
    await expect(page.locator('[data-plugin-feedback-picking="hello-todos"]')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator('[data-plugin-feedback-picking]')).toHaveCount(0)

    // review picture only: the list with all three states, as the mockup draws it
    if (SHOTS) {
        const seed = (id: string, at: number, extra: Record<string, unknown>): void =>
            fs.writeFileSync(
                path.join(folder, `${id}.json`),
                JSON.stringify({ id, text: '', target: { selector: '', text: '' }, capture: false, log: [], version: kept.version, createdAt: at, updatedAt: at, working: null, done: null, ...extra }),
                { mode: 0o600 }
            )
        const now = Date.now()
        seed('fb-seed00000001', now - 2 * 60_000, { status: 'open', text: 'Show the due date next to each todo', target: { selector: '#list > li:nth-child(1)', text: 'Write the release notes' } })
        seed('fb-seed00000002', now - 10 * 60_000, { status: 'open', text: 'Title wraps badly on narrow panes', target: { selector: 'h1', text: 'Todos' } })
        seed('fb-seed00000003', now - 60 * 60_000, { status: 'done', text: 'Empty list shows nothing', target: { selector: '#list', text: '' }, done: { by: 'plugin dev', note: 'added "No todos yet" — check and Reopen if not right', at: now - 50 * 60_000 } })
        // an agent's pick-up is what tells the window to read the folder again
        expect((await api('/v1/plugins/hello-todos/feedback/fb-seed00000002/working', { method: 'POST', caller })).status).toBe(200)
        await expect(button.locator('[data-feedback-badge]')).toHaveText('2')
        await button.click()
        await expect(list.locator('[data-plugin-feedback-row]')).toHaveCount(3)
        await shot(page, 'list-mixed')
    }
})

test('T373 split pane: pick and save inside the pane; Esc in the terminal beside it reaches the terminal; a tab behind ignores feedback.open()', async () => {
    test.setTimeout(180_000)
    const sessionId = '37300002-0000-4000-8000-000000000002'
    const workspaceDir = tempDir('climanager-t373b-ws-')
    const pluginDir = path.join(tempDir('climanager-t373b-plugin-'), 'hello-todos')
    fs.cpSync(FIXTURE, pluginDir, { recursive: true })
    const htmlPath = path.join(pluginDir, 'panel/index.html')
    fs.writeFileSync(
        htmlPath,
        fs.readFileSync(htmlPath, 'utf8').replace('</body>', '<button id="own-feedback" onclick="window.climanager.feedback.open()">Feedback</button>\n</body>')
    )
    ctx = await launchAppWithWorkspaces(
        [{ id: 'ws-t373b', name: 'T373B', path: workspaceDir, sessions: [{ id: sessionId, name: 'pane dev' }] }],
        {
            config: {
                plugins: {
                    enabled: true,
                    list: [{ id: 'hello-todos', source: { kind: 'folder', path: pluginDir }, dir: pluginDir, enabled: true, installedAt: 1 }]
                }
            }
        }
    )
    const { page } = ctx
    await page.setViewportSize({ width: 1280, height: 800 })
    await activateSession(page, 'pane dev')
    await writeToTerminal(page, sessionId, 'stty -icanon -iexten -isig -echo; echo T373$((1+1))READY; cat -v\r')
    await waitForBufferText(page, sessionId, 'T3732READY', 15_000)

    // the plugin as a split pane beside the session
    await page.getByTestId('plugins-header-button').click()
    await page.locator('[data-plugin-panel-open="hello-todos"]').click()
    const pane = page.locator('[data-plugin-pane="hello-todos"]')
    await expect(pane).toBeVisible()
    const panel = page.frameLocator('[data-plugin-pane="hello-todos"] [data-plugin-frame="hello-todos"]')
    await expect(panel.locator('body')).toHaveAttribute('data-loaded', '3', { timeout: 15_000 })
    const paneButton = pane.getByTestId('plugin-pane-feedback')
    await expect(paneButton).toBeVisible()

    // picking in the pane, Esc typed in the terminal beside it goes to the terminal and picking stays
    await paneButton.click()
    const picking = page.locator('[data-plugin-feedback-picking="hello-todos"]')
    await expect(picking).toBeVisible()
    await page.locator(`[data-session-id="${sessionId}"] .xterm-helper-textarea`).focus()
    await page.keyboard.press('Escape')
    await page.keyboard.press('Enter')
    await waitForBufferText(page, sessionId, '^[', 5_000)
    await expect(picking).toBeVisible()
    await paneButton.click()
    await expect(picking).toHaveCount(0)

    // pick a todo in the pane: the sheet sits inside the pane, Save keeps it
    await paneButton.click()
    await expect(picking).toBeVisible()
    const todo = (await panel.locator('#list > li').first().boundingBox())!
    await page.mouse.move(todo.x + 20, todo.y + todo.height / 2)
    await page.mouse.click(todo.x + 20, todo.y + todo.height / 2)
    const sheet = page.locator('[data-plugin-feedback-sheet]')
    await expect(sheet).toBeVisible({ timeout: 10_000 })
    const paneBox = (await pane.boundingBox())!
    const sheetBox = (await sheet.boundingBox())!
    expect(sheetBox.x).toBeGreaterThanOrEqual(paneBox.x)
    expect(sheetBox.x + sheetBox.width).toBeLessThanOrEqual(paneBox.x + paneBox.width + 1)
    expect(sheetBox.y + sheetBox.height).toBeLessThanOrEqual(paneBox.y + paneBox.height + 1)
    await page.getByTestId('plugin-feedback-input').fill('Pane: show the due date')
    await shot(page, 'pane-sheet')
    await page.getByTestId('plugin-feedback-save').click()
    await expect(sheet).toHaveCount(0)
    await expect(paneButton.locator('[data-feedback-badge]')).toHaveText('1')

    // as a tab sent behind: the panel's own feedback.open() starts nothing; in front again, nothing is being picked
    await pane.getByTestId('plugin-pane-tab').click()
    const pageTab = page.locator('[data-page-tab="hello-todos"]')
    await expect(pageTab).toBeVisible()
    const tabPanel = page.frameLocator('iframe[data-plugin-frame="hello-todos"]')
    await expect(tabPanel.locator('body')).toHaveAttribute('data-loaded', '3', { timeout: 15_000 })
    await activateSession(page, 'pane dev')
    await tabPanel.locator('#own-feedback').evaluate((element) => (element as HTMLButtonElement).click())
    await page.waitForTimeout(300)
    await pageTab.click()
    await expect(page.locator('[data-testid="plugin-tab-feedback"]')).toBeVisible()
    await expect(page.locator('[data-plugin-feedback-picking]')).toHaveCount(0)
})
