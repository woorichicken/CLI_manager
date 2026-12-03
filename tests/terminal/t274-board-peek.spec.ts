import { test, expect, Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, resizeMainWindow, termText, waitForBufferText, writeToTerminal } from './helpers'

/**
 * T274 — fb-1203 cd60f1da 「눌렀을때 이동하는게 아니라 옆에 쓰레드 혹은 모달로」: a Board card click opens that session
 * beside the Board, in the thread panel's card, instead of leaving the Board.
 *
 * An agent session's panel is its Chat: no focus taken (Esc on the Board closes the panel and stops nothing), a message
 * sent from it reaches the agent once, ✕ closes it. A shell's panel is its last lines, no terminal (a terminal there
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

test('T274 a Board card opens its session beside the Board (fb-1203 cd60f1da)', async () => {
    test.setTimeout(150_000)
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
            { id: AGENT, name: 'T274 agent', cliSessionId: CLAUDE_ID, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript}` },
            { id: SHELL, name: 'T274 shell' }
        ] }],
        {
            settings: { showSessionStatus: false },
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
    await page.locator(`[data-session-item="${HOME}"]`).first().click()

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
    // a mouse-opened panel takes no focus: the Esc below is the Board's, not a Stop in the panel's Chat
    const composer = peek(page, AGENT).getByTestId('chat-composer')
    await expect(composer).toBeVisible()
    await expect(composer).not.toBeFocused()
    await shot(page, 'board-panel')

    await page.keyboard.press('Escape')
    await expect(peek(page)).toHaveCount(0)
    await expect(board(page)).toHaveAttribute('data-active', 'true')
    expect(await termText(page, AGENT)).not.toContain('INTERRUPTED')

    // sending from the panel reaches the agent, once
    await card(page, AGENT).click()
    await composer.fill('hello from the panel')
    await composer.press('Enter')
    await waitForBufferText(page, AGENT, 'ANSWER[1]: hello from the panel', 10_000)
    await page.waitForTimeout(800)
    expect((await termText(page, AGENT)).match(/ANSWER\[\d+\]/g)).toEqual(['ANSWER[1]'])
    await expect(board(page)).toHaveAttribute('data-active', 'true')
    // ✕ closes it
    await peek(page, AGENT).getByTestId('chat-thread-panel-close').click()
    await expect(peek(page)).toHaveCount(0)

    // a shell: its last lines, no terminal in the panel
    await card(page, SHELL).click()
    await expect(peek(page, SHELL)).toBeVisible()
    await expect(page.locator(`[data-session-peek-tail="${SHELL}"]`)).toContainText('T274-TAIL-42', { timeout: 8000 })
    await expect(peek(page, SHELL).locator('.xterm')).toHaveCount(0)
    await expect(peek(page, SHELL).getByTestId('chat-view')).toHaveCount(0)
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
