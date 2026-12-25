import { test, expect, type Page } from '@playwright/test'
import { execFileSync } from 'child_process'
import http from 'http'
import type { AddressInfo } from 'net'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, resizeMainWindow, termText, waitForBufferText } from './helpers'

/**
 * T219 — plugins in the app (decision 0016), end to end:
 *
 *  - off by default: Settings › Plugins shows the switch off, no plugin process, no header button, no `@` group
 *  - install from a folder: the folder picker (main's dialog, replaced) → the approval dialog with its warnings → kept;
 *    still no process until the global switch is on, then exactly one
 *  - Chat `@`: the plugin's group sits between Sessions and Files; picking a row puts its text in the box, sends nothing
 *  - a plugin's own trigger (`mentions.trigger: "&"`): `&` opens a menu of that plugin's rows only, no files or sessions;
 *    the picked row reads blue in the box while it stands word for word (an edited one stops, and does not come back);
 *    the same character inside prose (`A & B`) opens nothing; the `@` menu no longer lists it
 *  - the panel: header button → split pane → the page lists the todos through the bridge; it cannot reach `window.api`
 *    and its origin is opaque
 *  - GitHub: `owner/repo` from a local repository (test mode only) → pinned commit, copy without `.git`; a new commit
 *    → Check for update shows the diff → Update moves the pin
 *  - the panel as a tab (review 11-30): the header menu's row or the split pane's button; the same page and bridge, the
 *    frame guard holds there; one tab per plugin; the session underneath keeps its size; ⌘W closes the tab, not the session;
 *    turning the plugin off closes it. The GitHub field's preview line (repo · ref / refusal)
 *  - a crash: restarted three times, the fourth exit inside a minute turns it off with the reason and the log
 *  - off again: no process, no header button
 *
 * T219_SHOTS=<dir> saves captures (settings, dialog, menu, panel).
 */

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const FIXTURE = path.join(REPO_ROOT, 'tests/fixtures/plugins/hello-todos')
const SESSION = '213a0001-0000-4000-8000-000000000001'

let result: LaunchResult | null = null
test.afterEach(async () => {
    if (result) {
        const done = result
        const closed = await Promise.race([closeApp(done).then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 20_000))])
        if (!closed) {
            done.app.process().kill('SIGKILL')
            fs.rmSync(done.userDataDir, { recursive: true, force: true })
        }
    }
    result = null
})

async function shot(page: Page, name: string): Promise<void> {
    const dir = process.env.T219_SHOTS
    if (!dir) return
    fs.mkdirSync(dir, { recursive: true })
    await page.waitForTimeout(300)
    await page.screenshot({ path: path.join(dir, `${name}.png`) })
}

const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' })

/** Plugin server processes whose entry is under `root` — the count main really started. */
function serverProcesses(root: string): number {
    const out = execFileSync('ps', ['-A', '-o', 'command='], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
    return out.split('\n').filter((line) => line.includes(root) && /server\.(js|ts)\b/.test(line)).length
}

/** Their process ids — a restart is a new one. */
function serverPids(root: string): number[] {
    const out = execFileSync('ps', ['-A', '-o', 'pid=,command='], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
    return out
        .split('\n')
        .filter((line) => line.includes(root) && /server\.(js|ts)\b/.test(line))
        .map((line) => Number(line.trim().split(/\s+/)[0]))
}

/** A local web server that answers the `null` origin and counts what reached it. */
async function countingServer(): Promise<{ origin: string; hits: () => number; close: () => void }> {
    let hits = 0
    const server = http.createServer((_request, response) => {
        hits++
        response.writeHead(200, { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'text/plain' })
        response.end('pong')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, hits: () => hits, close: () => server.close() }
}

const readSettings = (dir: string): { hiddenHeaderButtons?: string[] } =>
    JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')).settings ?? {}
const readStore = (userDataDir: string): { enabled: boolean; list: { id: string; enabled: boolean; dir: string; source: { kind: string; commit?: string } }[] } =>
    JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8')).plugins

test('T219 plugins: off by default, folder and GitHub installs with approval, @ group, panel through the bridge, crash budget', async () => {
    test.setTimeout(240_000)
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t213-')))
    const project = path.join(home, 'project')
    fs.mkdirSync(project, { recursive: true })
    fs.writeFileSync(path.join(project, 'review-notes.txt'), 'x')
    const folderPlugin = path.join(home, 'my-plugins', 'hello-todos')
    fs.cpSync(FIXTURE, folderPlugin, { recursive: true })
    // the panel may reach the origin it declares, and nothing else
    const declared = await countingServer()
    const undeclared = await countingServer()
    const folderManifestFile = path.join(folderPlugin, 'climanager-plugin.json')
    fs.writeFileSync(folderManifestFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(folderManifestFile, 'utf8')), network: [declared.origin] }, null, 2))
    fs.appendFileSync(
        path.join(folderPlugin, 'panel', 'panel.js'),
        `\nconst tryFetch = (url, key) => fetch(url).then((r) => r.text()).then((t) => { document.body.dataset[key] = t }, () => { document.body.dataset[key] = 'blocked' })\n` +
            `tryFetch('${declared.origin}/ping', 'netDeclared')\ntryFetch('${undeclared.origin}/ping', 'netOther')\n`
    )
    // a bundler's node_modules is not counted against the caps, only named
    fs.mkdirSync(path.join(folderPlugin, 'node_modules', 'left-pad'), { recursive: true })
    fs.writeFileSync(path.join(folderPlugin, 'node_modules', 'left-pad', 'index.js'), 'module.exports = 1')
    // the GitHub one: a local repository under <remotes>/acme/gh-todos, another id
    const remotes = path.join(home, 'remotes')
    const repo = path.join(remotes, 'acme', 'gh-todos')
    fs.cpSync(FIXTURE, repo, { recursive: true })
    const manifestFile = path.join(repo, 'climanager-plugin.json')
    const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'))
    // its server is TypeScript: the app's executable as Node strips the types
    fs.renameSync(path.join(repo, 'server.js'), path.join(repo, 'server.ts'))
    fs.writeFileSync(path.join(repo, 'server.ts'), fs.readFileSync(path.join(repo, 'server.ts'), 'utf8').replace('const todos = [', 'const todos: { id: string; label: string; detail: string | null }[] = ['))
    Object.assign(manifest, { id: 'gh-todos', name: 'GH Todos', server: 'server.ts', mentions: { title: 'GH Todos', trigger: '&' }, panel: null, network: ['api.todoist.com'] })
    fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2))
    git(repo, 'init', '-q', '-b', 'main')
    git(repo, 'add', '-A')
    git(repo, 'commit', '-q', '-m', 'first')
    const first = git(repo, 'rev-parse', 'HEAD').trim()

    const claudeDir = path.join(home, 'claude')
    const transcript = path.join(claudeDir, 'projects', 'x', '00000000-0000-4000-8000-0000000d2130.jsonl')
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.writeFileSync(transcript, '')
    result = await launchAppWithWorkspaces(
        [
            {
                id: 'w-t213',
                name: 'T219 project',
                path: project,
                sessions: [{ id: SESSION, name: 'T219 Claude', cliSessionId: '00000000-0000-4000-8000-0000000d2130', cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript} --work-ms 300` }]
            }
        ],
        { env: { CLAUDE_CONFIG_DIR: claudeDir, CLIMANAGER_TEST_PLUGIN_GIT_BASE: remotes } }
    )
    const { app, page, userDataDir } = result
    await resizeMainWindow(app, 1400, 900)
    await waitForBufferText(page, SESSION, 'Claude Code (mock)', 20_000)
    await page.getByText('T219 Claude', { exact: true }).first().click()

    // ---- off by default -----------------------------------------------------------------
    await page.locator('button[title^="Settings"]').first().click()
    const modal = page.locator('.w-\\[800px\\]')
    await modal.getByTestId('settings-category-plugins').click()
    await expect(modal.getByTestId('plugin-settings')).toBeVisible()
    await expect(modal.getByTestId('plugins-global')).toHaveAttribute('aria-checked', 'false')
    await expect(modal.getByTestId('plugins-empty')).toBeVisible()

    // ---- install from a folder ----------------------------------------------------------
    await app.evaluate(({ dialog }, folder) => {
        dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [folder] })) as unknown as typeof dialog.showOpenDialog
    }, folderPlugin)
    await modal.getByTestId('plugin-install-folder').click()
    const dialog = page.getByTestId('plugin-install-dialog')
    await expect(dialog).toBeVisible()
    const warnings = dialog.getByTestId('plugin-install-warnings')
    // review 11-29 P-1: the warnings sit folded under one line that counts them; opening it shows them
    const warningsToggle = dialog.getByTestId('plugin-install-warnings-toggle')
    await expect(warningsToggle.locator('summary')).toHaveText('4 warnings — read before you install')
    await expect(warnings).toBeHidden()
    await shot(page, 't219-1-install-dialog')
    await warningsToggle.locator('summary').click()
    await expect(warnings).toBeVisible()
    await expect(warnings).toContainText('Runs server.js as a program')
    await expect(warnings).toContainText('Used where it is')
    await expect(warnings).toContainText('Ships node_modules/ — not listed below.')
    await expect(dialog.getByTestId('plugin-install-files')).toContainText('panel/index.html')
    await shot(page, 't219-1b-install-dialog-open')
    // Cancel keeps nothing
    await dialog.getByTestId('plugin-install-cancel').click()
    await expect(dialog).toHaveCount(0)
    await expect(modal.getByTestId('plugins-empty')).toBeVisible()
    await modal.getByTestId('plugin-install-folder').click()
    await dialog.getByTestId('plugin-install-approve').click()
    await expect(dialog).toHaveCount(0)
    const row = modal.locator('[data-plugin-row="hello-todos"]')
    await expect(row).toHaveAttribute('data-state', 'off')
    expect(readStore(userDataDir)).toMatchObject({ enabled: false, list: [{ id: 'hello-todos', enabled: true, dir: folderPlugin, source: { kind: 'folder' } }] })
    // installed but the global switch is off: nothing runs
    await page.waitForTimeout(800)
    expect(serverProcesses(folderPlugin)).toBe(0)

    // ---- turn plugins on: exactly one process ---------------------------------------------
    await modal.getByTestId('plugins-global').click()
    await expect(row).toHaveAttribute('data-state', 'running')
    await expect.poll(() => serverProcesses(folderPlugin)).toBe(1)
    await shot(page, 't219-2-settings-running')

    // ---- GitHub: pinned commit, copy without .git ---------------------------------------
    // review 11-29 P-2: a link copied from the browser works as well as owner/repo
    // review 11-29 P-2 r2: the line under the field says what the text would install, by the install's own parser
    const specField = modal.getByTestId('plugin-github-spec')
    const specPreview = modal.getByTestId('plugin-github-preview')
    await expect(specPreview).toHaveCount(0)
    await specField.fill('github.com.evil.io/acme/gh-todos')
    await expect(specPreview).toHaveAttribute('data-state', 'refused')
    await expect(specPreview).toHaveText('Paste a github.com link, or write owner/repo or owner/repo@commit')
    await shot(page, 't219-2c-github-refused')
    await specField.fill('https://github.com/acme/gh-todos/tree/feature/panel')
    await expect(modal.getByTestId('plugin-github-preview-ref')).toHaveText('feature/panel')
    await specField.fill('')
    await expect(specPreview).toHaveCount(0)
    await specField.fill('https://github.com/acme/gh-todos?tab=readme-ov-file')
    await expect(specPreview).toHaveAttribute('data-state', 'repo')
    await expect(modal.getByTestId('plugin-github-preview-repo')).toHaveText('github.com/acme/gh-todos')
    await expect(modal.getByTestId('plugin-github-preview-ref')).toHaveText('default branch')
    await shot(page, 't219-2b-github-link')
    await modal.getByTestId('plugin-install-github').click()
    await expect(dialog).toBeVisible()
    await dialog.getByTestId('plugin-install-warnings-toggle').locator('summary').click()
    await expect(warnings).toContainText(`Pinned to commit ${first.slice(0, 12)} of github.com/acme/gh-todos`)
    await expect(warnings).toContainText('Says its data goes to: https://api.todoist.com')
    await dialog.getByTestId('plugin-install-approve').click()
    await expect(dialog).toHaveCount(0)
    const ghRow = modal.locator('[data-plugin-row="gh-todos"]')
    await expect(ghRow).toHaveAttribute('data-state', 'running')
    const ghDir = path.join(userDataDir, 'plugins', 'gh-todos', first)
    expect(readStore(userDataDir).list.map((record) => [record.id, record.source.commit ?? null, record.dir])).toEqual([
        ['hello-todos', null, folderPlugin],
        ['gh-todos', first, ghDir]
    ])
    expect(fs.existsSync(path.join(ghDir, 'server.ts'))).toBe(true)
    await expect.poll(() => serverProcesses(ghDir)).toBe(1)
    expect(fs.existsSync(path.join(ghDir, '.git'))).toBe(false)
    expect(fs.readdirSync(path.join(userDataDir, 'plugin-staging'))).toEqual([])

    // a new commit: the update shows its diff, then moves the pin
    fs.appendFileSync(path.join(repo, 'server.ts'), '\n// T219 second commit\n')
    git(repo, 'commit', '-qam', 'second')
    const second = git(repo, 'rev-parse', 'HEAD').trim()
    await ghRow.getByTestId('plugin-check-update').click()
    await expect(dialog).toBeVisible()
    await expect(dialog.getByTestId('plugin-install-diff')).toContainText('+// T219 second commit')
    await shot(page, 't219-3-update-diff')
    await dialog.getByTestId('plugin-install-approve').click()
    await expect(dialog).toHaveCount(0)
    await expect.poll(() => readStore(userDataDir).list.find((record) => record.id === 'gh-todos')?.source.commit).toBe(second)
    await expect.poll(() => fs.readdirSync(path.join(userDataDir, 'plugins', 'gh-todos'))).toEqual([second])
    await expect(ghRow).toHaveAttribute('data-state', 'running')
    await ghRow.getByTestId('plugin-check-update').click()
    await expect(ghRow).toContainText('Up to date')
    // plugins apply at once: Cancel closes Settings without undoing them
    await modal.getByRole('button', { name: 'Cancel', exact: true }).last().click()
    await expect(modal).toHaveCount(0)

    // ---- Chat @: Sessions, then the plugins' groups in install order, then Files ---------
    await page.getByTestId('view-toggle-chat').click()
    const chat = page.locator('[data-testid="chat-view"][data-session-id]:visible')
    const composer = chat.getByTestId('chat-composer')
    await expect(composer).toBeVisible({ timeout: 15_000 })
    const menu = chat.getByTestId('chat-complete')
    await composer.focus()
    await page.keyboard.type('@re')
    await expect(menu.locator('[data-kind="plugin"]').first()).toBeVisible({ timeout: 10_000 })
    await expect(menu.locator('[data-kind="file"]').first()).toBeVisible({ timeout: 10_000 })
    const rows = await menu.locator('[data-testid="chat-complete-row"]').evaluateAll((list) =>
        list.map((item) => `${item.getAttribute('data-kind')}:${item.getAttribute('data-plugin-mention') ?? ''}`)
    )
    const firstPlugin = rows.findIndex((entry) => entry.startsWith('plugin:'))
    const firstFile = rows.findIndex((entry) => entry.startsWith('file:'))
    expect(firstPlugin).toBeGreaterThanOrEqual(0)
    expect(firstPlugin).toBeLessThan(firstFile)
    expect(rows.lastIndexOf('session:')).toBeLessThan(firstPlugin)
    expect(rows.filter((entry) => entry.startsWith('plugin:')).map((entry) => entry.slice('plugin:'.length))).toEqual(['hello-todos', 'hello-todos'])
    const groups = await menu.getByTestId('chat-complete-group').allTextContents()
    expect(groups.indexOf('Todos')).toBeLessThan(groups.indexOf('Files'))
    expect(groups).not.toContain('GH Todos')
    await shot(page, 't219-4-at-menu')
    await menu.locator('[data-plugin-mention="hello-todos"]').filter({ hasText: 'Review the plugin PR' }).click()
    await expect(composer).toHaveValue('[todo t2] Review the plugin PR ')
    // nothing was sent
    await page.waitForTimeout(800)
    expect(fs.readFileSync(transcript, 'utf8')).not.toContain('Review the plugin PR')
    await composer.fill('')

    // ---- a plugin's own trigger: `&` lists gh-todos alone -------------------------------------
    await composer.focus()
    await page.keyboard.type('&re')
    await expect(menu.locator('[data-plugin-mention="gh-todos"]').first()).toBeVisible({ timeout: 10_000 })
    await expect(menu).toHaveAttribute('aria-label', 'Plugins')
    const ampRows = await menu.locator('[data-testid="chat-complete-row"]').evaluateAll((list) =>
        list.map((item) => `${item.getAttribute('data-kind')}:${item.getAttribute('data-plugin-mention') ?? ''}`)
    )
    expect(ampRows).toEqual(['plugin:gh-todos', 'plugin:gh-todos'])
    expect(await menu.getByTestId('chat-complete-group').allTextContents()).toEqual(['GH Todos'])
    await shot(page, 't219-4b-amp-menu')
    await page.keyboard.press('Enter')
    await expect(composer).toHaveValue('[todo t1] Write the release notes ')
    // the picked row reads blue, like a skill or a session; typed words next to it do not
    const tokens = chat.getByTestId('chat-composer-token')
    const painted = (): Promise<string[][]> => tokens.evaluateAll((spans) => spans.map((span) => [span.getAttribute('data-kind') ?? '', span.textContent ?? '']))
    await page.keyboard.type('please')
    await expect.poll(painted).toEqual([['plugin', '[todo t1] Write the release notes']])
    expect(await tokens.first().evaluate((span) => getComputedStyle(span).color)).toBe('rgb(147, 197, 253)')
    await shot(page, 't219-4c-amp-picked-blue')
    // one character gone from it: it is not the picked row any more, and typing it back does not paint it again
    await page.keyboard.press('End')
    for (let i = 0; i < 'please'.length + 2; i++) await page.keyboard.press('Backspace')
    await expect.poll(painted).toEqual([])
    await page.keyboard.type('s ')
    await page.waitForTimeout(300)
    expect(await painted()).toEqual([])
    await composer.fill('')
    await composer.focus()
    await page.keyboard.type('Tom & Jerry')
    await page.waitForTimeout(800)
    await expect(menu).toHaveCount(0)
    await composer.fill('')

    // ---- the panel: header button → split pane → its page through the bridge ------------
    await page.getByTestId('plugins-header-button').click()
    await expect(page.getByTestId('plugins-header-menu')).toBeVisible()
    // gh-todos has no panel: only one entry
    await expect(page.locator('[data-plugin-panel-open]')).toHaveCount(1)
    await page.locator('[data-plugin-panel-open="hello-todos"]').click()
    const pane = page.locator('[data-plugin-pane="hello-todos"]')
    await expect(pane).toBeVisible()
    // split view: the header button stays, like the checklists chip
    await expect(page.getByTestId('plugins-header-button')).toBeVisible()
    const frame = page.frameLocator('[data-plugin-frame="hello-todos"]')
    await expect(frame.locator('body')).toHaveAttribute('data-loaded', '3', { timeout: 10_000 })
    await expect(frame.locator('[data-todo="t1"]')).toHaveText('Write the release notes')
    await expect(frame.locator('#probe')).toHaveText('api:blocked origin:null')
    await expect(frame.locator('body')).toHaveAttribute('data-net-declared', 'pong', { timeout: 10_000 })
    await expect(frame.locator('body')).toHaveAttribute('data-net-other', 'blocked')
    expect([declared.hits(), undeclared.hits()]).toEqual([1, 0])
    declared.close()
    undeclared.close()
    await expect(page.locator('[data-plugin-frame="hello-todos"]')).toHaveAttribute('sandbox', 'allow-scripts allow-forms allow-modals')
    await shot(page, 't219-5-panel')
    // from inside the frame: its calls reach its own plugin, even when the message names another one
    const inside = page.frames().find((candidate) => candidate.url().startsWith('climanager-plugin://'))
    if (!inside) throw new Error('no plugin frame')
    const answers = await inside.evaluate(async () => {
        const own = await (window as unknown as { climanager: { call: (m: string) => Promise<{ id: string }> } }).climanager.call('whoami')
        const forged = await new Promise<unknown>((resolve) => {
            window.addEventListener('message', (event) => {
                if (event.data && event.data.id === 9999) resolve(event.data)
            })
            parent.postMessage({ type: 'clim-plugin-call', id: 9999, method: 'whoami', params: null, pluginId: 'gh-todos', plugin: 'gh-todos' }, '*')
        })
        let storage = 'ok'
        try {
            localStorage.setItem('k', 'v')
        } catch {
            storage = 'threw'
        }
        return { own: own.id, forged: (forged as { result: { id: string } }).result.id, storage }
    })
    expect(answers).toEqual({ own: 'hello-todos', forged: 'hello-todos', storage: 'ok' })

    // ---- review 11-30: the panel as a tab (header button → tab screen; no window of its own) ----
    await page.getByTestId('plugins-header-button').click()
    await expect(page.locator('[data-plugin-tab-open="hello-todos"]')).toBeVisible()
    // the menu is above the split panes (review 11-29: it sat under them and could not be pressed in split view)
    const onTop = await page.evaluate(() => {
        const el = document.querySelector('[data-plugin-tab-open="hello-todos"]') as HTMLElement
        const r = el.getBoundingClientRect()
        return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
    })
    expect(onTop).toBe(true)
    await shot(page, 't219-5b-header-menu')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('plugins-header-menu')).toHaveCount(0)
    const windowsBefore = app.windows().length
    // the split pane's button moves the panel out of the split into a tab
    await pane.getByTestId('plugin-pane-tab').click()
    await expect(pane).toHaveCount(0)
    const pageTab = page.locator('[data-page-tab="hello-todos"]')
    const tabPage = page.locator('[data-plugin-tab-page="hello-todos"]')
    await expect(pageTab).toHaveAttribute('data-active', 'true')
    await expect(page.locator('[data-session-tab][data-active="true"]')).toHaveCount(0)
    await expect(tabPage).toBeVisible()
    await expect(tabPage.getByTestId('plugin-tab-title')).toHaveText('Todos')
    // the page covers the session area: what is in the middle of it is the page
    const pageInFront = await page.evaluate(() => {
        const el = document.querySelector('[data-plugin-tab-page="hello-todos"]') as HTMLElement
        const r = el.getBoundingClientRect()
        const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
        return el.contains(hit) ? true : `${hit?.tagName}.${(hit as HTMLElement | null)?.className} ${JSON.stringify(r)}`
    })
    expect(pageInFront).toBe(true)
    const tabFrame = page.frameLocator('[data-plugin-tab-page="hello-todos"] [data-plugin-frame="hello-todos"]')
    await expect(tabFrame.locator('[data-todo="t1"]')).toHaveText('Write the release notes', { timeout: 10_000 })
    await expect(tabFrame.locator('#probe')).toHaveText('api:blocked origin:null')
    await expect(tabPage.locator('[data-plugin-frame="hello-todos"]')).toHaveAttribute('sandbox', 'allow-scripts allow-forms allow-modals')
    // no window was made for it
    expect(app.windows().length).toBe(windowsBefore)
    // the frame guard holds in the tab: a scheme the window's frame-src allows is still refused to a plugin's frame,
    // and the web is refused by frame-src (the frame shows an error page, never the site)
    const frameIn = (): ReturnType<Page['frames']>[number] => {
        const found = page.frames().find((candidate) => candidate.url().startsWith('climanager-plugin://'))
        if (!found) throw new Error('no plugin frame in the tab')
        return found
    }
    const tryLeave = async (url: string): Promise<void> => {
        await frameIn().evaluate((target) => {
            window.location.href = target
        }, url).catch(() => undefined)
        await page.waitForTimeout(800)
    }
    await tryLeave('climanager-doc://doc/none/x.html')
    expect(page.frames().filter((candidate) => candidate.url().startsWith('climanager-doc:'))).toEqual([])
    await expect(tabFrame.locator('[data-todo="t1"]')).toHaveText('Write the release notes')
    await tryLeave('https://example.invalid/')
    expect(page.frames().filter((candidate) => candidate.url().startsWith('https:'))).toEqual([])
    // Reload brings the page back
    await tabPage.getByTestId('plugin-tab-reload').click()
    await expect(tabFrame.locator('[data-todo="t1"]')).toHaveText('Write the release notes', { timeout: 10_000 })
    // Restart (fb-1201 1b25118b): a folder plugin's edited server runs — Reload alone keeps the old process
    const serverFile = path.join(folderPlugin, 'server.js')
    const serverSource = fs.readFileSync(serverFile, 'utf8')
    fs.writeFileSync(serverFile, serverSource.replace("'Write the release notes'", "'Write the release notes (edited)'"))
    const pidBefore = serverPids(folderPlugin)
    expect(pidBefore).toHaveLength(1)
    await tabPage.getByTestId('plugin-tab-reload').click()
    await expect(tabFrame.locator('[data-todo="t1"]')).toHaveText('Write the release notes', { timeout: 10_000 })
    await tabPage.getByTestId('plugin-tab-restart').click()
    await expect(tabFrame.locator('[data-todo="t1"]')).toHaveText('Write the release notes (edited)', { timeout: 10_000 })
    await expect.poll(() => serverPids(folderPlugin)).toHaveLength(1)
    expect(serverPids(folderPlugin)[0]).not.toBe(pidBefore[0])
    await expect(tabPage.getByTestId('plugin-tab-restart')).not.toHaveAttribute('data-state', /.+/)
    await shot(page, 't219-7b-plugin-restart')
    fs.writeFileSync(serverFile, serverSource)
    await tabPage.getByTestId('plugin-tab-restart').click()
    await expect(tabFrame.locator('[data-todo="t1"]')).toHaveText('Write the release notes', { timeout: 10_000 })
    await shot(page, 't219-7-plugin-tab')
    // the session underneath keeps its size: its terminal box is the same in front of and behind the page
    const terminalBox = (): Promise<{ w: number; h: number } | null> => page.evaluate((id) => {
        const el = document.querySelector(`[data-session-id="${id}"] .xterm`) as HTMLElement | null
        if (!el) return null
        const r = el.getBoundingClientRect()
        return { w: Math.round(r.width), h: Math.round(r.height) }
    }, SESSION)
    const behind = await terminalBox()
    // the session's tab brings the session in front; the page stays loaded behind
    await page.locator(`[data-session-tab="${SESSION}"]`).click()
    await expect(pageTab).not.toHaveAttribute('data-active', 'true')
    await expect(tabPage).toBeHidden()
    await expect(page.locator(`[data-session-tab="${SESSION}"]`)).toHaveAttribute('data-active', 'true')
    expect(await terminalBox()).toEqual(behind)
    // the header menu again: the same tab comes in front, not a second one
    await page.getByTestId('plugins-header-button').click()
    await page.locator('[data-plugin-tab-open="hello-todos"]').click()
    await expect(page.locator('[data-page-tab]')).toHaveCount(1)
    await expect(pageTab).toHaveAttribute('data-active', 'true')
    await expect(tabFrame.locator('[data-todo="t1"]')).toHaveText('Write the release notes')
    // the keyboard stays off the hidden session: the app putting focus back in its terminal or Chat box (a dialog
    // closing, ⌘⇧I) while the page is in front lands on the page instead
    const focusLanded = await page.evaluate((id) => {
        const box = document.querySelector<HTMLElement>(`[data-session-id="${id}"] textarea`)
        box?.focus()
        const active = document.activeElement
        return { tried: Boolean(box), inSession: Boolean(active?.closest(`[data-session-id="${id}"]`)), onPage: Boolean(active?.closest('[data-plugin-tab-page]')) }
    }, SESSION)
    expect(focusLanded).toEqual({ tried: true, inSession: false, onPage: true })
    // ⌘W on the page closes its tab, never the session underneath (the key in the app's own page)
    await tabPage.getByTestId('plugin-tab-title').click()
    await page.keyboard.press('Meta+w')
    await expect(pageTab).toHaveCount(0)
    await expect(page.locator(`[data-session-tab="${SESSION}"]`)).toHaveAttribute('data-active', 'true')
    expect(app.windows().length).toBe(windowsBefore)
    // …and with the keys inside the plugin's frame: the renderer never sees ⌘W there (another process) and macOS hands it
    // to the Window menu's Close — a real OS ⌘W closed the window before (team-lead hand check 11-30, `role: 'close'`
    // with before-input-event's preventDefault). The menu item is ours now: called the way the menu calls it, with the
    // frame focused, it closes the tab and the window stays; a build with `role: 'close'` back closes the window.
    const menuClose = (): Promise<void> => app.evaluate(({ BrowserWindow, Menu }) => {
        const win = BrowserWindow.getAllWindows()[0]
        const item = Menu.getApplicationMenu()?.getMenuItemById('window-close')
        if (!item) throw new Error('no window-close menu item')
        item.click(undefined, win, win.webContents)
    })
    const focusPluginFrame = async (): Promise<void> => {
        await frameIn().evaluate(() => { document.body.tabIndex = -1; document.body.focus() })
        expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.focusedFrame?.url ?? '')).toMatch(/^climanager-plugin:/)
    }
    const liveWindows = (): Promise<number> => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed()).length)
    await page.getByTestId('plugins-header-button').click()
    await page.locator('[data-plugin-tab-open="hello-todos"]').click()
    await expect(tabFrame.locator('[data-todo="t1"]')).toHaveText('Write the release notes', { timeout: 10_000 })
    // ⌘K on the page does not clear the hidden session's scrollback
    const scrollbackBefore = await termText(page, SESSION)
    expect(scrollbackBefore.trim().length).toBeGreaterThan(0)
    await tabPage.getByTestId('plugin-tab-title').click()
    await page.keyboard.press('Meta+k')
    await page.waitForTimeout(500)
    expect(await termText(page, SESSION)).toBe(scrollbackBefore)
    await tabFrame.locator('[data-todo="t1"]').click()
    await focusPluginFrame()
    await menuClose()
    await expect(pageTab).toHaveCount(0)
    await page.waitForTimeout(300)
    expect(await liveWindows()).toBe(windowsBefore)
    // …also when the menu is called with no focused window (Electron's count can be none with the keys in a frame):
    // the main window's plugin frame still gets its tab closed, the window stays
    await page.getByTestId('plugins-header-button').click()
    await page.locator('[data-plugin-tab-open="hello-todos"]').click()
    await expect(tabFrame.locator('[data-todo="t1"]')).toHaveText('Write the release notes', { timeout: 10_000 })
    await tabFrame.locator('[data-todo="t1"]').click()
    await focusPluginFrame()
    await app.evaluate(({ Menu }) => {
        const item = Menu.getApplicationMenu()?.getMenuItemById('window-close')
        if (!item) throw new Error('no window-close menu item')
        item.click(undefined, undefined, undefined)
    })
    await expect(pageTab).toHaveCount(0)
    await page.waitForTimeout(300)
    expect(await liveWindows()).toBe(windowsBefore)
    // the same from a plugin's split pane: the pane leaves the split, the window stays
    await page.getByTestId('plugins-header-button').click()
    await page.locator('[data-plugin-panel-open="hello-todos"]').click()
    const splitPane = page.locator('[data-plugin-pane="hello-todos"]')
    await expect(splitPane).toBeVisible()
    await expect(page.frameLocator('[data-plugin-pane="hello-todos"] [data-plugin-frame="hello-todos"]').locator('[data-todo="t1"]')).toHaveText('Write the release notes', { timeout: 10_000 })
    // the split pane's Restart too (fb-1201 1b25118b): a new server process, the page back
    const panePid = serverPids(folderPlugin)
    await splitPane.getByTestId('plugin-pane-restart').click()
    await expect.poll(() => serverPids(folderPlugin)[0]).not.toBe(panePid[0])
    await expect(page.frameLocator('[data-plugin-pane="hello-todos"] [data-plugin-frame="hello-todos"]').locator('[data-todo="t1"]')).toHaveText('Write the release notes', { timeout: 10_000 })
    await page.frameLocator('[data-plugin-pane="hello-todos"] [data-plugin-frame="hello-todos"]').locator('[data-todo="t1"]').click()
    await focusPluginFrame()
    await menuClose()
    await expect(splitPane).toHaveCount(0)
    await page.waitForTimeout(300)
    expect(await liveWindows()).toBe(windowsBefore)
    // a new session coming on screen (not a sidebar click) sends the page to the back too
    await page.getByTestId('plugins-header-button').click()
    await page.locator('[data-plugin-tab-open="hello-todos"]').click()
    await expect(pageTab).toHaveAttribute('data-active', 'true')
    await page.getByTestId('all-sessions-new-session').click()
    const newForm = page.locator('[data-new-session-dialog="all-sessions"] [data-related-new-form]')
    await expect(newForm).toBeVisible()
    await page.keyboard.type('T219 new')
    await page.keyboard.press('Enter')
    await expect(newForm).toHaveCount(0)
    await expect(pageTab).not.toHaveAttribute('data-active', 'true')
    await expect(tabPage).toBeHidden()
    // review 11-30: the plugin's own header button (the header's buttons are the person's to pick) — a page-less
    // plugin has none; pressing it opens the tab; Settings › Sidebar › Header buttons hides it like a built-in one
    const ownButton = page.locator('[data-plugin-header-button="hello-todos"]')
    await expect(ownButton).toBeVisible()
    await expect(page.locator('[data-plugin-header-button="gh-todos"]')).toHaveCount(0)
    await ownButton.click()
    await expect(pageTab).toHaveAttribute('data-active', 'true')
    await expect(ownButton).toHaveAttribute('data-active', 'true')
    await shot(page, 't219-8-plugin-header-button')
    await page.locator('button[title^="Settings"]').first().click()
    await page.getByTestId('settings-category-sidebar').click()
    const buttonsCard = page.getByTestId('settings-header-buttons')
    const ownSwitch = buttonsCard.locator('[data-plugin-header-switch="hello-todos"]')
    await ownSwitch.scrollIntoViewIfNeeded()
    await expect(ownSwitch).toHaveAttribute('aria-checked', 'true')
    await expect(buttonsCard.locator('[data-plugin-header-switch="gh-todos"]')).toHaveCount(0)
    if (process.env.T219_SHOTS) await buttonsCard.screenshot({ path: path.join(process.env.T219_SHOTS, 't219-8b-header-buttons-setting.png') })
    await ownSwitch.click()
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(ownButton).toHaveCount(0, { timeout: 15_000 })
    await expect.poll(() => readSettings(userDataDir).hiddenHeaderButtons ?? []).toContain('plugin:hello-todos')
    // the tab is still there, and the 🧩 menu still opens it
    await expect(pageTab).toHaveCount(1)
    await page.locator('button[title^="Settings"]').first().click()
    await page.getByTestId('settings-category-sidebar').click()
    await page.getByTestId('settings-header-buttons').locator('[data-plugin-header-switch="hello-todos"]').click()
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(ownButton).toBeVisible({ timeout: 15_000 })
    await expect.poll(() => readSettings(userDataDir).hiddenHeaderButtons ?? []).not.toContain('plugin:hello-todos')
    // the plugin switched off: its tab closes
    await page.getByTestId('plugins-header-button').click()
    await page.locator('[data-plugin-tab-open="hello-todos"]').click()
    await expect(pageTab).toHaveAttribute('data-active', 'true')
    await page.locator('button[title^="Settings"]').first().click()
    await modal.getByTestId('settings-category-plugins').click()
    await row.getByTestId('plugin-toggle').click()
    await expect(pageTab).toHaveCount(0, { timeout: 10_000 })
    await expect(tabPage).toHaveCount(0)
    await row.getByTestId('plugin-toggle').click()
    await expect(row).toHaveAttribute('data-state', 'running')
    await modal.getByRole('button', { name: 'Cancel', exact: true }).last().click()
    await expect(modal).toHaveCount(0)

    // ---- a crash: three restarts a minute, then off with the reason ---------------------
    for (let crash = 1; crash <= 4; crash++) {
        await expect.poll(async () => (await page.evaluate(() => window.api.callPlugin('hello-todos', 'echo', 1))).ok, { timeout: 10_000 }).toBe(true)
        await page.evaluate(() => window.api.callPlugin('hello-todos', 'crash', null))
    }
    await page.locator('button[title^="Settings"]').first().click()
    await modal.getByTestId('settings-category-plugins').click()
    await expect(row).toHaveAttribute('data-state', 'crashed', { timeout: 10_000 })
    await expect(row.getByTestId('plugin-reason')).toContainText('stopped 4 times within a minute')
    await expect(row.getByTestId('plugin-log')).toContainText('[app] exited with code 3')
    expect(readStore(userDataDir).list.find((record) => record.id === 'hello-todos')?.enabled).toBe(false)
    await shot(page, 't219-6-crashed')

    // ---- off again: no process, no header button -----------------------------------------
    await modal.getByTestId('plugins-global').click()
    await expect(modal.getByTestId('plugins-global')).toHaveAttribute('aria-checked', 'false')
    await expect.poll(() => serverProcesses(home)).toBe(0)
    await expect.poll(() => serverProcesses(userDataDir)).toBe(0)
    await expect(page.getByTestId('plugins-header-button')).toHaveCount(0)
    expect(readStore(userDataDir).enabled).toBe(false)
})

test('T219 quitting leaves no plugin process, even one that ignores SIGTERM; a saved switch starts it at launch', async () => {
    test.setTimeout(120_000)
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t213q-')))
    const plugin = path.join(home, 'stubborn')
    fs.cpSync(FIXTURE, plugin, { recursive: true })
    fs.appendFileSync(path.join(plugin, 'server.js'), "\nprocess.on('SIGTERM', () => console.error('ignoring SIGTERM'))\nsetInterval(() => undefined, 1000)\n")
    result = await launchAppWithWorkspaces([{ id: 'w-t213q', name: 'T219 quit', path: home, sessions: [{ id: '213b0001-0000-4000-8000-000000000001', name: 'T219 shell' }] }], {
        config: { plugins: { enabled: true, list: [{ id: 'hello-todos', source: { kind: 'folder', path: plugin }, dir: plugin, enabled: true, installedAt: 1 }] } }
    })
    await expect.poll(() => serverProcesses(plugin), { timeout: 15_000 }).toBe(1)
    const rss = Number(execFileSync('sh', ['-c', `ps -A -o rss=,command= | grep '${plugin}/server.js' | grep -v grep | awk '{print $1}' | head -1`], { encoding: 'utf8' }).trim())
    console.log(`T219 plugin server RSS ${Math.round(rss / 1024)} MB`)
    const done = result
    result = null
    await closeApp(done)
    await expect.poll(() => serverProcesses(plugin), { timeout: 5_000 }).toBe(0)
})
