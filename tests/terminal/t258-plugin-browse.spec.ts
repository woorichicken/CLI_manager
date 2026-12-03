import { test, expect, type Page } from '@playwright/test'
import { execFileSync } from 'child_process'
import http from 'http'
import type { AddressInfo } from 'net'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, resizeMainWindow } from './helpers'

/**
 * T258 — Settings › Plugins › Browse in the app (decision 0019). A local search server stands in for api.github.com
 * (`CLIMANAGER_TEST_PLUGIN_SEARCH_BASE`, test mode only) and local repositories for github.com
 * (`CLIMANAGER_TEST_PLUGIN_GIT_BASE`). Judged by what reached the search server:
 *
 *  - nothing at start-up, nothing when Settings › Plugins opens — only when Browse is opened, a search is sent, or the
 *    order changes; typing, installing and the list redrawing send nothing
 *  - no token or cookie; the topic and the typed words in `q`; stars by default, then updated
 *  - rows: name, owner, the description as text (markup stays text), stars, last push, Not reviewed on every row
 *  - Install… is the GitHub install: pin warning and files in the approval dialog, Cancel keeps nothing, Approve → the
 *    row says Installed; a repository without a manifest is refused on its row
 *  - GitHub's rate limit (the real 12-03 answer), an unreachable server: one line in the pane; the GitHub field above
 *    still works
 *
 * T258_SHOTS=<dir> saves captures.
 */

const FIXTURE_PLUGIN = path.resolve(__dirname, '../fixtures/plugins/hello-todos')
const FIXTURES = path.resolve(__dirname, '../fixtures/plugin-browse')
const XSS_DESCRIPTION = 'Todos in a panel <b>bold</b> <img src=x onerror="window.__t258=1">'

let result: LaunchResult | null = null
let server: http.Server | null = null
test.afterEach(async () => {
    server?.close()
    server = null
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
    const dir = process.env.T258_SHOTS
    if (!dir) return
    fs.mkdirSync(dir, { recursive: true })
    await page.waitForTimeout(300)
    await page.screenshot({ path: path.join(dir, `${name}.png`) })
}

const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' })

interface Request {
    url: URL
    headers: http.IncomingHttpHeaders
}

/** The stand-in for api.github.com: answers like GitHub and keeps every request. */
async function searchServer(): Promise<{ base: string; requests: Request[]; mode: { value: 'ok' | 'limited' } }> {
    const requests: Request[] = []
    const mode = { value: 'ok' as 'ok' | 'limited' }
    const real = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'search-topic-2026-12-03.json'), 'utf8'))
    const limited = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'rate-limited-2026-12-03.json'), 'utf8'))
    server = http.createServer((request, response) => {
        const url = new URL(request.url ?? '/', 'http://localhost')
        requests.push({ url, headers: request.headers })
        if (mode.value === 'limited') {
            // the reset a minute ahead of now, like GitHub's
            response.writeHead(limited.status, { ...limited.headers, 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 42), 'content-type': 'application/json' })
            response.end(JSON.stringify(limited.body))
            return
        }
        const items = [
            { full_name: 'acme/gh-todos', name: 'gh-todos', owner: { login: 'acme' }, description: XSS_DESCRIPTION, stargazers_count: 12, pushed_at: '2026-11-30T10:00:00Z' },
            { full_name: 'acme/no-manifest', name: 'no-manifest', owner: { login: 'acme' }, description: null, stargazers_count: 3, pushed_at: '2026-12-01T10:00:00Z' },
            ...real.items
        ]
        const words = (url.searchParams.get('q') ?? '').split(' ').slice(1)
        const shown = words.length ? items.filter((item) => words.every((word) => item.full_name.includes(word))) : items
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ total_count: shown.length, incomplete_results: false, items: shown }))
    })
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
    return { base: `http://127.0.0.1:${(server!.address() as AddressInfo).port}`, requests, mode }
}

test('T258 Browse asks only on the person\'s action, lists rows as text, installs through the approval dialog', async () => {
    test.setTimeout(180_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 't256-'))
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const remotes = path.join(home, 'remotes')
    const repo = path.join(remotes, 'acme', 'gh-todos')
    fs.cpSync(FIXTURE_PLUGIN, repo, { recursive: true })
    const manifestFile = path.join(repo, 'climanager-plugin.json')
    const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'))
    Object.assign(manifest, { id: 'gh-todos', name: 'GH Todos', panel: null })
    fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2))
    git(repo, 'init', '-q', '-b', 'main')
    git(repo, 'add', '-A')
    git(repo, 'commit', '-q', '-m', 'first')
    const pinned = git(repo, 'rev-parse', 'HEAD').trim()
    const bare = path.join(remotes, 'acme', 'no-manifest')
    fs.mkdirSync(bare, { recursive: true })
    fs.writeFileSync(path.join(bare, 'README.md'), 'not a plugin\n')
    git(bare, 'init', '-q', '-b', 'main')
    git(bare, 'add', '-A')
    git(bare, 'commit', '-q', '-m', 'first')

    const search = await searchServer()
    result = await launchAppWithWorkspaces([{ id: 'w-t256', name: 'T258 project', path: project, sessions: [{ id: '25600000-0000-4000-8000-000000000001', name: 'T258 shell' }] }], {
        env: { CLIMANAGER_TEST_PLUGIN_GIT_BASE: remotes, CLIMANAGER_TEST_PLUGIN_SEARCH_BASE: search.base }
    })
    const { app, page, userDataDir } = result
    await resizeMainWindow(app, 1400, 900)

    // ---- nothing at start-up, nothing when Settings › Plugins opens -------------------------------
    await page.waitForTimeout(1_500)
    expect(search.requests).toHaveLength(0)
    await page.locator('button[title^="Settings"]').first().click()
    const modal = page.locator('.w-\\[800px\\]')
    await modal.getByTestId('settings-category-plugins').click()
    const browse = modal.getByTestId('plugin-browse')
    await expect(browse).toHaveAttribute('data-open', 'false')
    await expect(browse).toContainText('api.github.com')
    await page.waitForTimeout(1_500)
    expect(search.requests).toHaveLength(0)
    await shot(page, 'closed')

    // ---- open: one request, the topic, stars, no token or cookie ----------------------------------
    await browse.getByTestId('plugin-browse-open').click()
    await expect(browse.locator('[data-browse-repo]')).toHaveCount(3)
    expect(search.requests).toHaveLength(1)
    const first = search.requests[0]
    expect(first.url.pathname).toBe('/search/repositories')
    expect(first.url.searchParams.get('q')).toBe('topic:climanager-plugin')
    expect(first.url.searchParams.get('sort')).toBe('stars')
    expect(first.headers.authorization).toBeUndefined()
    expect(first.headers.cookie).toBeUndefined()
    expect(first.headers['user-agent']).toBe('CLI-Manager')
    await expect(browse.getByTestId('plugin-browse-count')).toHaveText('3 found.')

    // rows: GitHub's fields as text, Not reviewed on every row
    await expect(browse.getByTestId('plugin-browse-not-reviewed')).toHaveCount(3)
    const ghRow = browse.locator('[data-browse-repo="acme/gh-todos"]')
    await expect(ghRow.getByTestId('plugin-browse-name')).toHaveText('gh-todos')
    await expect(ghRow.getByTestId('plugin-browse-owner')).toHaveText('acme')
    await expect(ghRow.getByTestId('plugin-browse-description')).toHaveText(XSS_DESCRIPTION)
    await expect(ghRow.locator('img, b')).toHaveCount(0)
    expect(await page.evaluate(() => (window as unknown as { __t258?: number }).__t258)).toBeUndefined()
    await expect(ghRow.getByTestId('plugin-browse-stars')).toHaveText('12')
    const pushed = await page.evaluate(() => new Date('2026-11-30T10:00:00Z').toLocaleDateString())
    await expect(ghRow.getByTestId('plugin-browse-pushed')).toHaveText(`pushed ${pushed}`)
    const authQueue = browse.locator('[data-browse-repo="woorichicken/auth-queue"]')
    await expect(authQueue.getByTestId('plugin-browse-description')).toContainText('A human-auth queue for AI agents')
    await shot(page, 'open')

    // ---- typing asks nothing; Enter and the order do ----------------------------------------------
    await browse.getByTestId('plugin-browse-query').fill('todos')
    await page.waitForTimeout(800)
    expect(search.requests).toHaveLength(1)
    await browse.getByTestId('plugin-browse-query').press('Enter')
    await expect(browse.locator('[data-browse-repo]')).toHaveCount(1)
    expect(search.requests).toHaveLength(2)
    expect(search.requests[1].url.searchParams.get('q')).toBe('topic:climanager-plugin todos')
    await browse.getByTestId('plugin-browse-sort').selectOption('updated')
    await expect.poll(() => search.requests.length).toBe(3)
    expect(search.requests[2].url.searchParams.get('sort')).toBe('updated')
    expect(search.requests[2].url.searchParams.get('q')).toBe('topic:climanager-plugin todos')
    await browse.getByTestId('plugin-browse-query').fill('')
    await browse.getByTestId('plugin-browse-search').click()
    await expect(browse.locator('[data-browse-repo]')).toHaveCount(3)
    expect(search.requests).toHaveLength(4)

    // ---- Install… is the GitHub install: dialog, Cancel keeps nothing ---------------------------------
    await ghRow.getByTestId('plugin-browse-install').click()
    const dialog = page.getByTestId('plugin-install-dialog')
    await expect(dialog).toBeVisible({ timeout: 30_000 })
    await expect(dialog).toContainText('GH Todos')
    await expect(dialog.getByTestId('plugin-install-warnings')).toContainText(`Pinned to commit ${pinned.slice(0, 12)} of github.com/acme/gh-todos`, { useInnerText: false })
    await expect(dialog.getByTestId('plugin-install-files')).toContainText('climanager-plugin.json')
    await shot(page, 'dialog')
    await dialog.getByTestId('plugin-install-cancel').click()
    await expect(dialog).toHaveCount(0)
    expect(fs.existsSync(path.join(userDataDir, 'plugins', 'gh-todos'))).toBe(false)
    await expect(ghRow.getByTestId('plugin-browse-install')).toBeVisible()

    // Approve → the row says Installed, from the installed list — no new search
    await ghRow.getByTestId('plugin-browse-install').click()
    await expect(dialog).toBeVisible({ timeout: 30_000 })
    await dialog.getByTestId('plugin-install-approve').click()
    await expect(dialog).toHaveCount(0)
    await expect(ghRow.getByTestId('plugin-browse-installed')).toHaveText('Installed')
    await expect(ghRow.getByTestId('plugin-browse-install')).toHaveCount(0)
    await expect(modal.locator('[data-plugin-row="gh-todos"]')).toContainText(`github.com/acme/gh-todos @ ${pinned.slice(0, 12)}`)
    expect(fs.existsSync(path.join(userDataDir, 'plugins', 'gh-todos', pinned, 'climanager-plugin.json'))).toBe(true)
    await expect(authQueue.getByTestId('plugin-browse-install')).toBeVisible()
    expect(search.requests).toHaveLength(4)
    await shot(page, 'installed')

    // a repository with the topic but no manifest: refused on its row, nothing kept
    const noManifest = browse.locator('[data-browse-repo="acme/no-manifest"]')
    await noManifest.getByTestId('plugin-browse-install').click()
    await expect(noManifest.getByTestId('plugin-browse-note')).toContainText('climanager-plugin.json', { timeout: 30_000 })
    await expect(dialog).toHaveCount(0)
    expect(search.requests).toHaveLength(4)

    // ---- GitHub's rate limit (the real answer): one line; the GitHub field still works -----------------
    search.mode.value = 'limited'
    await browse.getByTestId('plugin-browse-search').click()
    const error = browse.getByTestId('plugin-browse-error')
    await expect(error).toHaveAttribute('data-reason', 'rate_limited')
    await expect(error).toHaveText(/^GitHub allows 10 searches a minute without signing in\. Try again in (4[0-2]|3\d)s\.$/)
    await expect(error).not.toContainText('192.0.2.1')
    await expect(browse.locator('[data-browse-repo]')).toHaveCount(0)
    expect(search.requests).toHaveLength(5)
    await shot(page, 'rate-limited')
    await modal.getByTestId('plugin-github-spec').fill('acme/no-manifest')
    await modal.getByTestId('plugin-install-github').click()
    await expect(modal.getByTestId('plugin-install-message')).toContainText('climanager-plugin.json', { timeout: 30_000 })

    // ---- unreachable: one line ------------------------------------------------------------------
    server?.close()
    server?.closeAllConnections()
    server = null
    await browse.getByTestId('plugin-browse-search').click()
    await expect(error).toHaveAttribute('data-reason', 'offline')
    await expect(error).toHaveText('Could not reach GitHub — check the connection.')

    // Hide, then open again: a new request (here: still unreachable)
    await browse.getByTestId('plugin-browse-open').click()
    await expect(browse).toHaveAttribute('data-open', 'false')
    await expect(browse.getByTestId('plugin-browse-query')).toHaveCount(0)
    expect(search.requests).toHaveLength(5)
})

/**
 * Opt-in (`REAL_GITHUB=1`): the real api.github.com and github.com, signed out, from main's own `fetch` and the
 * person's `git` — the first listed plugin (woorichicken/auth-queue, 12-03) opens the approval dialog; Cancel keeps
 * nothing. Spends one of GitHub's 10 searches a minute.
 */
test('T258 real GitHub: auth-queue is listed and opens the approval dialog', async () => {
    test.skip(process.env.REAL_GITHUB !== '1', 'set REAL_GITHUB=1')
    test.setTimeout(180_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 't256r-'))
    result = await launchAppWithWorkspaces([{ id: 'w-t256r', name: 'T258 real', path: home, sessions: [{ id: '25600000-0000-4000-8000-000000000002', name: 'T258 real shell' }] }], {
        env: { CLIMANAGER_TEST_PLUGIN_SEARCH_BASE: 'https://api.github.com' }
    })
    const { page, userDataDir } = result
    await page.locator('button[title^="Settings"]').first().click()
    const modal = page.locator('.w-\\[800px\\]')
    await modal.getByTestId('settings-category-plugins').click()
    const browse = modal.getByTestId('plugin-browse')
    await browse.getByTestId('plugin-browse-open').click()
    const row = browse.locator('[data-browse-repo="woorichicken/auth-queue"]')
    await expect(row).toBeVisible({ timeout: 20_000 })
    await expect(row.getByTestId('plugin-browse-not-reviewed')).toBeVisible()
    await shot(page, 'real-open')
    await row.getByTestId('plugin-browse-install').click()
    const dialog = page.getByTestId('plugin-install-dialog')
    await expect(dialog).toBeVisible({ timeout: 90_000 })
    await expect(dialog.getByTestId('plugin-install-warnings')).toContainText('of github.com/woorichicken/auth-queue', { useInnerText: false })
    await expect(dialog.getByTestId('plugin-install-files')).toContainText('plugin/server.mjs')
    await shot(page, 'real-dialog')
    await dialog.getByTestId('plugin-install-cancel').click()
    await expect(dialog).toHaveCount(0)
    expect(fs.existsSync(path.join(userDataDir, 'plugins'))).toBe(false)
})
