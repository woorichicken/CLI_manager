import { test, expect, type Locator, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, REPO_ROOT, resizeMainWindow, SEEN_ALL_WHATS_NEW, type LaunchResult } from './helpers'
import type { TerminalSession, TerminalTemplate, Workspace } from '../../src/shared/types'

/**
 * T570 — the New session dialog runs what the folder «+» menu runs (fb-1218 d39de899).
 *
 *  - Run lists the menu's built-in agent rows in the menu's order (main agent first, a row left out when one of the
 *    person's own templates starts the same program), then Plain Terminal, then the person's templates — the same ids,
 *    read off the open menu
 *  - the main agent and a program the shell does not have are named in the row
 *  - a session made from the Claude Code row keeps the menu's `templateId` and opens on Chat (1.52's default), as the
 *    menu's row does
 *
 * The agent is a stand-in `claude` on a temporary PATH (as T491). T570_SHOTS + T570_LABEL save the dialog with its Run
 * list drawn open, before any check (so the old build leaves its shot too).
 */

const CHAT_MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const LABEL = process.env.T570_LABEL ?? 'after'
const OPENCODE_TPL: TerminalTemplate = { id: 'tpl-t570-opencode', name: 'T570 OpenCode', icon: 'terminal', description: '', command: 'opencode --model x' }
const ECHO_TPL: TerminalTemplate = { id: 'tpl-t570-echo', name: 'T570 echo', icon: 'terminal', description: '', command: 'echo T570' }

function makeSandbox(): { root: string; home: string; claudeDir: string; bin: string; project: string } {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 't570-'))
    const home = path.join(root, 'home')
    const claudeDir = path.join(root, 'claude-config')
    const bin = path.join(root, 'bin')
    const project = path.join(root, 'my-project')
    for (const dir of [home, claudeDir, bin, project]) fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(home, '.zshrc'), `export PATH=${JSON.stringify(bin)}:$PATH\n`)
    const fake = path.join(bin, 'claude')
    fs.writeFileSync(fake, [
        `#!${process.execPath}`,
        "const fs = require('fs'), path = require('path')",
        "const at = process.argv.indexOf('--session-id')",
        "const id = at > 0 ? process.argv[at + 1] : 'no-id'",
        "const dir = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', 'fake')",
        'fs.mkdirSync(dir, { recursive: true })',
        `process.argv = [process.argv[0], ${JSON.stringify(CHAT_MOCK)}, '--transcript', path.join(dir, id + '.jsonl')]`,
        `require(${JSON.stringify(CHAT_MOCK)})`
    ].join('\n'))
    fs.chmodSync(fake, 0o755)
    return { root, home, claudeDir, bin, project }
}

const sessionsOf = (dir: string): TerminalSession[] =>
    (JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')) as { workspaces: Workspace[] }).workspaces.flatMap((w) => w.sessions)
const form = (page: Page): Locator => page.locator('[data-new-session-dialog="all-sessions"] [data-related-new-form]')
const runOptions = (page: Page): Locator => form(page).locator('[data-related-new-template] option')

let ctx: LaunchResult | null = null
let root = ''
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    if (root) fs.rmSync(root, { recursive: true, force: true })
    root = ''
})

test('T570 the New session dialog lists the + menu\'s agent rows and makes the same session', async () => {
    test.setTimeout(180_000)
    const box = makeSandbox()
    root = box.root
    ctx = await launchAppWithWorkspaces(
        [{ id: 'ws-t570', name: 'T570WS', path: box.project, sessions: [{ id: 's-t570-old', name: 'T570OLD' }] }],
        {
            customTemplates: [OPENCODE_TPL, ECHO_TPL],
            config: { onboarding: { ...SEEN_ALL_WHATS_NEW, mainAgent: 'codex' } },
            settings: { showHomeWorkspace: false, newSessionView: undefined },
            env: {
                HOME: box.home,
                CLAUDE_CONFIG_DIR: box.claudeDir,
                CODEX_HOME: path.join(box.root, 'codex-home'),
                PATH: `${box.bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
                SHELL: '/bin/zsh',
                CLIMANAGER_HOME: box.home,
                CLIMANAGER_AGENT_CLI_FAKE: 'claude=installed,codex=installed,agy=missing,opencode=installed'
            }
        }
    )
    const { app, page, userDataDir } = ctx
    await resizeMainWindow(app, 1200, 800)

    // --- the + menu's rows, as the person sees them ---------------------------------------------
    await page.getByText('T570WS', { exact: true }).first().click({ button: 'right' })
    const menuRows = page.locator('[data-builtin-template]')
    await expect(menuRows.first()).toBeVisible()
    const menuAgents = await menuRows.evaluateAll((rows) => rows.map((row) => row.getAttribute('data-builtin-template')))
    expect(menuAgents).toEqual(['codex', 'claude', 'agy'])
    await page.keyboard.press('Escape')
    await expect(menuRows).toHaveCount(0)

    // --- the dialog's Run list: the same rows, then Plain Terminal, then the person's templates -----
    await page.getByTestId('all-sessions-new-session').click()
    await expect(form(page)).toBeVisible()
    if (process.env.T570_SHOTS) {
        // the Run list drawn open (a listbox) so the shot shows every row; the native drop-down is not in a screenshot
        fs.mkdirSync(process.env.T570_SHOTS, { recursive: true })
        const run = form(page).locator('[data-related-new-template]')
        await run.evaluate((select) => (select as HTMLSelectElement).setAttribute('size', String((select as HTMLSelectElement).options.length)))
        await page.waitForTimeout(300)
        await page.screenshot({ path: path.join(process.env.T570_SHOTS, `d39de899-new-session-dialog-${LABEL}.png`) })
        await run.evaluate((select) => select.removeAttribute('size'))
    }
    const ids = await runOptions(page).evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value))
    expect(ids).toEqual(['builtin-codex', 'builtin-claude-code', 'builtin-antigravity', 'plain', OPENCODE_TPL.id, ECHO_TPL.id])
    const agents = await runOptions(page).evaluateAll((options) => options.map((option) => option.getAttribute('data-builtin-template')))
    expect(agents.slice(0, 3)).toEqual(menuAgents)
    await expect(runOptions(page).nth(0)).toHaveText('Codex — codex (main)')
    await expect(runOptions(page).nth(1)).toHaveText('Claude Code — claude')
    await expect(runOptions(page).nth(2)).toHaveText('Antigravity — agy (not installed)')
    // Plain Terminal is still what it starts with
    await expect(form(page).locator('[data-related-new-template]')).toHaveValue('plain')

    // --- a session from the Claude Code row: the menu's template id, on Chat -------------------
    await form(page).locator('[data-related-new-template]').selectOption('builtin-claude-code')
    await form(page).locator('[data-related-new-name]').fill('T570 claude')
    await form(page).locator('[data-related-new-create]').click()
    await expect(form(page)).toHaveCount(0)
    let created: TerminalSession | undefined
    await expect.poll(() => (created = sessionsOf(userDataDir).find((s) => s.name === 'T570 claude')) !== undefined, { timeout: 20_000 }).toBe(true)
    expect(created!.templateId).toBe('builtin-claude-code')
    await page.locator(`[data-session-item="${created!.id}"]`).first().click()
    await expect(page.getByTestId('view-toggle')).toHaveAttribute('data-mode', 'chat', { timeout: 60_000 })
})
