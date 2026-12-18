import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, resizeMainWindow, termText, waitForBufferText } from './helpers'

/**
 * T507 — found-defects «sent before the restored agent is up» (fb-1217-chat W1), in the app: a session with a saved
 * conversation is restored at start; its agent (chat-mock `--start-delay-ms`) is up but keeps its terminal in line
 * mode and draws nothing for 40 s. The Chat shows the transcript at once. A message sent then is refused as
 * «still starting»; sent again past 20 s with still no input line it is refused as unreadable («Open the Terminal») —
 * no age lets it through. It stays in the Chat box and nothing reaches the terminal; once the agent's box shows, the
 * same message goes once.
 */

const ID = 't507-claude'
const CLAUDE_ID = '00000000-0000-4000-8000-00000000f507'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const FIXTURES = path.join(__dirname, 'fixtures/transcripts')
const claudeProjectSlug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')
const SHOTS = process.env.T507_SHOTS

let result: LaunchResult | null = null
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
})

test('T507 a Chat message sent while the restored agent is still starting is refused, kept, then goes once', async () => {
    test.setTimeout(180_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t507-'))
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const starting = path.join(home, 'mock-starting')
    const transcript = path.join(claudeDir, 'projects', claudeProjectSlug(project), `${CLAUDE_ID}.jsonl`)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.copyFileSync(path.join(FIXTURES, 'claude/tools.jsonl'), transcript)
    result = await launchAppWithWorkspaces(
        [{ id: 'w-t507', name: 'T507 project', path: project, sessions: [
            { id: ID, name: 'T507 Claude', cliSessionId: CLAUDE_ID, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript} --start-delay-ms 40000` }
        ] }],
        { env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim'), CHAT_MOCK_STARTING_FILE: starting } }
    )
    const { app, page } = result
    await resizeMainWindow(app, 1280, 800)
    await page.getByText('T507 Claude', { exact: true }).first().click()
    await page.getByTestId('view-toggle-chat').click()
    const chat = page.locator('[data-testid="chat-view"][data-session-id]:visible')
    const composer = chat.getByTestId('chat-composer')
    await expect(composer).toBeVisible({ timeout: 15_000 })
    // The restored transcript can appear while the login shell still owns the foreground.
    await expect.poll(() => fs.existsSync(starting), { timeout: 15_000 }).toBe(true)
    await composer.fill('continue from where we stopped')
    await composer.press('Enter')
    const note = chat.getByTestId('chat-composer-note')
    await expect(note).toContainText('still starting', { timeout: 10_000 })
    await expect(composer).toHaveValue('continue from where we stopped')
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 't507-starting.png') })
    expect(await termText(page, ID)).not.toContain('continue from where we stopped')

    await page.waitForTimeout(21_000)
    expect(await termText(page, ID)).not.toContain('Claude Code (mock)')
    await composer.press('Enter')
    await expect(note).toContainText('Open the Terminal', { timeout: 10_000 })
    await expect(composer).toHaveValue('continue from where we stopped')
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 't507-past-20s.png') })
    expect(await termText(page, ID)).not.toContain('continue from where we stopped')

    await waitForBufferText(page, ID, 'Claude Code (mock)', 30_000)
    await page.waitForTimeout(500)
    expect(await termText(page, ID)).not.toContain('continue from where we stopped')
    await composer.press('Enter')
    await waitForBufferText(page, ID, 'ANSWER[1]: continue from where we stopped', 15_000)
    await expect(composer).toHaveValue('')
    await page.waitForTimeout(1500)
    expect(await termText(page, ID)).not.toContain('ANSWER[2]')
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 't507-sent.png') })
})
