import { test, expect, Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, resizeMainWindow, termText, waitForBufferText, writeToTerminal } from './helpers'

/**
 * T274 — fb-1203 cd60f1da 「눌렀을때 이동하는게 아니라 옆에 쓰레드 혹은 모달로」: a Board card click opens that session
 * beside the Board, in the thread panel's card, instead of leaving the Board.
 *
 * An agent session's panel is its Chat: its box takes no focus; Esc and ✕ close the panel and give the focus back to the
 * card; a message sent from it reaches the agent once; Esc in its box while the agent works closes the panel and stops
 * nothing (#262 review 2); the session on screen in Chat and in the panel share one draft (#262 review 1).
 * A shell's panel is its last lines, masked, no terminal (a terminal there
 * would resize the hidden pty — Terminal Rendering Invariant 2). «Go to session» goes there and the panel does not come
 * back with the Board; Enter on a card goes straight there as before.
 *
 * Fails on the code before this change: a click leaves for the session, there is no `[data-session-peek]`.
 * `T274_SHOTS=<dir>` leaves 1280 captures (`<T274_LABEL>-board-panel.png`, `-shell-panel.png`); `T274_BEFORE=1` (with
 * T274_SHOTS, on the build before) takes what a card click shows there and stops.
 */

const SHOTS = process.env.T274_SHOTS
const LABEL = process.env.T274_LABEL ?? 'after'
const BEFORE_ONLY = process.env.T274_BEFORE === '1'

const HOME = 't274-home'
const AGENT = 't274-agent'
const SHELL = 't274-shell'
const CLAUDE_ID = '00000000-0000-4000-8000-00000000f274'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const FIXTURES = path.join(__dirname, 'fixtures/transcripts')
const claudeProjectSlug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')

let ctx: LaunchResult | null = null
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
})

const board = (page: Page) => page.locator('[data-board-page]')
const card = (page: Page, id: string) => page.locator(`[data-board-card="${id}"]`)
const peek = (page: Page, id?: string) => page.locator(id ? `[data-session-peek="${id}"]` : '[data-session-peek]')

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(500)
    await page.screenshot({ path: path.join(SHOTS, `${LABEL}-${name}.png`) })
}

async function openBoard(page: Page): Promise<void> {
    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="board"]').click()
    await expect(board(page)).toHaveAttribute('data-active', 'true')
    await expect(page.locator('[data-board-loading]')).toHaveCount(0, { timeout: 15_000 })
}

async function launch(): Promise<{ app: LaunchResult['app']; page: Page }> {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t274-'))
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const transcript = path.join(claudeDir, 'projects', claudeProjectSlug(project), `${CLAUDE_ID}.jsonl`)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.copyFileSync(path.join(FIXTURES, 'claude/tools.jsonl'), transcript)
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w-t274', name: 'T274 board', path: project, sessions: [
            { id: HOME, name: 'T274 home' },
            { id: AGENT, name: 'T274 agent', cliSessionId: CLAUDE_ID, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript} --work-ms 5000` },
            { id: SHELL, name: 'T274 shell' }
        ] }],
        {
            settings: { showBots: false, showSessionStatus: false },
            env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim') }
        }
    )
    const { app, page } = ctx
    await resizeMainWindow(app, 1280, 800)
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(1280)
    await waitForBufferText(page, AGENT, 'Claude Code (mock)', 20_000)
    // a line the shell's panel must show
    await writeToTerminal(page, SHELL, 'echo T274-TAIL-$((40+2))\r')
    await waitForBufferText(page, SHELL, 'T274-TAIL-42', 10_000)
    // a secret-shaped line: the panel shows it masked (built by the shell — no key in this file)
    await writeToTerminal(page, SHELL, 'echo T274-KEY sk-$(printf %024d 7)\r')
    await waitForBufferText(page, SHELL, 'T274-KEY sk-0000', 10_000)
    await page.locator(`[data-session-item="${HOME}"]`).first().click()

    return { app, page }
}

test('T274 a Board card opens its session beside the Board (fb-1203 cd60f1da)', async () => {
    test.setTimeout(150_000)
    const { page } = await launch()
    await openBoard(page)
    await card(page, AGENT).click()
    if (BEFORE_ONLY) {
        await shot(page, 'board-panel')
        return
    }

    // the panel, beside the Board — the Board stays in front
    await expect(peek(page, AGENT)).toBeVisible()
    await expect(board(page)).toHaveAttribute('data-active', 'true')
    const panelChat = peek(page, AGENT).getByTestId('chat-view')
    await expect(panelChat).toBeVisible({ timeout: 15_000 })
    await expect(peek(page, AGENT).getByTestId('chat-thread-open-session')).toBeVisible()
    const box = await peek(page, AGENT).boundingBox()
    expect(box!.x).toBeGreaterThan(640)
    expect(box!.x + box!.width).toBeLessThanOrEqual(1280)
    // the panel takes the focus, not its message box: no key typed by habit lands in the agent
    const composer = peek(page, AGENT).getByTestId('chat-composer')
    await expect(composer).toBeVisible()
    await expect(composer).not.toBeFocused()
    await shot(page, 'board-panel')

    // Esc closes the panel; the focus goes back to the card it came from (Enter goes on from there)
    await page.keyboard.press('Escape')
    await expect(peek(page)).toHaveCount(0)
    await expect(board(page)).toHaveAttribute('data-active', 'true')
    await expect(card(page, AGENT)).toBeFocused()

    // sending from the panel reaches the agent, once
    await card(page, AGENT).click()
    await composer.fill('hello from the panel')
    await composer.press('Enter')
    await waitForBufferText(page, AGENT, 'ANSWER[1]: hello from the panel', 10_000)
    await page.waitForTimeout(800)
    expect((await termText(page, AGENT)).match(/ANSWER\[\d+\]/g)).toEqual(['ANSWER[1]'])
    await expect(board(page)).toHaveAttribute('data-active', 'true')
    // ✕ closes it too, the focus back on the card
    await peek(page, AGENT).getByTestId('chat-thread-panel-close').click()
    await expect(peek(page)).toHaveCount(0)
    await expect(card(page, AGENT)).toBeFocused()

    // a shell: its last lines, no terminal in the panel
    await card(page, SHELL).click()
    await expect(peek(page, SHELL)).toBeVisible()
    await expect(page.locator(`[data-session-peek-tail="${SHELL}"]`)).toContainText('T274-TAIL-42', { timeout: 8000 })
    await expect(peek(page, SHELL).locator('.xterm')).toHaveCount(0)
    await expect(peek(page, SHELL).getByTestId('chat-view')).toHaveCount(0)
    await expect(page.locator(`[data-session-peek-tail="${SHELL}"]`)).toContainText('T274-KEY [REDACTED]')
    await expect(page.locator(`[data-session-peek-tail="${SHELL}"]`)).not.toContainText('sk-0000')
    await shot(page, 'shell-panel')

    // «Go to session»: there, the Board behind; back on the Board the panel is closed
    await peek(page, SHELL).getByTestId('chat-thread-open-session').click()
    await expect(board(page)).not.toHaveAttribute('data-active', 'true')
    await expect(page.locator(`[data-session-tab="${SHELL}"]`)).toHaveAttribute('data-active', 'true')
    await page.locator('[data-page-tab="app:board"]').click()
    await expect(board(page)).toHaveAttribute('data-active', 'true')
    await expect(peek(page)).toHaveCount(0)

    // Enter on a card goes straight to the session, as before
    await card(page, AGENT).focus()
    await page.keyboard.press('Enter')
    await expect(board(page)).not.toHaveAttribute('data-active', 'true')
    await expect(page.locator(`[data-session-tab="${AGENT}"]`)).toHaveAttribute('data-active', 'true')
    await expect(peek(page)).toHaveCount(0)
})

test('T274 Esc in the panel while the agent works closes the panel, stops nothing (#262 review 2)', async () => {
    test.setTimeout(150_000)
    const { page } = await launch()
    await openBoard(page)
    await card(page, AGENT).click()
    const composer = peek(page, AGENT).getByTestId('chat-composer')
    await composer.fill('work for a while')
    await composer.press('Enter')
    await waitForBufferText(page, AGENT, 'ANSWER[1]: work for a while', 10_000)
    // working, the focus in the panel's box: Esc closes the panel — Stop is the panel's button only (the session's own
    // Chat still stops on Esc)
    await expect(peek(page, AGENT).getByTestId('chat-stop')).toBeVisible({ timeout: 5000 })
    await expect(composer).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(peek(page)).toHaveCount(0)
    await page.waitForTimeout(1000)
    expect(await termText(page, AGENT)).not.toContain('INTERRUPTED')
    await expect(board(page)).toHaveAttribute('data-active', 'true')
})

test('T274 the session on screen in Chat and in the panel: one draft (#262 review 1)', async () => {
    test.setTimeout(150_000)
    const { app, page } = await launch()
    // the agent on screen in Chat, something typed in its box
    await page.locator(`[data-session-item="${AGENT}"]`).first().click()
    await page.getByTestId('view-toggle-chat').click()
    const mainComposer = page.locator('[data-testid="chat-view"]:not([data-thread-embedded]) [data-testid="chat-composer"]')
    await expect(mainComposer).toBeVisible({ timeout: 15_000 })
    await mainComposer.fill('one draft for both')
    // the same session in the panel: the same draft; sent from there, the main box is empty too — before, it kept the
    // text and Enter there sent it a second time
    await openBoard(page)
    await card(page, AGENT).click()
    const composer = peek(page, AGENT).getByTestId('chat-composer')
    await expect(composer).toHaveValue('one draft for both')
    await composer.press('Enter')
    await waitForBufferText(page, AGENT, 'ANSWER[1]: one draft for both', 10_000)
    await expect(composer).toHaveValue('')
    await peek(page, AGENT).getByTestId('chat-thread-open-session').click()
    await expect(board(page)).not.toHaveAttribute('data-active', 'true')
    await expect(mainComposer).toHaveValue('')

    // The hidden main box hears the panel's keys but opens no menu of its own and searches nothing: before, its old
    // caret read the panel's `@` as a file search and asked main at every key (#262 review 2, N1). The `@` search is
    // the one that runs per key (`/` loads its list once per box, for colouring too); the panel's own asks once.
    await mainComposer.fill('hello')
    await page.locator('[data-page-tab="app:board"]').click()
    await expect(board(page)).toHaveAttribute('data-active', 'true')
    await card(page, AGENT).click()
    await expect(composer).toHaveValue('hello')
    await app.evaluate(({ ipcMain }) => {
        const g = globalThis as unknown as { __t274Searches: number }
        g.__t274Searches = 0
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
        const original = handlers.get('search-files')!
        handlers.set('search-files', (...args: unknown[]) => {
            g.__t274Searches += 1
            return original(...args)
        })
    })
    await composer.fill('@t274')
    await expect(peek(page, AGENT).getByTestId('chat-complete')).toBeVisible()
    await page.waitForTimeout(800)
    await expect(page.locator('[data-testid="chat-view"]:not([data-thread-embedded]) [data-testid="chat-complete"]')).toHaveCount(0)
    expect(await app.evaluate(() => (globalThis as unknown as { __t274Searches: number }).__t274Searches)).toBe(1)
})
