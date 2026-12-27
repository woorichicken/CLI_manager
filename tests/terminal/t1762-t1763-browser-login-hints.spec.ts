import { errors, expect, test, type Page } from '@playwright/test'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { resize } from './fixtures/starred'
import { closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'

const HOST = 'portal.demo.test'
const CHALLENGE = 'challenge.demo.test'
const POLICY = 'policy.demo.test'
const METRICS = 'metrics.demo.test'
const AGENT = 't1763-agent'
const REVIEW_SHOTS = process.env.BROWSER_1227_REVIEW_SHOTS === '1'
const KEY = 'synthetic-storage-word'
const WORK = 'work-fixture'
const PERSONAL = 'personal-fixture'
const EXPIRY = BigInt(Date.now() + 86_400_000 + 11_644_473_600_000) * 1_000n
const EXPIRED = EXPIRY - 172_800_000_000n
const PASSWORD = '<main><h1>Demo workspace</h1><p>Sign in to continue.</p><label>Password <input type="password"></label></main>'

function fakeChrome(root: string, port: number): void {
    const chrome = path.join(root, 'Google', 'Chrome')
    fs.mkdirSync(chrome, { recursive: true })
    fs.writeFileSync(path.join(chrome, 'Local State'), JSON.stringify({
        profile: {
            last_active_profiles: ['Profile 9', 'Profile 2', 'Default'],
            info_cache: {
                Default: { name: 'Personal profile', active_time: 1_700_000_000 },
                'Profile 2': { name: 'Work profile', active_time: 1_800_000_000 },
                'Profile 9': { name: 'Broken profile', active_time: 1_900_000_000 }
            }
        }
    }))
    for (const [profile, value] of [['Default', PERSONAL], ['Profile 2', WORK]]) {
        const folder = path.join(chrome, profile, 'Network')
        fs.mkdirSync(folder, { recursive: true })
        const db = new DatabaseSync(path.join(folder, 'Cookies'))
        try {
            db.exec(`CREATE TABLE meta (key TEXT, value TEXT);
                INSERT INTO meta VALUES ('version', '24');
                CREATE TABLE cookies (
                    host_key TEXT, name TEXT, value TEXT, encrypted_value BLOB, path TEXT, expires_utc INTEGER,
                    is_secure INTEGER, is_httponly INTEGER, samesite INTEGER, top_frame_site_key TEXT, has_cross_site_ancestor INTEGER,
                    is_persistent INTEGER, has_expires INTEGER, source_port INTEGER, source_scheme INTEGER, last_access_utc INTEGER
                );`)
            const insert = db.prepare('INSERT INTO cookies VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
            for (const host of [HOST, CHALLENGE, POLICY]) {
                if (host === CHALLENGE && value === PERSONAL) continue
                insert.run(host, 'sid', value, Buffer.alloc(0), '/', EXPIRY, 0, 1, 1, '', 0, 1, 1, port + 1, 1, EXPIRY)
            }
            insert.run('.demo.test', 'shared', 'region-fixture', Buffer.alloc(0), '/', EXPIRY, 0, 0, 1, '', 0, 1, 1, port, 1, EXPIRY)
            insert.run('sibling.demo.test', 'sibling', value, Buffer.alloc(0), '/', EXPIRY, 0, 1, 1, '', 0, 1, 1, port, 1, EXPIRY)
            insert.run(HOST, 'path_only', value, Buffer.alloc(0), '/settings', EXPIRY, 0, 1, 1, '', 0, 1, 1, port, 1, EXPIRY)
            insert.run(HOST, 'partitioned', value, Buffer.alloc(0), '/', EXPIRY, 0, 1, 1, 'https://other.demo.test', 1, 1, 1, port, 1, EXPIRY)
            insert.run(METRICS, 'visitor', value, Buffer.alloc(0), '/', EXPIRY, 0, 0, 1, '', 0, 1, 1, port, 1, EXPIRY)
            insert.run(METRICS, 'expired_session', value, Buffer.alloc(0), '/', EXPIRED, 0, 1, 1, '', 0, 1, 1, port, 1, EXPIRED)
        } finally {
            db.close()
        }
    }
    const broken = path.join(chrome, 'Profile 9', 'Network')
    fs.mkdirSync(broken, { recursive: true })
    fs.writeFileSync(path.join(broken, 'Cookies'), 'Not a SQLite database')
}

type Request = { host: string; route: string; login: 'work' | 'personal' | 'none'; shared: boolean; unexpected: boolean }
let home: string
let server: http.Server | undefined
let ctx: LaunchResult | undefined
let port: number
let requests: Request[]

test.beforeEach(async () => {
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't1762-')))
    requests = []
    server = http.createServer((req, res) => {
        const host = (req.headers.host ?? '').split(':')[0]
        const route = req.url ?? '/'
        const cookies = new Map(
            (req.headers.cookie ?? '').split(/; */).map((piece) => {
                const separator = piece.indexOf('=')
                return [piece.slice(0, separator), piece.slice(separator + 1)]
            })
        )
        const sid = cookies.get('sid')
        const login = sid === PERSONAL ? 'personal' : sid === WORK ? 'work' : 'none'
        const shared = cookies.get('shared') === 'region-fixture'
        const unexpected = ['sibling', 'path_only', 'partitioned'].some((name) => cookies.has(name))
        requests.push({ host, route, login, shared, unexpected })
        res.setHeader('Cache-Control', 'no-store')
        res.setHeader('Content-Type', 'text/html')
        if (route === '/overview') {
            res.end('<!doctype html><title>Overview</title><main><h1>Demo workspace overview</h1></main>')
        } else if (route === '/start') {
            res.writeHead(302, { Location: '/sign-in' }).end()
        } else if (route === '/sign-in') {
            res.end('<!doctype html><title>Sign-in landing</title><main><h1>Choose your account</h1></main>')
        } else if (route === '/challenge') {
            res.writeHead(401).end('<!doctype html><title>Access required</title><main><h1>Access required</h1></main>')
        } else if (login === 'personal' && host === HOST) {
            res.end('<!doctype html><title>Workspace home</title><main><h1>Workspace home</h1><p>Signed in to the demo workspace.</p></main>')
        } else {
            res.end(`<!doctype html><title>Workspace access</title>${PASSWORD}`)
        }
    })
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
    port = (server.address() as AddressInfo).port
})

test.afterEach(async () => {
    try {
        if (ctx) await closeApp(ctx)
    } finally {
        ctx = undefined
        if (server) {
            server.closeAllConnections()
            await new Promise<void>((resolve) => server!.close(() => resolve()))
            server = undefined
        }
        fs.rmSync(home, { recursive: true, force: true })
    }
})

async function openBrowser({ key = true, fake = true, control = false } = {}): Promise<LaunchResult> {
    const root = path.join(home, 'browser-fixture')
    if (fake) fakeChrome(root, port)
    ctx = await launchAppWithWorkspaces([{
        id: 't1762', name: 'Demo workspace', path: home, sessions: [{ id: AGENT, name: 'Test session' }]
    }], {
        settings: { showHomeWorkspace: false, showBots: false, ...(control ? { controlApi: { enabled: true, port: 0 } } : {}) },
        electronArgs: ['--host-resolver-rules=MAP *.demo.test 127.0.0.1', '--no-proxy-server'],
        env: {
            HOME: home, CLIMANAGER_HOME: path.join(home, 'clim'),
            CLAUDE_CONFIG_DIR: path.join(home, 'claude'), CODEX_HOME: path.join(home, 'codex'),
            CLIMANAGER_TEST_BROWSER_COOKIE_ROOT: fake ? root : '',
            CLIMANAGER_TEST_BROWSER_KEY: key ? KEY : ''
        }
    })
    await ctx.page.locator('[data-browser-button]').click()
    return ctx
}

const hint = (page: Page) => page.locator('[data-browser-login-hint]')
const card = (page: Page) => page.locator('[data-browser-login-card]')
const picker = (page: Page) => page.locator('[data-browser-login-hint-profile]')
const use = (page: Page) => page.locator('[data-browser-login-hint-use]')
const status = (page: Page) => page.locator('[data-browser-login-hint-status]')
const panel = (page: Page) => page.locator('[data-browser-logins-panel]')
const tabTitle = (page: Page) => page.locator('[data-browser-tab][data-active="true"] [data-browser-tab-title]')

async function visit(page: Page, host: string, route: string, title: string): Promise<void> {
    const address = page.locator('[data-browser-address]')
    await address.fill(`http://${host}:${port}${route}`)
    await address.press('Enter')
    await expect(tabTitle(page)).toHaveText(title, { timeout: 8_000 })
    await expect(page.locator('[data-browser-loading="true"]')).toHaveCount(0)
}

async function expectQuiet(page: Page): Promise<void> {
    try {
        await hint(page).waitFor({ state: 'visible', timeout: 800 })
    } catch (error) {
        if (error instanceof errors.TimeoutError) return
        throw error
    }
    throw new Error('The Browser offered a login for a page that should not have one')
}

async function capture(result: LaunchResult, scene: string): Promise<void> {
    const roundTwo = process.env.BROWSER_R2_SHOTS
    const folder = roundTwo || process.env.BROWSER_1227_SHOTS
    if (!folder) return
    if (roundTwo && !['offer', 'other-profile', 'done'].includes(scene)) return
    if (!roundTwo && REVIEW_SHOTS && !['offer', 'other-profile', 'settings'].includes(scene)) return
    const { app, page } = result
    const label = roundTwo ? 'r2' : process.env.BROWSER_1227_LABEL ?? (REVIEW_SHOTS ? 'review-1' : 'after')
    for (const width of [1200, 900]) {
        await resize(app, width, 800)
        await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width)
        if (roundTwo) await expectCardLayout(page)
        await page.screenshot({
            path: path.join(folder, `login-${label}-${scene}-${width}.png`),
            mask: [page.getByText('Active Ports:', { exact: true }).locator('../..')],
            maskColor: '#1e1e20',
            scale: 'css'
        })
    }
    await resize(app, 1200, 800)
}

async function expectCardLayout(page: Page): Promise<void> {
    await expect(card(page)).toHaveAttribute('data-feedback-kit', 'private')
    const area = await page.locator('[data-browser-viewport]').boundingBox()
    const box = await card(page).boundingBox()
    if (!area || !box) throw new Error('Missing Browser viewport or login card')
    expect(box.width).toBe(320)
    expect(box.y - area.y).toBe(12)
    expect(area.x + area.width - box.x - box.width).toBe(12)
    expect(box.x).toBeGreaterThan(area.x)
    expect(box.y + box.height).toBeLessThan(area.y + area.height)
    expect(await card(page).evaluate((node) => [node, ...Array.from(node.querySelectorAll('p, button, summary, select'))].every(
        (child) => child.scrollWidth <= child.clientWidth && child.scrollHeight <= child.clientHeight
    ))).toBe(true)
}

test('T1762 the login card floats without moving the page or taking focus, and closes for this tab and host only', async () => {
    const { app, page } = await openBrowser()
    const viewport = page.locator('[data-browser-viewport]')
    const address = page.locator('[data-browser-address]')
    await resize(app, 900, 800)
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(900)
    await visit(page, HOST, '/overview', 'Overview')
    const initial = await viewport.boundingBox()
    await visit(page, HOST, '/gate', 'Workspace access')
    await expect(hint(page)).toBeVisible({ timeout: 8_000 })
    expect(await viewport.boundingBox()).toEqual(initial)
    await expect(address).toBeFocused()
    await expectCardLayout(page)
    const initialCard = await card(page).boundingBox()
    const tabId = await page.locator('[data-browser-tab][data-active="true"]').getAttribute('data-browser-tab')
    if (!tabId) throw new Error('Missing active Browser tab')
    await page.evaluate((id) => window.api.browser.zoom(id, 1.5), tabId)
    await expect(page.locator('[data-browser-zoom]')).toHaveText('150%')
    expect(await card(page).boundingBox()).toEqual(initialCard)
    await page.locator('[data-browser-zoom]').click()
    await hint(page).getByText('Cookie scope').click()
    await expect(hint(page).getByText(/matching subdomains/i)).toBeVisible()
    await expectCardLayout(page)
    await hint(page).getByText('Cookie scope').click()
    await page.locator('[data-browser-webview]').click({ position: { x: 20, y: 30 } })
    await expect(page.locator('[data-browser-webview]')).toBeFocused()
    await expect(hint(page)).toBeVisible()
    await page.locator('[data-browser-logins]').click()
    await expect(panel(page)).toBeVisible()
    await expect(card(page)).toBeHidden()
    await page.keyboard.press('Escape')
    await expect(hint(page)).toBeVisible()
    await use(page).press('Escape')
    await expect(card(page)).toBeHidden()
    await expect(viewport).toBeVisible()
    await visit(page, HOST, '/sign-in', 'Sign-in landing')
    await expectQuiet(page)
    await page.locator('[data-browser-new-tab]').click()
    await visit(page, HOST, '/gate', 'Workspace access')
    await expect(hint(page)).toBeVisible()
    const close = page.locator('[data-browser-login-hint-close]')
    await close.dispatchEvent('click')
    await expect(card(page)).toBeVisible()
    await close.click()
    await expectQuiet(page)
    await visit(page, HOST, '/sign-in', 'Sign-in landing')
    await expectQuiet(page)
    await page.locator(`[data-browser-tab="${tabId}"]`).click()
    await expectQuiet(page)
    await visit(page, METRICS, '/overview', 'Overview')
    await visit(page, HOST, '/gate', 'Workspace access')
    await expect(hint(page)).toBeVisible()
})

async function manualImport(page: Page, result: LaunchResult, captureProfiles: boolean): Promise<void> {
    const button = page.locator('[data-browser-logins]')
    await button.click()
    await panel(page).locator('[data-browser-logins-source]').selectOption('chrome:Default')
    if (captureProfiles) await capture(result, 'other-profile')
    await panel(page).locator('[data-browser-logins-import]').click()
    await expect(panel(page).locator('[data-browser-logins-message]')).toContainText('Imported')
    await panel(page).locator('[data-browser-logins-reload]').click()
    if (await panel(page).isVisible()) await button.click()
}

test('T1762 the password form offers two Chrome profiles and reloads with the chosen login', async () => {
    const result = await openBrowser()
    const { page } = result
    await visit(page, HOST, '/overview', 'Overview')
    await expectQuiet(page)
    await visit(page, METRICS, '/gate', 'Workspace access')
    await expectQuiet(page)
    await visit(page, HOST, '/gate', 'Workspace access')
    if (process.env.BROWSER_1227_LABEL === 'before') {
        await capture(result, 'offer')
        await manualImport(page, result, true)
        await expect(tabTitle(page)).toHaveText('Workspace home')
        await capture(result, 'loaded')
        await visit(page, POLICY, '/gate', 'Workspace access')
        await expect(hint(page)).toBeVisible({ timeout: 3_000 })
        return
    }
    await expect(hint(page)).toContainText(HOST, { timeout: 8_000 })
    await expect(hint(page)).toHaveAttribute('data-feedback-kit', 'private')
    await expect(hint(page)).toContainText(`Chrome may be signed in to ${HOST}`)
    await expect(hint(page).getByRole('button', { name: 'Not for this site' })).toBeVisible()
    await expect(hint(page)).toContainText(/every agent session/i)
    await expect(picker(page).locator('option')).toHaveText(['Work profile', 'Personal profile'])
    await expect(picker(page).locator('option:checked')).toHaveText('Work profile')
    await expect(use(page)).toHaveAttribute('title', /demo\.test.*subdomains/i)
    expect(requests.find((request) => request.host === HOST && request.route === '/gate')?.login).toBe('none')
    await capture(result, 'offer')
    await picker(page).selectOption({ label: 'Personal profile' })
    await expect(picker(page).locator('option:checked')).toHaveText('Personal profile')
    await capture(result, 'other-profile')
    await use(page).dispatchEvent('click')
    await expect(hint(page)).toBeVisible()
    expect(requests.some((request) => request.host === HOST && request.login !== 'none')).toBe(false)
    await use(page).click()
    await expect(tabTitle(page)).toHaveText('Workspace home', { timeout: 10_000 })
    await expect(status(page)).toContainText(/chrome login copied/i)
    await expectCardLayout(page)
    await capture(result, 'done')
    await expect(card(page)).toBeHidden({ timeout: 8_000 })
    await expectQuiet(page)
    expect(requests.filter((request) => request.host === HOST && request.route === '/gate').at(-1)).toEqual({
        host: HOST, route: '/gate', login: 'personal', shared: true, unexpected: false
    })
    await capture(result, 'loaded')
    await visit(page, HOST, '/overview', 'Overview')
    await visit(page, HOST, '/gate', 'Workspace home')
    await expectQuiet(page)
})

test('T1763 a 401 that remains after reload is reported and suppressed even after clearing cookies', async () => {
    const result = await openBrowser()
    const { page } = result
    await visit(page, CHALLENGE, '/challenge', 'Access required')
    if (process.env.BROWSER_1227_LABEL === 'before') {
        await manualImport(page, result, false)
        await expect(tabTitle(page)).toHaveText('Access required')
        await capture(result, 'failed')
        await expect(status(page)).toBeVisible({ timeout: 3_000 })
        return
    }
    await expect(hint(page)).toContainText(CHALLENGE, { timeout: 8_000 })
    await expect(hint(page)).toContainText('Work profile')
    await expect(picker(page)).toHaveCount(0)
    await use(page).click()
    await expect(status(page)).toContainText('still asks you to sign in', { timeout: 10_000 })
    await expectCardLayout(page)
    await capture(result, 'failed')
    expect(requests.some((request) => request.host === CHALLENGE && request.route === '/challenge' && request.login === 'work')).toBe(true)
    await page.locator('[data-browser-logins]').click()
    const clear = panel(page).locator('[data-browser-clear-cookies]')
    await clear.click()
    await clear.click()
    await expect(panel(page).locator('[data-browser-logins-message]')).toContainText('Signed out')
    await page.locator('[data-browser-logins]').click()
    await visit(page, CHALLENGE, '/overview', 'Overview')
    await visit(page, CHALLENGE, '/challenge', 'Access required')
    await expectQuiet(page)
    expect(requests.filter((request) => request.host === CHALLENGE && request.route === '/challenge').at(-1)?.login).toBe('none')
})

test('T1763 held tabs hide the hint, site dismissal is scoped, and re-enabling resets skipped sites', async () => {
    const result = await openBrowser({ control: true })
    const { page } = result
    const file = path.join(home, 'clim', 'control-api.json')
    await expect.poll(() => fs.existsSync(file), { timeout: 8_000 }).toBe(true)
    const discovery = JSON.parse(fs.readFileSync(file, 'utf-8')) as { url: string; token: string }
    async function agent(method: string, route: string, body?: object): Promise<Response> {
        return fetch(discovery.url + route, {
            method,
            headers: { Authorization: `Bearer ${discovery.token}`, 'X-Caller-Session': AGENT, 'X-Client-Name': 't1763', 'Content-Type': 'application/json' },
            body: body && JSON.stringify(body)
        })
    }
    const opened = await agent('POST', '/v1/browser/tabs', { url: `http://${POLICY}:${port}/start` })
    expect(opened.status).toBe(201)
    const { id } = await opened.json() as { id: string }
    await page.locator(`[data-page-tab="app:browser:${id}"]`).click()
    await expect(page.locator('[data-browser-address]')).toHaveValue(`http://${POLICY}:${port}/sign-in`)
    await expect(page.locator('[data-browser-in-use-strip]')).toBeVisible()
    await expectQuiet(page)
    const state = await agent('GET', '/v1/browser/tabs')
    expect(await state.text()).not.toMatch(/Work profile|Personal profile|sharedDomains|loginHint/i)
    expect((await agent('GET', `/v1/browser/tabs/${id}/login-hint`)).status).toBe(404)
    await page.locator('[data-browser-take-back]').click()
    await expect(hint(page)).toContainText(POLICY, { timeout: 8_000 })
    const logins = page.locator('[data-browser-logins]')
    await logins.click()
    const toggle = panel(page).locator('[data-browser-login-hint-setting]')
    await expect(toggle).toBeChecked()
    await expect(toggle).toHaveAccessibleDescription('Turn off and back on to clear skipped sites.')
    await toggle.click()
    await expect(toggle).not.toBeChecked()
    await logins.click()
    await expectQuiet(page)
    await logins.click()
    await toggle.click()
    await expect(toggle).toBeChecked()
    await logins.click()
    await expect(hint(page)).toBeVisible()
    await hint(page).getByRole('button', { name: 'Not for this site' }).click()
    await expectQuiet(page)
    const saved = path.join(result.userDataDir, 'browser-login-hints.json')
    const settings = () => JSON.parse(fs.readFileSync(saved, 'utf8'))
    expect(settings()).toEqual({ enabled: true, dismissed: [POLICY] })
    expect(fs.statSync(saved).mode & 0o777).toBe(0o600)
    await visit(page, POLICY, '/overview', 'Overview')
    await visit(page, POLICY, '/start', 'Sign-in landing')
    await expectQuiet(page)
    await visit(page, CHALLENGE, '/challenge', 'Access required')
    await expect(hint(page)).toContainText(CHALLENGE, { timeout: 8_000 })
    await visit(page, POLICY, '/start', 'Sign-in landing')
    await expectQuiet(page)
    await logins.click()
    if (REVIEW_SHOTS) await capture(result, 'settings')
    await toggle.click()
    await expect(toggle).not.toBeChecked()
    expect(settings()).toEqual({ enabled: false, dismissed: [POLICY] })
    await toggle.click()
    await expect(toggle).toBeChecked()
    expect(settings()).toEqual({ enabled: true, dismissed: [] })
    await logins.click()
    await expect(hint(page)).toContainText(POLICY, { timeout: 8_000 })
})

test('T1763 recommendation needs no Keychain key, and test mode never falls back to Chrome', async () => {
    const first = await openBrowser({ key: false })
    await visit(first.page, HOST, '/gate', 'Workspace access')
    await expect(hint(first.page)).toBeVisible({ timeout: 8_000 })
    await use(first.page).click()
    await expect(status(first.page)).toContainText(/keychain|could not/i, { timeout: 8_000 })
    expect(requests.some((request) => request.host === HOST && request.login !== 'none')).toBe(false)
    await closeApp(first)
    ctx = undefined

    const second = await openBrowser({ fake: false, key: false })
    await visit(second.page, HOST, '/gate', 'Workspace access')
    await expectQuiet(second.page)
    await second.page.locator('[data-browser-logins]').click()
    await expect(panel(second.page).locator('[data-browser-logins-none]')).toBeVisible()
})
