import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { LaunchResult, closeApp, expectFakeAgents, fakeAgentShell, launchAppWithWorkspaces, openLoopTab, toggleSidebarView } from './helpers'

/**
 * T572 — the window's two bot controls (decision 0027): the session menu offers no way to make a session a bot's (one
 * bot, one session, opened from its row — PR 7, 2026-12-18) — only «Clear bot» on a session that already is one (the
 * sidebar mark goes; the session stays), and the API refuses a bot name (409 bot_sessions_open_from_the_bot) while
 * null clears; and the Autocron form's «Wake a bot» saves a «bot» job for the bot picked from the bots folder.
 */

interface StoredSession { id: string; bot?: string }
function stored(userDataDir: string, id: string): StoredSession | undefined {
    const config = JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8'))
    return (config.workspaces ?? []).flatMap((w: { sessions?: StoredSession[] }) => w.sessions ?? []).find((s: StoredSession) => s.id === id)
}

function apiFor(home: string) {
    const discovery = JSON.parse(fs.readFileSync(path.join(home, 'control-api.json'), 'utf-8')) as { url: string; token: string }
    return async (method: string, route: string, body?: unknown): Promise<{ status: number; json: any }> => {
        const res = await fetch(discovery.url + route, {
            method,
            headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't572' },
            body: body === undefined ? undefined : JSON.stringify(body)
        })
        const text = await res.text()
        return { status: res.status, json: text ? JSON.parse(text) : null }
    }
}

function makeBot(home: string, name: string): void {
    const dir = path.join(home, 'bots', name)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'SOUL.md'), `# ${name}\n`)
    fs.writeFileSync(path.join(dir, 'MEMORY.md'), '')
}

test.describe('T572 bot menu and form', () => {
    let ctx: LaunchResult | undefined
    const tempDirs: string[] = []
    const tempDir = (prefix: string) => {
        const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
        tempDirs.push(dir)
        return dir
    }

    test.afterEach(async () => {
        if (ctx) await closeApp(ctx)
        ctx = undefined
        for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
    })

    test('no Bot ▸ to pick a bot; Clear bot on a bot\'s session; the API refuses a mark; the Autocron form saves a bot job', async () => {
        test.setTimeout(120_000)
        const home = tempDir('climanger-t572-home-')
        const folder = tempDir('climanger-t572-ws-')
        const fake = fakeAgentShell(tempDir('climanger-t572-fake-'))
        makeBot(home, 'scout')
        makeBot(home, 'keeper')
        fs.mkdirSync(path.join(home, 'bots', 'not-a-bot'))
        ctx = await launchAppWithWorkspaces([
            { id: 'ws', name: 'T572', path: folder, sessions: [{ id: 's-b', name: 'T572 B' }, { id: 's-old', name: 'T572 old mark', bot: 'scout' }] },
            { id: 'ws-scout', name: 'scout', path: path.join(home, 'bots', 'scout'), sessions: [{ id: 's-a', name: 'T572 A', bot: 'scout' }] }
        ], {
            settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 } },
            env: { CLIMANAGER_HOME: home, ...fake.env }
        })
        const { page, userDataDir } = ctx
        // a mark from before a bot was one session, outside the bot's home: taken off at start, the session kept
        await expect.poll(() => stored(userDataDir, 's-old')?.bot ?? null, { timeout: 15_000 }).toBeNull()
        expect(stored(userDataDir, 's-old')).toBeTruthy()
        expect(stored(userDataDir, 's-a')?.bot).toBe('scout')
        await expect.poll(() => fs.existsSync(path.join(home, 'control-api.json')), { timeout: 15_000 }).toBe(true)
        const api = apiFor(home)
        await expectFakeAgents(api, 's-b', fake.bin)
        await toggleSidebarView(page)
        const rowA = page.locator('[data-session-item="s-a"]')
        await expect(rowA.locator('[data-session-bot="scout"]')).toBeVisible()

        // a plain session: no Bot row at all
        await page.locator('[data-session-item="s-b"]').click({ button: 'right' })
        await expect(page.locator('[data-sidebar-menu="session"]')).toBeVisible()
        await page.waitForTimeout(500)
        await expect(page.getByTestId('session-menu-bot')).toHaveCount(0)
        await expect(page.getByTestId('session-menu-bot-clear')).toHaveCount(0)
        await page.keyboard.press('Escape')

        // the API: a name is refused, the session unchanged
        const refused = await api('POST', '/v1/sessions/s-b/bot', { bot: 'keeper' })
        expect(refused.status).toBe(409)
        expect(refused.json.error.code).toBe('bot_sessions_open_from_the_bot')
        expect(stored(userDataDir, 's-b')?.bot).toBeUndefined()

        // a bot's session: Clear bot takes the mark off, the session stays
        await rowA.click({ button: 'right' })
        const clear = page.getByTestId('session-menu-bot-clear')
        await expect(clear).toContainText('scout')
        await clear.click()
        await expect(rowA.locator('[data-session-bot]')).toHaveCount(0)
        await expect.poll(() => stored(userDataDir, 's-a')?.bot ?? null).toBeNull()
        expect(stored(userDataDir, 's-a')).toBeTruthy()
        expect((await api('POST', '/v1/sessions/s-a/bot', { bot: null })).status).toBe(200)

        const loop = await openLoopTab(page)
        await loop.getByTestId('loop-tab-autocron').click()
        await loop.getByTestId('autocron-new').click()
        await loop.getByTestId('autocron-name').fill('T572 wake')
        await loop.getByTestId('autocron-mode-bot').click()
        await expect(loop.getByTestId('autocron-bot').locator('option')).toHaveText(['keeper', 'scout'])
        await loop.getByTestId('autocron-bot').selectOption('scout')
        await loop.getByTestId('autocron-prompt').fill('morning round')
        await loop.getByTestId('autocron-schedule').fill('0 8 * * 0')
        await loop.getByTestId('autocron-save').click()
        await expect(loop.getByTestId('autocron-detail')).toContainText('Wakes the bot "scout"')
        const config = JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8'))
        expect(config.autocrons).toEqual([expect.objectContaining({ name: 'T572 wake', mode: 'bot', bot: 'scout', prompt: 'morning round', createdBy: 'app' })])
        expect(config.autocrons[0].cwd).toBeUndefined()
    })

    test('Settings › Agents «Bots folder»: a relative path is refused on screen, an absolute one is saved and lists its bots', async () => {
        test.setTimeout(120_000)
        const home = tempDir('climanger-t572-home-')
        const folder = tempDir('climanger-t572-ws-')
        const fake = fakeAgentShell(tempDir('climanger-t572-fake-'))
        const elsewhere = tempDir('climanger-t572-bots-')
        fs.mkdirSync(path.join(elsewhere, 'ranger'))
        fs.writeFileSync(path.join(elsewhere, 'ranger', 'SOUL.md'), '# ranger\n')
        ctx = await launchAppWithWorkspaces([{ id: 'ws', name: 'T572', path: folder, sessions: [{ id: 's-a', name: 'T572 A' }] }], {
            settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 } },
            env: { CLIMANAGER_HOME: home, ...fake.env }
        })
        const { page, userDataDir } = ctx
        await expect.poll(() => fs.existsSync(path.join(home, 'control-api.json')), { timeout: 15_000 }).toBe(true)
        await expectFakeAgents(apiFor(home), 's-a', fake.bin)
        await page.locator('button[title^="Settings"]').first().click()
        const settings = page.locator('.w-\\[800px\\]')
        await settings.getByTestId('settings-category-agents').click()
        const row = settings.getByTestId('bots-folder-setting')
        await expect(row).toContainText('Bots folder')
        const input = row.getByTestId('bots-folder-input')
        await input.fill('relative/bots')
        await expect(row.getByTestId('bots-folder-error')).toBeVisible()
        await input.fill(elsewhere)
        await expect(row.getByTestId('bots-folder-error')).toHaveCount(0)
        await page.getByRole('button', { name: 'Save', exact: true }).and(page.locator(':not([data-testid])')).click()
        await expect.poll(() => JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8')).settings?.botsFolder).toBe(elsewhere)
        const listed = await page.evaluate(() => (window as unknown as { api: { listBots(): Promise<{ root: string; bots: Array<{ name: string }> }> } }).api.listBots())
        expect(listed.root).toBe(elsewhere)
        expect(listed.bots.map((b) => b.name)).toEqual(['ranger'])

        // the API changes it while Settings is open: the field follows, and the window's Save keeps the API's value
        await page.locator('button[title^="Settings"]').first().click()
        await settings.getByTestId('settings-category-agents').click()
        await expect(input).toHaveValue(elsewhere)
        const discovery = JSON.parse(fs.readFileSync(path.join(home, 'control-api.json'), 'utf-8')) as { url: string; token: string }
        const patched = await fetch(`${discovery.url}/v1/settings`, {
            method: 'PATCH',
            headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ botsFolder: '~/t572-api-bots' })
        })
        expect(patched.status).toBe(200)
        await expect(input).toHaveValue('~/t572-api-bots')
        await page.getByRole('button', { name: 'Save', exact: true }).and(page.locator(':not([data-testid])')).click()
        await expect(settings).toHaveCount(0)
        expect(JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8')).settings?.botsFolder).toBe('~/t572-api-bots')
        const refused = await fetch(`${discovery.url}/v1/settings`, {
            method: 'PATCH',
            headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ botsFolder: 'relative/bots' })
        })
        expect(refused.status).toBe(400)

        // the field has the keyboard when the API changes it: it keeps showing what it had, then follows on blur
        // (nothing was typed there); Save keeps the API's value
        await page.locator('button[title^="Settings"]').first().click()
        await settings.getByTestId('settings-category-agents').click()
        await expect(input).toHaveValue('~/t572-api-bots')
        await input.focus()
        const focused = await fetch(`${discovery.url}/v1/settings`, {
            method: 'PATCH',
            headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ botsFolder: '~/t572-while-focused' })
        })
        expect(focused.status).toBe(200)
        await page.waitForTimeout(500)
        await expect(input).toHaveValue('~/t572-api-bots')
        await input.blur()
        await expect(input).toHaveValue('~/t572-while-focused')
        await page.getByRole('button', { name: 'Save', exact: true }).and(page.locator(':not([data-testid])')).click()
        await expect(settings).toHaveCount(0)
        expect(JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8')).settings?.botsFolder).toBe('~/t572-while-focused')
    })
})
