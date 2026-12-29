import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { REPO_ROOT, LaunchResult, chooseSidebarView, closeApp, launchAppWithWorkspaces, resizeMainWindow, expectFakeAgents, fakeAgentShell } from './helpers'

/**
 * T660 — the sidebar's Bots section in All sessions too (bots-list-1218, decision 0027 «Where bots show»; the person:
 * 「List 등에도 나오는게 좋지 않을까」). Two bots over the Control API, each behind its own `claude` that runs chat-mock:
 * awake (woken) and sleepy (never run).
 *
 * List: the section under the list, «Bots | Leads», both rows, no Playground; a bot's session stays a row of the list too (its
 * session menu is there), marked with the bot. A press on awake shows its session in Chat and the view stays List; a
 * press on sleepy opens its session. Tree: the section, a press shows the session. Map and Board in front:
 * the section, a press shows the session and the page goes back. Folders as before. A search and Threads keep the section,
 * as the Folders view keeps it in a search. The pick's bar sits between the list and the section. `showBots` off → no section in List or Tree, the bot's session still a row,
 * and All sessions reads no bots folder for 6 s. 390 wide: the rows' names start inside the window.
 *
 * Fails on the code before this change: All sessions draws no `[data-sidebar-bots]`. T660_BEFORE=1 (with
 * CLIMANAGER_TEST_APP_ROOT at the old build) only takes the captures of List, Tree and Map, T660_SHOTS where they go.
 */

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const softly = expect.configure({ soft: true })
const SHOTS = process.env.T660_SHOTS ?? ''
const LABEL = process.env.T660_LABEL ?? 'after'
const BEFORE = process.env.T660_BEFORE === '1'

interface Discovery { url: string; token: string }

function apiFor(home: string) {
    const discovery = JSON.parse(fs.readFileSync(path.join(home, 'control-api.json'), 'utf-8')) as Discovery
    return async <T = any>(method: string, route: string, body?: unknown): Promise<{ status: number; json: T }> => {
        const res = await fetch(discovery.url + route, {
            method,
            headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't660' },
            body: body === undefined ? undefined : JSON.stringify(body)
        })
        const text = await res.text()
        return { status: res.status, json: (text ? JSON.parse(text) : null) as T }
    }
}

function sessionsOf(userDataDir: string): any[] {
    const config = JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8'))
    return (config.workspaces ?? []).flatMap((w: any) => w.sessions ?? [])
}

async function countInvokes(ctx: LaunchResult, channel: string): Promise<void> {
    await ctx.app.evaluate(({ ipcMain }, name) => {
        const g = globalThis as unknown as { __t660: number }
        g.__t660 = 0
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => unknown> })._invokeHandlers
        const handler = handlers.get(name)
        if (!handler) throw new Error(`no handler for ${name}`)
        handlers.set(name, (...a: unknown[]) => {
            g.__t660 += 1
            return handler(...a)
        })
    }, channel)
}

async function takeCount(ctx: LaunchResult): Promise<number> {
    return ctx.app.evaluate(() => {
        const g = globalThis as unknown as { __t660: number }
        const out = g.__t660
        g.__t660 = 0
        return out
    })
}

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.screenshot({ path: path.join(SHOTS, `t660-${LABEL}-${name}.png`) })
}

test.describe('T660 Bots section in All sessions', () => {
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

    test('List and Tree draw the Bots section; a press talks; search and Threads keep it; Show Bots off takes it away', async () => {
        test.setTimeout(240_000)
        const home = tempDir('climanger-t660-home-')
        const person = tempDir('climanger-t660-person-')
        const claudeDir = tempDir('climanger-t660-claude-')
        const bin = tempDir('climanger-t660-bin-')
        const fake = fakeAgentShell(tempDir('climanger-t660-fake-'))
        const agentFor = (bot: string): string => {
            const transcripts = path.join(claudeDir, 'projects', path.join(home, 'bots', bot).replace(/[^A-Za-z0-9]/g, '-'))
            fs.mkdirSync(transcripts, { recursive: true })
            const agent = path.join(bin, `claude-${bot}`, 'claude')
            fs.mkdirSync(path.dirname(agent), { recursive: true })
            fs.writeFileSync(agent, `#!/bin/sh\nexec node ${MOCK} --transcript ${path.join(transcripts, 'seed.jsonl')} --work-ms 300 "$@"\n`, { mode: 0o755 })
            return agent
        }

        ctx = await launchAppWithWorkspaces([{ id: 'ws-1', name: 'T660WS', path: person, sessions: [{ id: 't660-person', name: 'Person' }] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { CLIMANAGER_HOME: home, CLAUDE_CONFIG_DIR: claudeDir, ...fake.env }
        })
        const c = ctx
        const { page } = c
        await resizeMainWindow(c.app, 1280, 800)
        await expect.poll(() => fs.existsSync(path.join(home, 'control-api.json')), { timeout: 15_000 }).toBe(true)
        const api = apiFor(home)
        await expectFakeAgents(api, 't660-person', fake.bin)
        const visibleSession = (): Promise<string> => page.evaluate(() =>
            [...new Set(Array.from(document.querySelectorAll('[data-session-id]'))
                .filter((el) => getComputedStyle(el).visibility === 'visible' && (el as HTMLElement).offsetWidth > 0 && !el.closest('[data-sidebar-bots], aside, [data-testid="sidebar-all-sessions"]'))
                .map((el) => el.getAttribute('data-session-id')))]
                .join(',') || 'none')
        const section = page.locator('[data-sidebar-bots]')
        const row = (name: string) => section.locator(`[data-sidebar-bot="${name}"]`)
        const press = (name: string) => row(name).locator('[data-sidebar-bot-row]')
        const list = page.getByTestId('sidebar-all-sessions')
        const listRow = (id: string) => list.locator(`[data-session-item="${id}"]`)
        const chatOf = (id: string) => page.locator(`[data-testid="chat-view"][data-session-id="${id}"]`)

        expect((await api('POST', '/v1/bots', { name: 'awake', command: agentFor('awake') })).status).toBe(201)
        expect((await api('POST', '/v1/bots', { name: 'sleepy', command: agentFor('sleepy') })).status).toBe(201)
        const woke = await api('POST', '/v1/bots/awake/wake', { prompt: 'hello awake' })
        expect(woke.status).toBe(200)
        const awakeSession = woke.json.sessionId as string
        await expect(row('awake')).toHaveAttribute('data-state', 'awake', { timeout: 15_000 })
        await page.locator('[data-session-item="t660-person"]').click()
        await expect.poll(visibleSession).toBe('t660-person')

        // List: the section under the list, both rows, no Playground; the bot's session stays a row there, marked
        await chooseSidebarView(page, 'list')
        if (BEFORE) {
            // the build before this change, for the review page's «before»: List at 1280 and 390, nothing judged
            await page.waitForTimeout(1500)
            await shot(page, 'list-1280')
            await resizeMainWindow(c.app, 390, 800)
            await page.waitForTimeout(800)
            await shot(page, 'list-390')
            await resizeMainWindow(c.app, 1280, 800)
            await chooseSidebarView(page, 'tree')
            await page.waitForTimeout(800)
            await shot(page, 'tree-1280')
            await page.getByTestId('sidebar-view-menu').click()
            await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="map"]').click()
            await page.locator('[data-map-page]').waitFor()
            await page.waitForTimeout(800)
            await shot(page, 'map-1280')
            return
        }
        await expect(section).toBeVisible({ timeout: 10_000 })
        await expect(section.locator('[data-sidebar-bots-heading] [data-bots-view]')).toHaveText(['Bots', 'Leads'])
        expect(await section.locator('[data-sidebar-bot]').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-sidebar-bot')))).toEqual(['awake', 'sleepy'])
        await expect(row('sleepy')).toHaveAttribute('data-state', 'asleep')
        await expect(page.getByText('PLAYGROUND', { exact: true })).toHaveCount(0)
        const listBox = await list.boundingBox()
        const sectionBox = await section.boundingBox()
        expect(listBox && sectionBox && sectionBox.y >= listBox.y + listBox.height - 1, 'the section sits under the list').toBe(true)
        await expect(listRow(awakeSession).locator('[data-session-bot="awake"]')).toBeVisible()
        await shot(page, 'list-1280')
        // 390 wide: the rows' names start inside the window
        await resizeMainWindow(c.app, 390, 800)
        await expect(section).toBeVisible()
        const nameBox = await row('awake').boundingBox()
        expect(nameBox && nameBox.x >= 0 && nameBox.x < 390, 'the row starts inside the window').toBe(true)
        await page.waitForTimeout(500)
        await shot(page, 'list-390')
        await resizeMainWindow(c.app, 1280, 800)

        // the pick's bar sits between the list and the section, covering neither
        await listRow('t660-person').hover()
        await page.locator('[data-session-select="t660-person"]').click()
        const bar = page.getByTestId('session-selection-bar')
        await expect(bar).toBeVisible()
        const barBox = await bar.boundingBox()
        const sectionNow = await section.boundingBox()
        const listNow = await list.boundingBox()
        expect(barBox && sectionNow && listNow && barBox.y >= listNow.y + listNow.height - 1 && barBox.y + barBox.height <= sectionNow.y + 1,
            `bar ${JSON.stringify(barBox)} between list ${JSON.stringify(listNow)} and section ${JSON.stringify(sectionNow)}`).toBe(true)
        await shot(page, 'list-pick')
        await page.getByTestId('session-selection-clear').click()
        await expect(bar).toHaveCount(0)

        // a press on awake: its session in Chat, the view stays List
        await press('awake').click()
        await expect.poll(visibleSession).toBe(awakeSession)
        await expect(chatOf(awakeSession)).toBeVisible()
        await expect(press('awake')).toHaveAttribute('data-active', 'true')
        await expect(page.locator('[data-testid="sidebar-view-menu"][data-view="list"]')).toBeVisible()
        // a press on sleepy opens its session
        await press('sleepy').click()
        await expect.poll(() => sessionsOf(c.userDataDir).find((s) => s.bot === 'sleepy')?.id ?? '', { timeout: 20_000 }).not.toBe('')
        const sleepySession = sessionsOf(c.userDataDir).find((s) => s.bot === 'sleepy').id as string
        await expect.poll(visibleSession, { timeout: 20_000 }).toBe(sleepySession)
        await expect(row('sleepy')).toHaveAttribute('data-state', 'awake', { timeout: 15_000 })

        // a search and Threads keep the section, as the Folders view keeps it in a search
        await page.getByTestId('sidebar-search-toggle').click()
        await page.keyboard.type('zzz-nothing')
        await expect(page.getByTestId('sidebar-search-results')).toBeVisible()
        await softly(section).toBeVisible()
        await page.keyboard.press('Escape')
        await page.getByTestId('all-sessions-threads').click()
        await softly(section).toBeVisible()
        await page.getByTestId('all-sessions-threads').click()

        // Tree: the section, a press shows the session
        await page.locator('[data-session-item="t660-person"]').first().click()
        await expect.poll(visibleSession).toBe('t660-person')
        await chooseSidebarView(page, 'tree')
        await expect(section).toBeVisible()
        expect(await section.locator('[data-sidebar-bot]').count()).toBe(2)
        await shot(page, 'tree-1280')
        await press('awake').click()
        await expect.poll(visibleSession).toBe(awakeSession)
        await expect(page.locator('[data-testid="sidebar-view-menu"][data-view="tree"]')).toBeVisible()

        // Map and Board in front (opened from View ▾, the sidebar staying on Tree): the section is there, and a press
        // shows the bot's session, the page going back as for any session coming on screen
        const openPage = async (tab: 'map' | 'board'): Promise<void> => {
            await page.getByTestId('sidebar-view-menu').click()
            await page.getByTestId('sidebar-view-menu-list').locator(`[data-view-tab="${tab}"]`).click()
        }
        await page.locator('[data-session-item="t660-person"]').first().click()
        await expect.poll(visibleSession).toBe('t660-person')
        await openPage('map')
        await expect(page.locator('[data-map-page]')).toBeVisible()
        await expect(section).toBeVisible()
        await expect(page.locator('[data-testid="sidebar-view-menu"][data-view="tree"]')).toBeVisible()
        await shot(page, 'map-1280')
        await press('awake').click()
        await expect.poll(visibleSession).toBe(awakeSession)
        await expect(page.locator('[data-map-page]')).toBeHidden()
        await openPage('board')
        await expect(page.locator('[data-board-page]')).toBeVisible()
        await expect(section).toBeVisible()
        await shot(page, 'board-1280')
        await press('sleepy').click()
        await expect.poll(visibleSession).toBe(sleepySession)
        await expect(page.locator('[data-board-page]')).toBeHidden()

        // Folders: the section as before (T613 has the rest)
        await chooseSidebarView(page, 'folders')
        await expect(section).toBeVisible()
        expect(await section.locator('[data-sidebar-bot]').count()).toBe(2)
        await shot(page, 'folders-1280')

        await chooseSidebarView(page, 'list')

        // Show Bots off: no section in List or Tree, the bot's session still a row, no bots folder read
        expect((await api('PATCH', '/v1/settings', { showBots: false })).status).toBe(200)
        await expect(section).toHaveCount(0, { timeout: 10_000 })
        await expect(listRow(awakeSession)).toBeVisible()
        await chooseSidebarView(page, 'tree')
        await expect(section).toHaveCount(0)
        await chooseSidebarView(page, 'list')
        await countInvokes(c, 'list-bots')
        await page.waitForTimeout(6000)
        expect(await takeCount(c), 'All sessions with the section off reads no bots folder').toBe(0)
        await shot(page, 'list-off')
        expect((await api('PATCH', '/v1/settings', { showBots: true })).status).toBe(200)
        await expect(section).toBeVisible({ timeout: 10_000 })
    })
})
