import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { REPO_ROOT, LaunchResult, chooseSidebarView, closeApp, launchAppWithWorkspaces, resizeMainWindow, expectFakeAgents, fakeAgentShell } from './helpers'

/**
 * T613 — the sidebar's Bots section (PR 6 of the bots plan, 2026-12-18; decision 0027 «a section of the sidebar, like
 * the Playground»). Bots are made over the Control API, each behind its own `claude` that runs chat-mock; nothing of
 * the person's own bots folder or Claude is touched.
 *
 * The first screen has no Playground (off unless turned on) and a «BOTS» heading with «+ New bot». New bot → the form
 * → the row, with the keys on it. Two bots over the API: scribe woken (awake), triage asleep (a moon). A bot's home
 * workspace is in no folder and not in the list — only under its row; no «Bots» workspace folder is made. A question
 * on triage's item → an amber «1» on its row → a press opens the checklist panel on that checklist. Right-click:
 * the info lines, Wake… / Go to session, New session, Home folder, Open MEMORY.md, Undo (off, with its reason), Remove
 * from Sidebar. Wake… with one line → triage's session under its row. New session → a plain session in scribe's home
 * under scribe. Remove from Sidebar → no row, `hiddenBots` saved → «1 hidden — Show» brings it back. No Bots tab,
 * header button or View ▾ row, and an old build's `app:bots` request opens no blank tab. Settings › Sidebar «Show Bots»
 * off → no section, and the home is still in no folder (like the Playground off); `PATCH /v1/settings {showBots:false}`
 * the same; `{showPlayground:true}` then `null` → the Playground comes and goes. In All sessions nothing lists the bots
 * folder. 390 wide: a bot row's name still shows its first letters.
 * Codex review (2026-12-18): Home folder and Open MEMORY.md reach main's shell; ⌘] in triage's row walks it as drawn
 * (its own session first, though a plain one was made before it); a search lists no bot home as a project; Go to Folder
 * on a session of scribe's home opens scribe's closed row and marks the session; with triage off the sidebar, ⌘] in
 * All sessions still reaches its sessions in the list's order. Captures r2: Wake…'s box hides «Asleep — …», the New bot
 * form scrolls into the section's box, Show Bots' words match what off does.
 *
 * Fails on the code before this change: there is no `[data-sidebar-bots]`, and the Playground shows by default. The
 * review's checks are soft, so a run on the build before them (CLIMANAGER_TEST_APP_ROOT) reports each one.
 */

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const softly = expect.configure({ soft: true })
const SHOTS = process.env.T613_SHOTS ?? ''
const LABEL = process.env.T613_LABEL ?? 'after'

interface Discovery { url: string; token: string }

function apiFor(home: string) {
    const discovery = JSON.parse(fs.readFileSync(path.join(home, 'control-api.json'), 'utf-8')) as Discovery
    return async <T = any>(method: string, route: string, body?: unknown): Promise<{ status: number; json: T }> => {
        const res = await fetch(discovery.url + route, {
            method,
            headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't613' },
            body: body === undefined ? undefined : JSON.stringify(body)
        })
        const text = await res.text()
        return { status: res.status, json: (text ? JSON.parse(text) : null) as T }
    }
}

function readConfig(userDataDir: string): any {
    return JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8'))
}

async function countInvokes(ctx: LaunchResult, channels: string[]): Promise<void> {
    await ctx.app.evaluate(({ ipcMain }, list) => {
        const g = globalThis as unknown as { __t613: Record<string, number> }
        g.__t613 = {}
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => unknown> })._invokeHandlers
        for (const channel of list) {
            const handler = handlers.get(channel)
            if (!handler) throw new Error(`no handler for ${channel}`)
            handlers.set(channel, (...a: unknown[]) => {
                g.__t613[channel] = (g.__t613[channel] ?? 0) + 1
                return handler(...a)
            })
        }
    }, channels)
}

async function takeCounts(ctx: LaunchResult): Promise<Record<string, number>> {
    return ctx.app.evaluate(() => {
        const g = globalThis as unknown as { __t613: Record<string, number> }
        const out = { ...g.__t613 }
        g.__t613 = {}
        return out
    })
}

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.screenshot({ path: path.join(SHOTS, `t613-${LABEL}-${name}.png`) })
}

test.describe('T613 sidebar Bots section', () => {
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

    test('section, new bot, rows, needs-you badge, menu, wake, new session, remove/show, settings and the API', async () => {
        test.setTimeout(300_000)
        const home = tempDir('climanger-t613-home-')
        const person = tempDir('climanger-t613-person-')
        const claudeDir = tempDir('climanger-t613-claude-')
        const bin = tempDir('climanger-t613-bin-')
        const fake = fakeAgentShell(tempDir('climanger-t613-fake-'))
        const agentFor = (bot: string): string => {
            const transcripts = path.join(claudeDir, 'projects', path.join(home, 'bots', bot).replace(/[^A-Za-z0-9]/g, '-'))
            fs.mkdirSync(transcripts, { recursive: true })
            const agent = path.join(bin, `claude-${bot}`, 'claude')
            fs.mkdirSync(path.dirname(agent), { recursive: true })
            fs.writeFileSync(agent, `#!/bin/sh\nexec node ${MOCK} --transcript ${path.join(transcripts, 'seed.jsonl')} --work-ms 300 "$@"\n`, { mode: 0o755 })
            return agent
        }

        ctx = await launchAppWithWorkspaces([{ id: 'ws-1', name: 'T613WS', path: person, sessions: [{ id: 't613-person', name: 'Person' }] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { CLIMANAGER_HOME: home, CLAUDE_CONFIG_DIR: claudeDir, ...fake.env }
        })
        const c = ctx
        const { page } = c
        await resizeMainWindow(c.app, 1280, 900)
        await expect.poll(() => fs.existsSync(path.join(home, 'control-api.json')), { timeout: 15_000 }).toBe(true)
        const api = apiFor(home)
        await expectFakeAgents(api, 't613-person', fake.bin)
        await c.app.evaluate(({ shell }) => {
            const calls: string[] = []
            ;(globalThis as unknown as { __t613Shell: string[] }).__t613Shell = calls
            shell.showItemInFolder = (fullPath: string) => { calls.push(`finder ${fullPath}`) }
            shell.openPath = async (target: string) => {
                calls.push(`open ${target}`)
                return ''
            }
        })
        const shellCalls = () => c.app.evaluate(() => (globalThis as unknown as { __t613Shell: string[] }).__t613Shell)
        const visibleSession = (): Promise<string> => page.evaluate(() =>
            Array.from(document.querySelectorAll('[data-session-id]'))
                .filter((el) => getComputedStyle(el).visibility === 'visible')
                .map((el) => el.getAttribute('data-session-id'))
                .join(',') || 'none')
        const section = page.locator('[data-sidebar-bots]')
        const row = (name: string) => section.locator(`[data-sidebar-bot="${name}"]`)

        // the first screen: no Playground, the Bots section with its heading and New bot
        await expect(section).toBeVisible({ timeout: 15_000 })
        await expect(section.locator('[data-sidebar-bots-heading]')).toHaveText('BOTS')
        await expect(page.getByText('PLAYGROUND', { exact: true })).toHaveCount(0)
        expect(readConfig(c.userDataDir).settings.showPlayground).toBeUndefined()
        await shot(page, 'first')

        // New bot → the form → the row, with the keys on it
        await section.locator('[data-sidebar-bots-new]').click()
        const name = section.locator('[data-bots-new-name]')
        await name.fill('Bad Name')
        await expect(section.locator('[data-bots-new-create]')).toBeDisabled()
        await name.fill('helper')
        await expect(section.locator('[data-bots-new-hint]')).toContainText(path.join(home, 'bots', 'helper'))
        await shot(page, 'new-form')
        await section.locator('[data-bots-new-create]').click()
        await expect(row('helper')).toBeVisible({ timeout: 10_000 })
        await expect.poll(() => page.evaluate(() => document.activeElement?.closest('[data-sidebar-bot]')?.getAttribute('data-sidebar-bot') ?? '')).toBe('helper')
        expect(fs.existsSync(path.join(home, 'bots', 'helper', 'SOUL.md'))).toBe(true)
        await expect(row('helper')).toHaveAttribute('data-state', 'asleep')
        await expect(row('helper').locator('[data-sidebar-bot-asleep]')).toHaveAttribute('title', 'Asleep')

        // two bots over the API; scribe awake
        expect((await api('POST', '/v1/bots', { name: 'scribe', command: agentFor('scribe') })).status).toBe(201)
        expect((await api('POST', '/v1/bots', { name: 'triage', command: agentFor('triage') })).status).toBe(201)
        const woke = await api('POST', '/v1/bots/scribe/wake', { prompt: 'hello scribe' })
        expect(woke.status).toBe(200)
        const scribeSession = woke.json.sessionId as string
        await expect(row('scribe')).toHaveAttribute('data-state', 'awake', { timeout: 15_000 })
        await expect(row('triage')).toHaveAttribute('data-state', 'asleep')
        expect(await section.locator('[data-sidebar-bot]').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-sidebar-bot')))).toEqual(['helper', 'scribe', 'triage'])

        // scribe's home: no «Bots» folder, no folder row, only under its row
        const config = readConfig(c.userDataDir)
        const scribeHome = config.workspaces.find((w: any) => path.resolve(w.path) === path.join(home, 'bots', 'scribe'))
        expect(scribeHome).toBeTruthy()
        expect(scribeHome.folderId).toBeUndefined()
        expect((config.folders ?? []).map((f: any) => f.name)).not.toContain('Bots')
        await expect(page.locator(`[data-workspace-item="${scribeHome.id}"]`)).toHaveCount(0)
        await row('scribe').locator('[data-sidebar-bot-row]').click()
        await expect(row('scribe').locator(`[data-session-item="${scribeSession}"]`)).toBeVisible()
        await expect(row('triage').locator('[data-sidebar-bot-empty]')).toHaveCount(0)
        await row('triage').locator('[data-sidebar-bot-row]').click()
        await expect(row('triage').locator('[data-sidebar-bot-empty]')).toHaveText('Asleep — right-click › Wake…')
        expect(JSON.parse(await page.evaluate(() => localStorage.getItem('sidebar-bots-expanded') ?? '[]')).sort()).toEqual(['scribe', 'triage'])

        // a question on triage's item: the amber count, and a press opens the checklist panel on that checklist
        const made = await api('POST', '/v1/checklists', { title: 'T613 questions', items: [{ text: 'Close it?', assignee: 'bot:triage' }, { text: 'Notes', assignee: 'bot:scribe' }] })
        const checklistId = made.json.checklist.id as string
        await api('POST', '/v1/checklists', { title: 'T613 other', items: ['unrelated'] })
        expect((await api('POST', `/v1/checklists/${checklistId}/items/1`, { ask: { text: 'Close it?', replies: ['Yes'] } })).status).toBe(200)
        const badge = row('triage').locator('[data-sidebar-bot-needs]')
        await expect(badge).toHaveText('1', { timeout: 10_000 })
        await expect(badge).toHaveAttribute('title', '1 waiting for you')
        await expect(row('scribe').locator('[data-sidebar-bot-needs]')).toHaveCount(0)
        await shot(page, 'rows')
        await badge.click()
        await expect(page.getByTestId('checklist-panel')).toBeVisible()
        await expect(page.getByTestId('checklist-title')).toHaveText('T613 questions')
        await expect.poll(() => page.evaluate(() => localStorage.getItem('checklists-last-viewed'))).toBe(checklistId)
        // the panel takes the keys as from its chip (its add field), so Esc closes it
        await expect.poll(() => page.evaluate(() => document.activeElement?.closest('[data-testid="checklist-panel"]') !== null)).toBe(true)
        await page.keyboard.press('Escape')
        await expect(page.getByTestId('checklist-panel')).toHaveCount(0)

        // right-click triage: the menu, its info lines and items; Esc and a press outside close it
        await row('triage').locator('[data-sidebar-bot-row]').click({ button: 'right' })
        const menu = page.locator('[data-sidebar-bot-menu="triage"]')
        await expect(menu).toBeVisible()
        await expect(menu.locator('[data-sidebar-bot-menu-items]')).toHaveText('1 open · 1 needs you')
        await expect(menu.locator('[data-bot-memory-summary]')).toContainText('Memory:')
        await expect(menu.locator('[data-bot-memory-summary]')).toContainText('never tidied')
        for (const item of ['[data-sidebar-bot-wake]', '[data-sidebar-bot-new-session]', '[data-sidebar-bot-home]', '[data-sidebar-bot-memory-open]', '[data-bot-memory-undo]', '[data-sidebar-bot-remove]']) {
            await expect(menu.locator(item), item).toHaveCount(1)
        }
        await expect(menu.locator('[data-sidebar-bot-go]')).toHaveCount(0)
        await expect(menu.locator('[data-bot-memory-undo]')).toBeDisabled()
        await expect(menu.locator('[data-bot-memory-undo]').locator('xpath=..')).toHaveAttribute('title', 'Nothing to undo: it was never tidied.')
        await shot(page, 'menu')
        await page.keyboard.press('Escape')
        await expect(menu).toHaveCount(0)
        await row('scribe').locator('[data-sidebar-bot-row]').click({ button: 'right' })
        await expect(page.locator('[data-sidebar-bot-menu="scribe"] [data-sidebar-bot-go]')).toHaveCount(1)
        await expect(page.locator('[data-sidebar-bot-menu="scribe"] [data-sidebar-bot-wake]')).toHaveCount(0)
        // another row's right-click (a workspace row, above the section — the open menu may cover the bot rows) closes it
        await page.locator('[data-workspace-item="ws-1"] > [role="button"]').click({ button: 'right' })
        await expect(page.locator('[data-sidebar-bot-menu="scribe"]')).toHaveCount(0)
        await expect(page.locator('[data-sidebar-menu="workspace"]')).toBeVisible()
        await page.keyboard.press('Escape')
        await row('helper').locator('[data-sidebar-bot-row]').click({ button: 'right' })
        await expect(page.locator('[data-sidebar-bot-menu="helper"]')).toBeVisible()
        await page.mouse.click(900, 500)
        await expect(page.locator('[data-sidebar-bot-menu="helper"]')).toHaveCount(0)

        // Home folder and Open MEMORY.md reach main's shell
        await row('triage').locator('[data-sidebar-bot-row]').click({ button: 'right' })
        await menu.locator('[data-sidebar-bot-home]').click()
        await expect.poll(shellCalls).toContain(`finder ${path.join(home, 'bots', 'triage')}`)
        await row('triage').locator('[data-sidebar-bot-row]').click({ button: 'right' })
        await menu.locator('[data-sidebar-bot-memory-open]').click()
        await expect.poll(shellCalls).toContain(`open ${path.join(home, 'bots', 'triage', 'MEMORY.md')}`)
        await expect(menu).toHaveCount(0)

        // a plain session at triage's home before it wakes, and one after: saved [plain1, bot, plain2], drawn [bot, plain1, plain2]
        const newSessionUnder = async (bot: string): Promise<string> => {
            const known = new Set(readConfig(c.userDataDir).workspaces.flatMap((w: any) => w.sessions.map((s: any) => s.id)))
            await row(bot).locator('[data-sidebar-bot-row]').click({ button: 'right' })
            await page.locator(`[data-sidebar-bot-menu="${bot}"] [data-sidebar-bot-new-session]`).click()
            await expect.poll(() => readConfig(c.userDataDir).workspaces.flatMap((w: any) => w.sessions).filter((s: any) => !known.has(s.id)).length, { timeout: 10_000 }).toBe(1)
            return readConfig(c.userDataDir).workspaces.flatMap((w: any) => w.sessions).find((s: any) => !known.has(s.id)).id as string
        }
        const triagePlain1 = await newSessionUnder('triage')

        // Wake… with one line: triage's session under its row
        await row('triage').locator('[data-sidebar-bot-row]').click({ button: 'right' })
        await menu.locator('[data-sidebar-bot-wake]').click()
        const input = row('triage').locator('[data-sidebar-bot-wake-input]')
        await expect(input).toBeFocused()
        await expect(row('triage').locator('[data-sidebar-bot-wake-send]')).toBeDisabled()
        await input.fill('look at the queue')
        await input.press('Enter')
        await expect(row('triage')).toHaveAttribute('data-state', 'awake', { timeout: 60_000 })
        const triageSession = readConfig(c.userDataDir).workspaces.flatMap((w: any) => w.sessions).find((s: any) => s.bot === 'triage')?.id as string
        expect(triageSession).toBeTruthy()
        await expect(row('triage').locator(`[data-session-item="${triageSession}"]`)).toBeVisible({ timeout: 10_000 })
        const triagePlain2 = await newSessionUnder('triage')
        const triageHome = readConfig(c.userDataDir).workspaces.find((w: any) => path.resolve(w.path) === path.join(home, 'bots', 'triage'))
        expect(triageHome.sessions.map((s: any) => s.id)).toEqual([triagePlain1, triageSession, triagePlain2])
        await softly.poll(() => row('triage').locator('[data-session-item]').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-session-item'))))
            .toEqual([triageSession, triagePlain1, triagePlain2])
        // ⌘[ ] walks the row as drawn: plain1 → plain2 → (round) the bot's own → plain2 back
        await row('triage').locator(`[data-session-item="${triagePlain1}"]`).click()
        await expect.poll(visibleSession).toBe(triagePlain1)
        await page.keyboard.press('Meta+BracketRight')
        await softly.poll(visibleSession).toBe(triagePlain2)
        await page.keyboard.press('Meta+BracketRight')
        await softly.poll(visibleSession).toBe(triageSession)
        await page.keyboard.press('Meta+BracketLeft')
        await softly.poll(visibleSession).toBe(triagePlain2)

        // Wake…'s box open on an asleep bot's row: no «Asleep — right-click › Wake…» under it
        await row('helper').locator('[data-sidebar-bot-row]').click()
        await expect(row('helper').locator('[data-sidebar-bot-empty]')).toBeVisible()
        await row('helper').locator('[data-sidebar-bot-row]').click({ button: 'right' })
        await page.locator('[data-sidebar-bot-menu="helper"] [data-sidebar-bot-wake]').click()
        await expect(row('helper').locator('[data-sidebar-bot-wake-input]')).toBeFocused()
        await expect(row('helper').locator('[data-sidebar-bot-empty]')).toHaveCount(0)
        await page.keyboard.press('Escape')
        await expect(row('helper').locator('[data-sidebar-bot-wake-input]')).toHaveCount(0)
        await expect(row('helper').locator('[data-sidebar-bot-empty]')).toBeVisible()
        await row('helper').locator('[data-sidebar-bot-row]').click()

        // with the rows full, «+ New bot» brings its form into view: Create inside the section's scroll box
        await section.locator('[data-sidebar-bots-new]').click()
        await expect(section.locator('[data-bots-new-name]')).toBeFocused()
        await expect.poll(() => section.evaluate((box) => {
            const outer = box.getBoundingClientRect()
            const create = box.querySelector('[data-bots-new-create]')!.getBoundingClientRect()
            return { scrolls: box.scrollHeight > box.clientHeight, inside: create.top >= outer.top - 1 && create.bottom <= outer.bottom + 1 }
        })).toEqual({ scrolls: true, inside: true })
        await shot(page, 'new-form-full')
        await section.locator('[data-bots-new-form]').getByRole('button', { name: 'Cancel' }).click()
        await expect(section.locator('[data-bots-new-form]')).toHaveCount(0)

        // New session in scribe's home: a plain session (no bot mark) under scribe
        const before = new Set(readConfig(c.userDataDir).workspaces.flatMap((w: any) => w.sessions.map((s: any) => s.id)))
        await row('scribe').locator('[data-sidebar-bot-row]').click({ button: 'right' })
        await page.locator('[data-sidebar-bot-menu="scribe"] [data-sidebar-bot-new-session]').click()
        await expect(page.locator('[data-sidebar-bot-menu="scribe"]')).toHaveCount(0, { timeout: 10_000 })
        await expect.poll(() => readConfig(c.userDataDir).workspaces.flatMap((w: any) => w.sessions).filter((s: any) => !before.has(s.id)).length, { timeout: 10_000 }).toBe(1)
        const fresh = readConfig(c.userDataDir).workspaces.flatMap((w: any) => w.sessions.map((s: any) => ({ ...s, workspaceId: w.id }))).find((s: any) => !before.has(s.id))
        expect(fresh.workspaceId).toBe(scribeHome.id)
        expect(fresh.bot).toBeUndefined()
        expect(fresh.aiControl).toBeUndefined()
        await expect(row('scribe').locator(`[data-session-item="${fresh.id}"]`)).toBeVisible({ timeout: 10_000 })

        // Remove from Sidebar → «1 hidden — Show» → back
        await row('helper').locator('[data-sidebar-bot-row]').click({ button: 'right' })
        await page.locator('[data-sidebar-bot-menu="helper"] [data-sidebar-bot-remove]').click()
        await expect(row('helper')).toHaveCount(0)
        await expect.poll(() => readConfig(c.userDataDir).settings.hiddenBots).toEqual(['helper'])
        await expect(section.locator('[data-sidebar-bots-hidden]')).toHaveText('1 hidden —Show')
        expect(fs.existsSync(path.join(home, 'bots', 'helper', 'SOUL.md'))).toBe(true)
        await section.locator('[data-sidebar-bots-show]').click()
        await expect(row('helper')).toBeVisible()
        await expect.poll(() => readConfig(c.userDataDir).settings.hiddenBots).toEqual([])

        // no Bots tab, header button or View ▾ row
        await expect(page.locator('[data-bots-button]')).toHaveCount(0)
        await expect(page.locator('[data-page-tab="app:bots"]')).toHaveCount(0)
        // an older build's request for its Bots tab opens nothing; a known page still opens
        await page.evaluate(() => window.dispatchEvent(new CustomEvent('climanager:open-app-page-tab', { detail: { id: 'app:bots', title: 'Bots' } })))
        await page.waitForTimeout(500)
        await softly(page.locator('[data-page-tab="app:bots"]')).toHaveCount(0)
        await page.evaluate(() => window.dispatchEvent(new CustomEvent('climanager:open-app-page-tab', { detail: { id: 'app:board', title: 'Board' } })))
        await expect(page.locator('[data-page-tab="app:board"]')).toBeVisible()
        await page.locator('[data-page-tab-close="app:board"]').click()
        await expect(page.locator('[data-page-tab="app:board"]')).toHaveCount(0)

        // a search lists no bot home as a project; its sessions are found
        await page.getByTestId('sidebar-search-toggle').click()
        await page.getByTestId('sidebar-search-input').fill('scribe')
        await expect(page.getByTestId('sidebar-search-session-results').locator(`[data-session-item="${scribeSession}"]`)).toBeVisible()
        await softly(page.getByTestId('sidebar-search-results').locator(`[data-workspace-item="${scribeHome.id}"]`)).toHaveCount(0)
        await page.getByTestId('sidebar-search-input').fill('')
        await page.keyboard.press('Escape')
        await page.getByTestId('sidebar-view-menu').click()
        await expect(page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab]')).toHaveCount(2)
        await expect(page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="bots"]')).toHaveCount(0)
        await page.keyboard.press('Escape')

        // All sessions: nothing lists the bots folder; bot sessions are there
        await countInvokes(c, ['list-bots'])
        await chooseSidebarView(page, 'list')
        await expect(section).toHaveCount(0)
        await takeCounts(c)
        await page.waitForTimeout(6000)
        expect((await takeCounts(c))['list-bots'] ?? 0, 'All sessions lists no bots').toBe(0)
        await expect(page.locator(`[data-session-item="${scribeSession}"]`)).toBeVisible()
        await chooseSidebarView(page, 'folders')
        await expect(section).toBeVisible()
        await page.waitForTimeout(6000)
        expect((await takeCounts(c))['list-bots'] ?? 0, 'the section lists them while it is on screen').toBeGreaterThanOrEqual(1)

        // Go to Folder on a session of scribe's home, its row closed: the row opens and the session is marked
        await row('scribe').locator('[data-sidebar-bot-row]').click()
        await expect(row('scribe').locator('[data-sidebar-bot-sessions]')).toHaveCount(0)
        await chooseSidebarView(page, 'list')
        await page.locator(`[data-testid="sidebar-all-sessions"] [data-session-item="${fresh.id}"]`).click({ button: 'right' })
        await page.locator('[data-sidebar-menu="session"]').getByTestId('session-menu-go-to-folder').click()
        await expect(page.locator('[data-testid="sidebar-view-menu"][data-view="folders"]')).toBeVisible()
        const revealed = row('scribe').locator(`[data-session-item="${fresh.id}"]`)
        await softly(revealed).toBeVisible()
        await softly(revealed).toHaveAttribute('data-revealed', 'true')
        await softly(revealed).toBeInViewport()
        await shot(page, 'go-to-folder')

        // a hidden bot's sessions are listed in All sessions only: ⌘] reaches one there, in the list's order
        expect((await api('PATCH', '/v1/settings', { hiddenBots: ['triage'] })).status).toBe(200)
        await expect(row('triage')).toHaveCount(0, { timeout: 10_000 })
        await chooseSidebarView(page, 'list')
        const list = page.getByTestId('sidebar-all-sessions')
        await list.hover()
        const triageIds = new Set([triagePlain1, triageSession, triagePlain2])
        const listed = await list.locator('[data-session-item]').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-session-item') ?? ''))
        const at = listed.findIndex((id, i) => i > 0 && triageIds.has(id) && !triageIds.has(listed[i - 1]))
        expect(at, listed.join(' ')).toBeGreaterThan(0)
        await list.locator(`[data-session-item="${listed[at - 1]}"]`).click()
        await expect.poll(visibleSession).toBe(listed[at - 1])
        await page.keyboard.press('Meta+BracketRight')
        await softly.poll(visibleSession).toBe(listed[at])
        expect((await api('PATCH', '/v1/settings', { hiddenBots: [] })).status).toBe(200)
        await chooseSidebarView(page, 'folders')
        await expect(row('triage')).toBeVisible({ timeout: 10_000 })

        // the API: Show Bots off → no section and the home still in no folder (like the Playground off), the bots folder
        // still read; on again; the Playground on, then null → off
        expect((await api('PATCH', '/v1/settings', { showBots: false })).status).toBe(200)
        await expect(section).toHaveCount(0, { timeout: 10_000 })
        await takeCounts(c)
        await page.waitForTimeout(6000)
        await softly(page.locator(`[data-workspace-item="${scribeHome.id}"]`)).toHaveCount(0)
        softly((await takeCounts(c))['list-bots'] ?? 0, 'the folders read the bots with the section off').toBeGreaterThanOrEqual(1)
        expect((await api('PATCH', '/v1/settings', { showBots: true })).status).toBe(200)
        await expect(section).toBeVisible({ timeout: 10_000 })
        await expect(page.locator(`[data-workspace-item="${scribeHome.id}"]`)).toHaveCount(0)
        expect((await api('PATCH', '/v1/settings', { hiddenBots: ['Bad Name'] })).status).toBe(400)
        expect((await api('PATCH', '/v1/settings', { showPlayground: true })).status).toBe(200)
        await expect(page.getByText('PLAYGROUND', { exact: true })).toBeVisible({ timeout: 10_000 })
        // the Bots section sits above the Playground
        const order = await page.evaluate(() => {
            const bots = document.querySelector('[data-sidebar-bots]')!.getBoundingClientRect()
            const play = Array.from(document.querySelectorAll('div')).find((d) => d.textContent === 'PLAYGROUND')!.getBoundingClientRect()
            return bots.bottom <= play.top + 1
        })
        expect(order).toBe(true)
        await shot(page, 'with-playground')
        expect((await api('PATCH', '/v1/settings', { showPlayground: null })).status).toBe(200)
        await expect(page.getByText('PLAYGROUND', { exact: true })).toHaveCount(0, { timeout: 10_000 })

        // Settings › Sidebar «Show Bots» off → no section, saved
        await page.locator('button[title^="Settings"]').first().click()
        await page.getByTestId('settings-category-sidebar').click()
        // its words say what off does now: the homes go with the section, the sessions stay in All sessions
        await expect(page.getByTestId('settings-sidebar-bots')).toContainText('stay in All sessions')
        await expect(page.getByTestId('settings-sidebar-bots')).not.toContainText('among your folders')
        const toggle = page.getByTestId('settings-show-bots')
        await expect(toggle).toHaveAttribute('aria-checked', 'true')
        await toggle.click()
        await page.getByRole('button', { name: 'Save', exact: true }).click()
        await expect(section).toHaveCount(0, { timeout: 15_000 })
        await expect.poll(() => readConfig(c.userDataDir).settings.showBots).toBe(false)
        expect(c.pageErrors).toEqual([])
    })

    test('390 wide: the section reads, a bot row keeps its first letters, its menu stays on screen', async () => {
        test.setTimeout(120_000)
        const home = tempDir('climanger-t613n-home-')
        const person = tempDir('climanger-t613n-person-')
        ctx = await launchAppWithWorkspaces([{ id: 'ws-1', name: 'T613N', path: person, sessions: [{ id: 't613n', name: 'Shell' }] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { CLIMANAGER_HOME: home }
        })
        const { page, app } = ctx
        await expect.poll(() => fs.existsSync(path.join(home, 'control-api.json')), { timeout: 15_000 }).toBe(true)
        const api = apiFor(home)
        const long = 'release-notes-for-the-quarterly'
        expect((await api('POST', '/v1/bots', { name: long })).status).toBe(201)
        await resizeMainWindow(app, 390, 800)
        await expect.poll(() => page.evaluate(() => innerWidth)).toBe(390)
        const row = page.locator(`[data-sidebar-bot="${long}"]`)
        await expect(row).toBeVisible({ timeout: 15_000 })
        const facts = await row.locator('[data-sidebar-bot-name]').evaluate((el) => {
            const box = el.getBoundingClientRect()
            const range = document.createRange()
            range.setStart(el.firstChild!, 0)
            range.setEnd(el.firstChild!, 4)
            const first = range.getBoundingClientRect()
            return { left: box.left, width: box.width, firstLeft: first.left, firstRight: first.right, boxRight: box.right, inWindow: box.right <= innerWidth }
        })
        expect(facts.width, 'the name has room').toBeGreaterThan(60)
        expect(facts.firstLeft).toBeGreaterThanOrEqual(facts.left - 1)
        expect(facts.firstRight, 'its first letters are shown').toBeLessThanOrEqual(facts.boxRight)
        expect(facts.inWindow).toBe(true)
        await row.locator('[data-sidebar-bot-row]').click({ button: 'right' })
        const menu = page.locator(`[data-sidebar-bot-menu="${long}"]`)
        await expect(menu).toBeVisible()
        const box = await menu.boundingBox()
        expect(box!.x).toBeGreaterThanOrEqual(0)
        expect(box!.x + box!.width).toBeLessThanOrEqual(390)
        expect(box!.y).toBeGreaterThanOrEqual(0)
        expect(box!.y + box!.height, 'a menu low in the window opens upward').toBeLessThanOrEqual(await page.evaluate(() => innerHeight))
        await shot(page, 'narrow-390')
        await page.keyboard.press('Escape')
        expect(ctx.pageErrors).toEqual([])
    })
})
