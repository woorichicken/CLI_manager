import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, resizeMainWindow, waitForBufferText } from './helpers'

/**
 * T1550 — a thread pane's message that only a terminal can show (`/config`) opens that thread's terminal, and the
 * keyboard goes with it: the picker's arrows and Enter work without a click. A guard: it held before the three ways to
 * a session's terminal became one (showSessionTerminal) as well.
 */

const PARENT = 't1550-parent'
const CLAUDE_ID = '00000000-0000-4000-8000-0000000f1550'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const claudeProjectSlug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')

let result: LaunchResult | null = null
let home = ''
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
    fs.rmSync(home, { recursive: true, force: true })
})

test('T1550 /config from a thread pane: the thread terminal is on screen and has the keyboard', async () => {
    test.setTimeout(180_000)
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1550-'))
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const transcript = path.join(claudeDir, 'projects', claudeProjectSlug(project), `${CLAUDE_ID}.jsonl`)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.copyFileSync(path.join(__dirname, 'fixtures/transcripts/claude/tools.jsonl'), transcript)
    result = await launchAppWithWorkspaces(
        [{
            id: 'w-t1550',
            name: 'T1550 project',
            path: project,
            sessions: [{ id: PARENT, name: 'T1550 Lead', cliSessionId: CLAUDE_ID, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript} --copy-transcript --work-ms 400` }]
        }],
        { env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim') } }
    )
    const { app, page, userDataDir } = result
    await resizeMainWindow(app, 1280, 800)
    await waitForBufferText(page, PARENT, 'Claude Code (mock)', 30_000)

    await page.locator(`[data-session-item="${PARENT}"]`).first().click()
    await page.getByTestId('view-toggle-chat').click()
    const view = page.locator('[data-testid="chat-view"][data-session-id]:not([data-thread-embedded]):visible')
    const reply = view.locator('[data-testid="chat-turn"][data-role="assistant"]').first()
    await expect(reply).toBeVisible({ timeout: 15_000 })
    await reply.hover()
    await reply.getByTestId('chat-fork').click()
    await expect(page.getByTestId('chat-fork-notice')).toHaveAttribute('data-state', 'forked', { timeout: 90_000 })
    const config = JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8')) as { workspaces: { sessions: { id: string; name: string }[] }[] }
    const child = config.workspaces.flatMap((w) => w.sessions).find((s) => s.name.endsWith(' · thread'))!.id
    await waitForBufferText(page, child, 'Claude Code (mock)', 30_000)

    await reply.getByTestId('chat-thread-chip').click()
    const box = page.getByTestId('chat-thread-panel').getByTestId('chat-composer')
    await expect(box).toBeEditable({ timeout: 20_000 })
    await box.fill('/config')
    // the first Enter takes the command from the list, the second sends it
    await expect(page.locator('[data-testid="chat-complete-row"]', { hasText: '/config' }).first()).toBeVisible()
    await box.press('Enter')
    await expect(box).toHaveValue('/config ')
    await box.press('Enter')

    await waitForBufferText(page, child, 'PANEL: /config', 20_000)
    await expect(page.getByTestId('chat-peek-bar')).toBeVisible()
    await expect
        .poll(() => page.evaluate(() => {
            const active = document.activeElement
            return active?.matches('.xterm-helper-textarea') ? active.closest('[data-session-id]')?.getAttribute('data-session-id') : active?.tagName
        }), { timeout: 5_000 })
        .toBe(child)
})
