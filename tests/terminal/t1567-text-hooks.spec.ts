import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { claudeProjectSlug } from '../../src/main/TranscriptReader'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow, waitForBufferText, type LaunchResult } from './helpers'
import { textHookCommand, textHookHeading } from '../../src/shared/textHooks'

/**
 * T1567 — text hooks (decision 0040) in the app, with a home of its own: the person's `~/.claude` is never touched.
 *
 * A hook made in Settings › Hooks with a file picked from the @ menu → the entries stand in that home's settings.json,
 * and the command they hold, run in a session's own terminal, prints the words there (a session it is not for: nothing).
 * An agent's hook over the API → its row, without reopening → Undo. Esc leaves the form, not Settings. The bot's screen
 * shows it. Off → the settings file holds none of ours. In Chat: a folded row after the compaction.
 *
 * Fails before it: no Hooks tab. T1567_SHOTS=<folder> saves <screen>-<label>.png; T1567_BEFORE=1 only takes the
 * pictures an older build can show (CLIMANAGER_TEST_APP_ROOT).
 */

const SHOTS = process.env.T1567_SHOTS ?? ''
const LABEL = process.env.T1567_LABEL ?? 'after'
const BEFORE = process.env.T1567_BEFORE === '1'
const CHAT_ID = '15670000-0000-4000-8000-000000000001'

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(300)
    await page.screenshot({ path: path.join(SHOTS, `${name}-${LABEL}.png`) })
}

test('T1567 a hook made in Settings reaches the sessions it is for; an agent sets hooks too', async () => {
    test.setTimeout(120_000)
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clim-t1567-')))
    const home = path.join(root, 'home')
    const manager = path.join(root, 'manager')
    const claude = path.join(home, '.claude')
    const settingsPath = path.join(claude, 'settings.json')
    const project = path.join(root, 'project')
    for (const folder of [claude, project, path.join(home, 'notes')]) fs.mkdirSync(folder, { recursive: true })
    const theirs = { hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'echo theirs' }] }] } }
    fs.writeFileSync(settingsPath, JSON.stringify(theirs))
    fs.writeFileSync(path.join(home, 'notes/ask-table.md'), 'MERGE-WITHOUT-ASKING\n')
    const transcript = path.join(claude, 'projects', claudeProjectSlug(project), `${CHAT_ID}.jsonl`)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    const link = { isSidechain: false, userType: 'external', cwd: project, sessionId: CHAT_ID, version: '2.1.358' }
    const records = [
        { type: 'user', message: { role: 'user', content: 'Look at 586' }, promptSource: 'user', origin: { kind: 'human' } },
        { type: 'assistant', message: { role: 'assistant', model: 'claude-opus-5-6', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Nothing to fix in 586.' }] } },
        { type: 'user', isCompactSummary: true, message: { role: 'user', content: 'Summary: looked at 586.' } },
        { type: 'attachment', attachment: { type: 'hook_success', hookName: 'SessionStart:compact', hookEvent: 'SessionStart', command: textHookCommand(`${manager}/hooks/climanager-text-hooks.sh`, 'compact'), content: `${textHookHeading('Before asking')}\nMERGE-WITHOUT-ASKING` } },
        { type: 'user', message: { role: 'user', content: 'Go on' }, promptSource: 'user', origin: { kind: 'human' } },
        { type: 'assistant', message: { role: 'assistant', model: 'claude-opus-5-6', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Merged 586. To take it back: git revert.' }] } }
    ].map((record, index) => JSON.stringify({ parentUuid: index ? `15670000-0000-4000-8000-0000000001${String(index - 1).padStart(2, '0')}` : null, ...link, uuid: `15670000-0000-4000-8000-0000000001${String(index).padStart(2, '0')}`, timestamp: new Date(Date.UTC(2026, 11, 26, 1, index)).toISOString(), ...record }))
    fs.writeFileSync(transcript, `${records.join('\n')}\n`)

    const standIn = path.join(root, 'bin/claude')
    fs.mkdirSync(path.dirname(standIn))
    fs.writeFileSync(standIn, '#!/bin/sh\necho STAND-IN\n', { mode: 0o755 })
    let ctx: LaunchResult | undefined
    try {
        ctx = await launchAppWithWorkspaces([{ id: 'w', name: 'T1567WS', path: project, sessions: [
            { id: 'lead-1', name: 'cli lead', tags: ['release'], cliSessionId: CHAT_ID, cliToolName: 'claude', cliCommand: standIn },
            { id: 'shell-1', name: 'worker' }
        ] }], {
            settings: { controlApi: { enabled: true, port: 0 }, keepSessionsAcrossRestarts: false },
            env: { HOME: home, ZDOTDIR: home, CLIMANAGER_HOME: manager, CLAUDE_CONFIG_DIR: claude, CLIMANAGER_ALLOW_HOOK_INSTALL: '1', CLIMANAGER_TEST_PTY_DAEMON: '0', CLAUDE_CODE_ENTRYPOINT: '' }
        })
        const { page, app } = ctx
        await resizeMainWindow(app, 1200, 800)
        await expect.poll(() => fs.existsSync(path.join(manager, 'control-api.json')), { timeout: 15_000 }).toBe(true)
        const { url, token } = JSON.parse(fs.readFileSync(path.join(manager, 'control-api.json'), 'utf8')) as { url: string; token: string }
        const api = async (method: string, route: string, body?: unknown) => {
            const response = await fetch(url + route, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Caller-Session': 'shell-1' }, body: body === undefined ? undefined : JSON.stringify(body) })
            return { status: response.status, json: (await response.json()) as Record<string, any> }
        }
        expect((await api('POST', '/v1/bots', { name: 'cli' })).status).toBe(201)

        await page.getByText('cli lead', { exact: true }).first().click()
        await page.getByTestId('view-toggle-chat').click()
        await expect(page.getByTestId('chat-compact')).toBeVisible()
        await shot(page, 'chat')
        if (!BEFORE) {
            const added = page.getByTestId('chat-hook')
            await expect(added).toHaveText('Added by hook: Before asking')
            await added.getByRole('button').click()
            await expect(added).toContainText('MERGE-WITHOUT-ASKING')
            await added.getByRole('button').click()
        }

        const botScreen = async (): Promise<void> => {
            await page.locator('[data-sidebar-bot="cli"] [data-sidebar-bot-row]').click({ button: 'right' })
            await page.locator('[data-sidebar-bot-menu="cli"] [data-sidebar-bot-settings]').click()
            await page.locator('[data-bot-section="webhooks"]').scrollIntoViewIfNeeded()
        }
        if (BEFORE) {
            await botScreen()
            await shot(page, 'bot')
            await page.keyboard.press('Meta+,')
            await page.getByTestId('settings-category-bots').click()
            await shot(page, 'settings')
            return
        }

        await page.keyboard.press('Meta+,')
        await page.getByTestId('settings-category-hooks').click()
        await expect(page.getByTestId('text-hooks-settings')).toContainText('No hooks yet.')
        await page.getByTestId('text-hook-new').click()
        await page.getByTestId('text-hook-name').fill('Before asking')
        await page.keyboard.press('Escape')
        await expect(page.getByTestId('text-hooks-settings'), 'Esc leaves the form, and Settings stays').toBeVisible()
        await page.getByTestId('text-hook-new').click()
        await page.getByTestId('text-hook-name').fill('Before asking')
        await expect(page.getByTestId('text-hook-save')).toBeDisabled()
        await page.getByTestId('text-hook-add-for').selectOption('bots:cli')
        await page.getByTestId('text-hook-add-for').selectOption('tags:release')
        await page.getByTestId('text-hook-text').pressSequentially('Look here before you ask.\n@~/no')
        await expect(page.getByTestId('text-hook-files-menu')).toHaveText('~/notes/')
        await page.keyboard.press('Enter')
        await expect(page.getByTestId('text-hook-files-menu')).toHaveText('~/notes/ask-table.md')
        await shot(page, 'form')
        await page.keyboard.press('Enter')
        await expect(page.getByTestId('text-hook-text')).toHaveValue('Look here before you ask.\n@~/notes/ask-table.md ')
        // the window's own Save takes the open form along, also from another tab, and stays when the form cannot be saved
        const windowSave = page.locator('[data-settings-dialog]').getByRole('button', { name: 'Save', exact: true })
        const hookName = page.getByTestId('text-hook-name')
        // fill('') selects, then presses Delete: the form's focus on its text, a frame after a file is picked, can come between
        await expect(async () => {
            await hookName.fill('')
            await expect(hookName).toHaveValue('', { timeout: 500 })
        }).toPass({ timeout: 5000 })
        await page.getByTestId('settings-category-chat').click()
        await windowSave.click()
        await expect(page.getByTestId('text-hook-problem')).toHaveText('name is required')
        await page.getByTestId('text-hook-name').fill('Before asking')
        await windowSave.click()
        await expect(page.locator('[data-settings-dialog]')).toHaveCount(0)
        await page.keyboard.press('Meta+,')
        await page.getByTestId('settings-category-hooks').click()

        const row = page.locator('[data-text-hook]').filter({ hasText: 'Before asking' })
        await expect(row.locator('[data-text-hook-rule]')).toHaveText('A session starts · After compaction → cli (bot), #release')
        await expect(row.locator('[data-text-hook-added]')).toHaveText('Not added yet · for 1 open session')
        await expect(row.locator('[data-text-hook-change]')).toHaveCount(0)
        const settings = () => JSON.parse(fs.readFileSync(settingsPath, 'utf8')) as { hooks: { SessionStart: Array<{ matcher?: string; hooks: Array<{ command: string }> }> } }
        expect(settings().hooks.SessionStart[0]).toEqual(theirs.hooks.SessionStart[0])
        const compact = settings().hooks.SessionStart.find((group) => group.matcher === 'compact')!.hooks[0].command

        // the command as Claude Code runs it, in the sessions' own terminals
        await waitForBufferText(page, 'lead-1', 'STAND-IN', 15_000)
        const run = path.join(root, 'run.sh')
        fs.writeFileSync(run, `${compact}\necho RAN-IT\n`)
        for (const id of ['lead-1', 'shell-1']) {
            await page.evaluate(([session, line]) => window.api.writeTerminal(session, line), [id, `sh ${run}\r`])
            await waitForBufferText(page, id, 'RAN-IT', 15_000)
        }
        const screen = (id: string) => page.evaluate((session) => (window as unknown as { __termDebug: { text: (id: string) => string } }).__termDebug.text(session), id)
        expect(await screen('lead-1')).toContain('MERGE-WITHOUT-ASKING')
        expect(await screen('shell-1')).not.toContain('MERGE-WITHOUT-ASKING')

        const made = await api('POST', '/v1/hooks', { name: 'Release notes', when: ['start'], for: { tags: ['release'] }, text: 'One line each.' })
        expect(made.status, JSON.stringify(made.json)).toBe(201)
        const agents = page.locator('[data-text-hook]').filter({ hasText: 'Release notes' })
        await expect(agents.locator('[data-text-hook-change]')).toContainText('Added by API · worker · just now')
        await expect(row.locator('[data-text-hook-added]')).toHaveText('Added 1× this week · last just now in cli lead · for 1 open session')
        await shot(page, 'settings')
        expect((await api('PATCH', `/v1/hooks/${(await api('GET', '/v1/hooks')).json.hooks[0].id}`, { text: 'Ask first.' })).status).toBe(200)
        await expect(row).toContainText('Changed by API · worker')
        await row.locator('[data-text-hook-undo]').click()
        await expect(row).toContainText('@ask-table.md')
        await expect(row.locator('[data-text-hook-change]')).toHaveCount(0)

        await page.getByTestId('settings-close').click()
        await botScreen()
        const shown = page.locator('[data-bot-section="hooks"] [data-bot-hook]')
        await expect(shown).toHaveCount(1)
        await expect(shown).toContainText('Before asking')
        await shot(page, 'bot')
        await page.locator('[data-bot-hooks-settings]').click()

        await row.locator('[data-text-hook-switch]').click()
        await expect.poll(() => settings().hooks.SessionStart.length).toBe(3)
        await agents.locator('[data-text-hook-remove]').click()
        await expect(agents).toHaveAttribute('data-removed', 'true')
        expect(settings()).toEqual(theirs)
    } finally {
        if (ctx) await closeApp(ctx)
        fs.rmSync(root, { recursive: true, force: true })
    }
})

test('T1567 a form left open: what an agent changed meanwhile stays, and the @ menu writes over nothing else', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clim-t1567f-')))
    const home = path.join(root, 'home')
    const manager = path.join(root, 'manager')
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true })
    fs.writeFileSync(path.join(home, 'note.md'), 'note')
    fs.mkdirSync(path.join(home, 'Project Notes'))
    fs.writeFileSync(path.join(home, 'Project Notes/plan.md'), 'plan')
    let ctx: LaunchResult | undefined
    try {
        ctx = await launchAppWithWorkspaces([{ id: 'w', name: 'T1567F', path: root, sessions: [] }], {
            noTerminals: true,
            settings: { controlApi: { enabled: true, port: 0 }, keepSessionsAcrossRestarts: false },
            env: { HOME: home, CLIMANAGER_HOME: manager, CLIMANAGER_ALLOW_HOOK_INSTALL: '1', CLIMANAGER_TEST_PTY_DAEMON: '0' }
        })
        const { page } = ctx
        await expect.poll(() => fs.existsSync(path.join(manager, 'control-api.json')), { timeout: 15_000 }).toBe(true)
        const { url, token } = JSON.parse(fs.readFileSync(path.join(manager, 'control-api.json'), 'utf8')) as { url: string; token: string }
        const api = async (method: string, route: string, body?: unknown) => (await fetch(url + route, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })).json() as Promise<Record<string, any>>
        const { hook } = await api('POST', '/v1/hooks', { name: 'Rules', when: ['start'], for: { tags: ['old'] }, text: 'old words' })

        await page.keyboard.press('Meta+,')
        await page.getByTestId('settings-category-hooks').click()
        await page.locator('[data-text-hook-open]').click()
        await api('PATCH', `/v1/hooks/${hook.id}`, { for: { roles: ['lead'] }, text: 'words of the agent' })
        await page.getByTestId('text-hook-name').fill('Rules, renamed')
        await page.getByTestId('text-hook-save').click()
        await expect(page.locator('[data-text-hook-name]')).toHaveText('Rules, renamed')
        expect((await api('GET', '/v1/hooks')).hooks[0]).toMatchObject({ name: 'Rules, renamed', target: { roles: ['lead'] }, text: 'words of the agent' })

        await page.locator('[data-text-hook-open]').click()
        const area = page.getByTestId('text-hook-text')
        await area.fill('@~/Pro')
        await expect(page.getByTestId('text-hook-files-menu')).toHaveText('~/Project Notes/')
        await area.press('Enter')
        await expect(page.getByTestId('text-hook-files-menu')).toHaveText('~/Project Notes/plan.md')
        await area.press('Enter')
        await page.getByTestId('text-hook-save').click()
        await expect(page.locator('[data-text-hook]')).toContainText('@plan.md')
        expect((await api('GET', '/v1/hooks')).hooks[0].files).toEqual([{ path: '~/Project Notes/plan.md', characters: 4 }])
        await page.locator('[data-text-hook-open]').click()
        await area.fill(' keep these words')
        await area.press('Meta+ArrowLeft')
        await area.pressSequentially('@~/no')
        const menu = page.getByTestId('text-hook-files-menu')
        await expect(menu).toHaveText('~/note.md')
        await area.press('Meta+ArrowRight')
        await expect(menu).toHaveCount(0)
        await area.press('Enter')
        await expect(area).toHaveValue('@~/no keep these words\n')
        await area.fill('@~/no')
        await expect(menu).toHaveText('~/note.md')
        await area.press('Enter')
        await expect(area).toHaveValue('@~/note.md ')

        // the other @ is asked about anew: until the answer is here, nothing of the last one can be taken
        await area.fill('@~/no\n@~/Pro')
        await expect(menu).toHaveText('~/Project Notes/')
        await ctx.app.evaluate(({ ipcMain }) => {
            ipcMain.removeHandler('suggest-text-hook-files')
            ipcMain.handle('suggest-text-hook-files', () => new Promise(() => undefined))
        })
        for (let step = 0; step < '\n@~/Pro'.length; step++) await area.press('ArrowLeft')
        await expect(menu).toHaveCount(0)

        // the second is picked, and one letter more leaves only the first: Enter takes what is there
        await ctx.app.evaluate(({ ipcMain }) => {
            let asked = 0
            ipcMain.removeHandler('suggest-text-hook-files')
            ipcMain.handle('suggest-text-hook-files', () => (asked++ === 0 ? ['~/zed-a.md', '~/zed-b.md'] : new Promise(() => undefined)))
        })
        await area.fill('@~/zed-')
        await expect(menu.getByRole('option')).toHaveCount(2)
        await area.press('ArrowDown')
        await expect(menu.getByRole('option', { selected: true })).toHaveText('~/zed-b.md')
        await area.pressSequentially('a')
        await expect(menu.getByRole('option', { selected: true })).toHaveText('~/zed-a.md')
        await area.press('Enter')
        await expect(area).toHaveValue('@~/zed-a.md ')
    } finally {
        if (ctx) await closeApp(ctx)
        fs.rmSync(root, { recursive: true, force: true })
    }
})
