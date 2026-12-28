import { test, expect, type Page } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chooseSidebarView, closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'
import { conversation, mockAgent, resize, rows, showChat, starOf, writeClaude } from './fixtures/starred'

const CACHE = '18940000-0000-4000-8000-000000000001'
const DOCS = '18940000-0000-4000-8000-000000000002'
const WORKSPACE = 'w-t1894'
const CACHED = 'Clear the image cache before the release.'
const VERIFIED = 'Verify the new logo in a private window.'
const KEPT = 'Keep a copy of the old release notes.'
const SHOTS = process.env.T1894_SHOTS
const LABEL = process.env.T1894_LABEL ?? 'after'
const tabs = (page: Page, id: string) => page.locator(`[data-session-tab="${id}"]`)
const selected = (page: Page) => rows(page).and(page.locator('[aria-current="true"]'))
const pane = (page: Page, id: string) => page.locator(`[data-pane-header="${id}"] [data-crumb="session"]`)

let home = ''
let ctx: LaunchResult | undefined
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = undefined
    if (home) fs.rmSync(home, { recursive: true, force: true })
})

async function launch(thread = false): Promise<Page> {
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1894-')))
    const project = path.join(home, 'release')
    const claude = path.join(home, 'claude')
    fs.mkdirSync(project)
    const cache = writeClaude(claude, project, conversation(1), ['What should we do before the release?', CACHED, 'How do we confirm?', VERIFIED])
    const docs = writeClaude(claude, project, conversation(2), ['Are the release notes ready?', 'Yes. The setup guide also has the new screenshots.'])
    const anchor = JSON.parse(fs.readFileSync(cache, 'utf8').split('\n')[1]).timestamp
    const now = Date.now()
    const kept = {
        id: 'closed-star', starredAt: now - 3_600_000, agent: 'claude', conversationId: conversation(3), role: 'assistant',
        turnTs: null, turnIndex: 1, words: { hash: 1, length: KEPT.length }, saidAt: new Date(now - 7_200_000).toISOString(),
        preview: KEPT, text: KEPT, sessionId: 'closed-session', sessionName: 'Previous release', workspaceName: 'Release', cwd: project
    }
    ctx = await launchAppWithWorkspaces([{ id: WORKSPACE, name: 'Release', path: project, sessions: [
        { id: CACHE, name: 'Image cache', cliSessionId: conversation(1), cliToolName: 'claude', cliCommand: mockAgent(path.join(home, 'bin/cache'), cache) },
        { id: DOCS, name: 'Release notes', cliSessionId: conversation(2), cliToolName: 'claude', cliCommand: mockAgent(path.join(home, 'bin/docs'), docs) }
    ] }], {
        env: { CLAUDE_CONFIG_DIR: claude, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim'), CLIMANAGER_TEST_MAC_NAME: 'Test Mac' },
        settings: { showHomeWorkspace: false, showSessionStatus: false, previewSessionTabs: false, portMonitorEnabled: false },
        config: thread ? { sessionRelations: [{ from: CACHE, to: DOCS, kind: 'opened', at: Date.parse(anchor) + 1000, anchor: { turnTs: anchor } }] } : {},
        userDataFiles: { 'starred-messages.json': JSON.stringify({ version: 1, stars: [kept] }) }
    })
    await resize(ctx.app, 1200, 780)
    await chooseSidebarView(ctx.page, 'list')
    return ctx.page
}

async function capture(page: Page): Promise<void> {
    if (!SHOTS || !ctx) return
    fs.mkdirSync(SHOTS, { recursive: true })
    for (const width of [1200, 900]) {
        await resize(ctx.app, width, 780)
        await page.waitForFunction((expected) => innerWidth === expected, width)
        await expect(page.getByTestId('draft-handoff-notice')).toBeHidden({ timeout: 8000 })
        await page.screenshot({ path: path.join(SHOTS, `${LABEL}-${width}.png`), animations: 'disabled' })
    }
    await resize(ctx.app, 1200, 780)
}

test('T1894 the selected star follows the viewed session, the active pane, and the kept dialog', async () => {
    test.setTimeout(60_000)
    const page = await launch()
    await showChat(page, DOCS)
    await showChat(page, CACHE)
    await starOf(page, CACHED).click()
    await starOf(page, VERIFIED).click()
    await page.getByTestId('sidebar-starred-toggle').click()
    await expect(rows(page)).toHaveCount(3)
    await rows(page).filter({ hasText: CACHED }).click()
    await expect(selected(page)).toHaveCount(1)
    await expect(selected(page)).toContainText(CACHED)
    await rows(page).filter({ hasText: VERIFIED }).click()
    await expect(selected(page)).toHaveCount(1)
    await expect(selected(page)).toContainText(VERIFIED)

    await tabs(page, DOCS).click()
    await expect(page.locator(`[data-testid="chat-view"][data-session-id="${DOCS}"]:visible`)).toBeVisible()
    await page.mouse.move(550, 130)
    await capture(page)
    await expect(selected(page)).toHaveCount(0, { timeout: 2500 })

    await tabs(page, CACHE).click({ button: 'right' })
    await page.locator('[data-tab-menu-item="side-by-side"]').click()
    await expect(page.locator('[data-pane-header]')).toHaveCount(2)
    await pane(page, CACHE).click()
    await expect(selected(page)).toHaveCount(1)
    await expect(selected(page)).toContainText(VERIFIED)
    await pane(page, DOCS).click()
    await expect(selected(page)).toHaveCount(0)

    const closed = rows(page).filter({ hasText: KEPT })
    await closed.click()
    const kept = page.getByTestId('star-window')
    await expect(kept.getByTestId('star-window-text')).toHaveText(KEPT)
    await expect(closed).toHaveAttribute('aria-current', 'true')
    await page.keyboard.press('Escape')
    await expect(kept).toHaveCount(0)
    await expect(selected(page)).toHaveCount(0)
})

test('T1894 a thread stops being current when its panel closes', async () => {
    test.setTimeout(45_000)
    const page = await launch(true)
    await showChat(page, CACHE)
    await page.getByTestId('all-sessions-threads').click()
    const row = page.getByTestId('sidebar-thread-row')
    await row.getByTestId('sidebar-thread-quote').click()
    const panel = page.getByTestId('chat-thread-panel')
    await expect(panel).toBeVisible()
    await expect(row).toHaveAttribute('aria-current', 'true')
    await panel.getByTestId('chat-thread-panel-close').click()
    await expect(panel).toHaveCount(0)
    await expect(row).not.toHaveAttribute('aria-current', 'true', { timeout: 2500 })
})
