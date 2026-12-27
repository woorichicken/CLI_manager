import { test, expect, Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, resizeMainWindow, waitForBufferText, writeToTerminal } from './helpers'

/**
 * T465 — 「터미널이면 터미널에 맞는 화면 나와야할듯함」 (fb-1212 260eb956): a shell beside the Board or the Map looks like a
 * terminal.
 *
 * The panel's head draws a terminal, not the Chat bubble (an agent session keeps the bubble). Its body is the shell's
 * last lines with the colours the program drew — red, bold bright green, a coloured background — read from main's
 * mirror and masked there, with no «No chat for this session» note. It is text, not a terminal: no `.xterm` in the
 * panel, and opening it, resizing it with its handle and reading it for a few refreshes leave the shell's pty alone —
 * the same size and not one `resized` event (Terminal Rendering Invariant 2). The Map's panel is the same.
 * Fails on the code before this change: the head draws the bubble and the lines carry no colour.
 * `T465_SHOTS=<dir>` leaves `<T465_LABEL>-board-shell.png` and `-map-shell.png`; `T465_BEFORE=1` (with T465_SHOTS, on
 * the build before) takes them and stops.
 */

const SHOTS = process.env.T465_SHOTS
const LABEL = process.env.T465_LABEL ?? 'after'
const BEFORE_ONLY = process.env.T465_BEFORE === '1'

const HOME = 't465-home'
const AGENT = 't465-agent'
const SHELL = 't465-shell'
const CLAUDE_ID = '00000000-0000-4000-8000-00000000f465'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const FIXTURES = path.join(__dirname, 'fixtures/transcripts')
const claudeProjectSlug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')

/** xterm.js's palette as the panel draws it: red (1), bright green (10, bold green), blue (4). */
const RED = 'rgb(204, 0, 0)'
const BRIGHT_GREEN = 'rgb(138, 226, 52)'
const BLUE = 'rgb(52, 101, 164)'

let ctx: LaunchResult | null = null
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
})

const peek = (page: Page, id?: string) => page.locator(id ? `[data-session-peek="${id}"]` : '[data-session-peek]')
const tail = (page: Page) => page.locator(`[data-session-peek-tail="${SHELL}"]`)

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(3500)
    await page.screenshot({ path: path.join(SHOTS, `${LABEL}-${name}.png`) })
}

/** What main knows of the shell's pty: its size and how many resizes its event log holds. */
async function ptyState(page: Page): Promise<{ size: string; resized: number }> {
    return page.evaluate(async (id) => {
        const context = await window.api.feedbackTerminalContext(id)
        const t = context.terminal
        return { size: t?.size ? `${t.size.cols}x${t.size.rows}` : 'none', resized: (t?.events ?? []).filter(e => e.kind === 'resized').length }
    }, SHELL)
}

/** The computed style of the first span in the panel whose text contains `text`. */
async function spanStyle(page: Page, text: string): Promise<{ color: string; weight: string; background: string } | null> {
    return tail(page).evaluate((box, needle) => {
        const span = Array.from(box.querySelectorAll('span')).find(s => s.textContent?.includes(needle))
        if (!span) return null
        const style = getComputedStyle(span)
        return { color: style.color, weight: style.fontWeight, background: style.backgroundColor }
    }, text)
}

async function openMapPanel(page: Page): Promise<void> {
    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="map"]').click()
    await page.locator(`[data-map-page] [data-map-node="${SHELL}"]`).click()
    await expect(peek(page, SHELL)).toBeVisible()
}

test('T465 a shell beside the Board or the Map is drawn as a terminal (fb-1212 260eb956)', async () => {
    test.setTimeout(150_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t465-'))
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const transcript = path.join(claudeDir, 'projects', claudeProjectSlug(project), `${CLAUDE_ID}.jsonl`)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.copyFileSync(path.join(FIXTURES, 'claude/tools.jsonl'), transcript)
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w-t465', name: 'T465', path: project, sessions: [
            { id: HOME, name: 'T465 home' },
            { id: AGENT, name: 'T465 agent', cliSessionId: CLAUDE_ID, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript}` },
            { id: SHELL, name: 'T465 shell' }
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
    // colours the panel must keep, a box like a TUI draws, and a secret it must mask (built by the shell, no key here)
    await writeToTerminal(page, SHELL, "printf '\\033[31mT465-RED\\033[0m \\033[1;32mT465-BOLD\\033[0m \\033[44mT465-BG\\033[0m\\n'\r")
    await writeToTerminal(page, SHELL, "printf '\\342\\224\\214\\342\\224\\200\\342\\224\\200\\342\\224\\220\\n\\342\\224\\202T465\\342\\224\\202\\n'\r")
    await writeToTerminal(page, SHELL, 'echo T465-KEY sk-$(printf %024d 7)\r')
    await waitForBufferText(page, SHELL, 'T465-KEY sk-0000', 10_000)
    await page.locator(`[data-session-item="${HOME}"]`).first().click()
    const before = await ptyState(page)

    // Board: the shell's card opens its panel
    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="board"]').click()
    await expect(page.locator('[data-board-loading]')).toHaveCount(0, { timeout: 15_000 })
    await page.locator(`[data-board-card="${SHELL}"]`).click()
    await expect(peek(page, SHELL)).toBeVisible()
    await shot(page, 'board-shell')
    if (BEFORE_ONLY) {
        await openMapPanel(page)
        await shot(page, 'map-shell')
        return
    }

    await expect(peek(page, SHELL).locator('[data-session-peek-icon="terminal"]')).toHaveCount(1)
    await expect(peek(page, SHELL).locator('[data-session-peek-icon="chat"]')).toHaveCount(0)
    await expect(tail(page)).toContainText('T465-RED', { timeout: 8000 })
    await expect(tail(page)).not.toContainText('No chat for this session')
    expect(await spanStyle(page, 'T465-RED')).toMatchObject({ color: RED })
    expect(await spanStyle(page, 'T465-BOLD')).toMatchObject({ color: BRIGHT_GREEN, weight: '700' })
    expect(await spanStyle(page, 'T465-BG')).toMatchObject({ background: BLUE })
    // the box's lines are one under the other, as on the terminal: no wrapping inside a line
    await expect(tail(page)).toHaveCSS('white-space', 'pre')
    await expect(tail(page)).toContainText('┌──┐')
    await expect(tail(page)).toContainText('T465-KEY [REDACTED]')
    await expect(tail(page)).not.toContainText('sk-0000')
    await expect(peek(page, SHELL).locator('.xterm')).toHaveCount(0)

    // resizing the panel and a few refreshes leave the pty alone
    const handle = peek(page, SHELL).getByRole('separator')
    await handle.focus()
    for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('End')
    await page.waitForTimeout(7000)
    expect(await ptyState(page)).toEqual(before)

    // an agent session's panel keeps the bubble
    await page.locator(`[data-board-card="${AGENT}"]`).click()
    await expect(peek(page, AGENT).locator('[data-session-peek-icon="chat"]')).toHaveCount(1)
    await peek(page, AGENT).getByTestId('chat-thread-panel-close').click()

    // Map: the same panel
    await openMapPanel(page)
    await expect(peek(page, SHELL).locator('[data-session-peek-icon="terminal"]')).toHaveCount(1)
    await expect(tail(page)).toContainText('T465-RED', { timeout: 8000 })
    expect(await spanStyle(page, 'T465-RED')).toMatchObject({ color: RED })
    await shot(page, 'map-shell')
    expect(await ptyState(page)).toEqual(before)
})
