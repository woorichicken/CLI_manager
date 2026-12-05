import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import http from 'http'
import os from 'os'
import path from 'path'
import { APP_ROOT, closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'

/**
 * T329 AI Control API on by default for a new install (decision 0005, 2026-12-05), in the real app.
 *
 *  - a new install (no config.json) starts the server and says so on the first-run card: what is open
 *    (this Mac only, token needed) and where to turn it off (Settings › Agents);
 *  - the safety layers stay: no token 401, a foreign Host 403;
 *  - an existing config.json without a saved value, and a saved «off», stay off;
 *  - test mode stays off unless the spec opts in (CLIMANAGER_TEST_FIRST_RUN_API=1), and then on port 0.
 *
 * Old code: the new install's server does not start (the first test fails); the others pass on old code
 * and fail on a build that only flips DEFAULT_CONTROL_API.enabled.
 */

const SHOTS = process.env.T329_SHOTS
const LABEL = process.env.T329_LABEL ?? 'after'
const OPT_IN = { CLIMANAGER_TEST_FIRST_RUN_API: '1' }
/** main starts the server after the window is up (`void controlApiServer.apply(…)`); an «off» read before that proves nothing */
const STARTUP_APPLY_GRACE_MS = 2_500

interface Fresh {
    app: ElectronApplication
    page: Page
    userDataDir: string
    root: string
    climanagerHome: string
}

/** Launches with an empty userData folder — what a new install looks like (helpers always write config.json). */
async function launchFresh(env: Record<string, string>): Promise<Fresh> {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 't329-'))
    const userDataDir = path.join(root, 'userData')
    const home = path.join(root, 'home')
    const climanagerHome = path.join(root, 'climanager-home')
    for (const dir of [userDataDir, home, climanagerHome]) fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(home, '.zshrc'), '')
    const app = await electron.launch({
        args: [path.join(APP_ROOT, 'out/main/index.js')],
        env: {
            ...process.env,
            CLIMANGER_TEST_USERDATA: userDataDir,
            CLIMANGER_TEST_HEADLESS: process.env.CLIMANGER_TEST_HEADED === '1' ? '0' : '1',
            HOME: home,
            CLAUDE_CONFIG_DIR: path.join(root, 'claude-config'),
            CODEX_HOME: path.join(root, 'codex-home'),
            CLIMANAGER_HOME: climanagerHome,
            CLIMANAGER_AGENT_CLI_FAKE: 'claude=missing,codex=missing,agy=missing,opencode=missing',
            ...env
        } as Record<string, string>
    })
    const page = await app.firstWindow()
    return { app, page, userDataDir, root, climanagerHome }
}

function readSettings(userDataDir: string): Record<string, unknown> {
    const config = JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8'))
    return (config.settings ?? {}) as Record<string, unknown>
}

async function apiState(page: Page): Promise<{ running: boolean; port: number | null; error?: string }> {
    return page.evaluate(() => (window as unknown as { api: { getControlApiState: () => Promise<{ running: boolean; port: number | null; error?: string }> } }).api.getControlApiState())
}

function get(port: number, pathName: string, headers: Record<string, string>): Promise<number> {
    return new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port, path: pathName, method: 'GET', headers }, (res) => {
            res.resume()
            resolve(res.statusCode ?? 0)
        })
        req.on('error', reject)
        req.end()
    })
}

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.screenshot({ path: path.join(SHOTS, `t329-${LABEL}-${name}.png`) })
}

test.describe('T329 Control API on by default', () => {
    let fresh: Fresh | undefined
    let ctx: LaunchResult | undefined

    test.afterEach(async () => {
        if (fresh) {
            await closeApp({ app: fresh.app, page: fresh.page, userDataDir: fresh.userDataDir, pageErrors: [], consoleErrors: [] })
            fs.rmSync(fresh.root, { recursive: true, force: true })
        }
        fresh = undefined
        if (ctx) await closeApp(ctx)
        ctx = undefined
    })

    test('a new install starts the API and the first-run card says what is open and where to turn it off', async () => {
        test.setTimeout(120_000)
        fresh = await launchFresh(OPT_IN)
        const { page, userDataDir, climanagerHome } = fresh

        const accept = page.getByRole('button', { name: /Accept and Continue/ })
        await expect(accept).toBeVisible({ timeout: 30_000 })

        // saved as the person's own value, port 0 in test mode
        expect(readSettings(userDataDir).controlApi).toEqual({ enabled: true, port: 0, aiFolderName: 'AI Work' })
        await expect.poll(async () => (await apiState(page)).running, { timeout: 15_000 }).toBe(true)
        const state = await apiState(page)
        expect(state.port).toBeGreaterThan(0)
        expect(state.port).not.toBe(47821)

        // the discovery file in the isolated CLIMANAGER_HOME, mode 600
        const discoveryPath = path.join(climanagerHome, 'control-api.json')
        const discovery = JSON.parse(fs.readFileSync(discoveryPath, 'utf8')) as { url: string; token: string }
        expect(discovery.url).toBe(`http://127.0.0.1:${state.port}`)
        expect(fs.statSync(discoveryPath).mode & 0o777).toBe(0o600)

        // nothing of the safety layers is gone
        const port = state.port as number
        expect(await get(port, '/v1/health', { Authorization: `Bearer ${discovery.token}` })).toBe(200)
        expect(await get(port, '/v1/health', {})).toBe(401)
        expect(await get(port, '/v1/health', { Authorization: 'Bearer wrong' })).toBe(401)
        expect(await get(port, '/v1/health', { Authorization: `Bearer ${discovery.token}`, Host: 'evil.example' })).toBe(403)

        await shot(page, '0-welcome')
        await accept.click()
        const card = page.locator('[data-getting-started="full"]')
        await expect(card).toBeVisible()
        const ai = card.locator('[data-getting-started-step="ai"]')
        const note = ai.locator('[data-getting-started-ai-on]')
        await expect(note).toBeVisible({ timeout: 15_000 })
        await expect(note).toContainText('this Mac')
        await expect(note).toContainText('127.0.0.1')
        await expect(note).toContainText('token')
        await expect(note).toContainText('Settings › Agents')
        // only the skill is left to do: no «Turn on», no turning-on warning
        await expect(ai.locator('[data-getting-started-turn-on-api]')).toHaveCount(0)
        await expect(ai.locator('[data-getting-started-ai-warning]')).toHaveCount(0)
        await expect(ai).toContainText('install the skill')
        await shot(page, '1-card')

        expect(readSettings(userDataDir).hasCompletedOnboarding).toBe(true)
        expect((readSettings(userDataDir).controlApi as { enabled: boolean }).enabled).toBe(true)

        // a window whose settings copy predates the switch (or lacks it) cannot save it back off
        await page.evaluate(async () => {
            const api = (window as unknown as { api: { getSettings: () => Promise<Record<string, unknown>>; saveSettings: (s: Record<string, unknown>) => Promise<boolean> } }).api
            const current = await api.getSettings()
            const { controlApi: _dropped, ...withoutSwitch } = current
            await api.saveSettings(withoutSwitch)
            await api.saveSettings({ ...current, controlApi: { enabled: false, port: 0, aiFolderName: 'AI Work' } })
        })
        expect(readSettings(userDataDir).controlApi).toEqual({ enabled: true, port: 0, aiFolderName: 'AI Work' })
        expect((await apiState(page)).running).toBe(true)
    })

    test('test mode without the opt-in: a new install stays off', async () => {
        test.setTimeout(60_000)
        fresh = await launchFresh({})
        const { page, userDataDir, climanagerHome } = fresh
        await expect(page.getByRole('button', { name: /Accept and Continue/ })).toBeVisible({ timeout: 30_000 })
        expect(readSettings(userDataDir).controlApi).toBeUndefined()
        // the startup apply is async: give it time to run before reading «off»
        await page.waitForTimeout(STARTUP_APPLY_GRACE_MS)
        // not even tried: a try on a taken default port would leave an error
        expect(await apiState(page)).toMatchObject({ running: false, port: null })
        expect((await apiState(page)).error).toBeUndefined()
        expect(fs.existsSync(path.join(climanagerHome, 'control-api.json'))).toBe(false)
    })

    test('an existing config.json without a saved value stays off', async () => {
        test.setTimeout(60_000)
        const climanagerHome = fs.mkdtempSync(path.join(os.tmpdir(), 't329-home-'))
        try {
            ctx = await launchAppWithWorkspaces([{ id: 'ws', name: 'WS', sessions: [] }], {
                noTerminals: true,
                env: { ...OPT_IN, CLIMANAGER_HOME: climanagerHome }
            })
            expect(readSettings(ctx.userDataDir).controlApi).toBeUndefined()
            await ctx.page.waitForTimeout(STARTUP_APPLY_GRACE_MS)
            expect(await apiState(ctx.page)).toMatchObject({ running: false, port: null })
            expect((await apiState(ctx.page)).error).toBeUndefined()
            expect(fs.existsSync(path.join(climanagerHome, 'control-api.json'))).toBe(false)
        } finally {
            fs.rmSync(climanagerHome, { recursive: true, force: true })
        }
    })

    test('a saved «off» stays off', async () => {
        test.setTimeout(60_000)
        const climanagerHome = fs.mkdtempSync(path.join(os.tmpdir(), 't329-home-'))
        const saved = { enabled: false, port: 0, aiFolderName: 'Mine' }
        try {
            ctx = await launchAppWithWorkspaces([{ id: 'ws', name: 'WS', sessions: [] }], {
                noTerminals: true,
                settings: { controlApi: saved },
                env: { ...OPT_IN, CLIMANAGER_HOME: climanagerHome }
            })
            expect(readSettings(ctx.userDataDir).controlApi).toEqual(saved)
            await ctx.page.waitForTimeout(STARTUP_APPLY_GRACE_MS)
            expect(await apiState(ctx.page)).toMatchObject({ running: false, port: null })
            expect((await apiState(ctx.page)).error).toBeUndefined()
        } finally {
            fs.rmSync(climanagerHome, { recursive: true, force: true })
        }
    })
})
