import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { REPO_ROOT, LaunchResult, closeApp, launchAppWithWorkspaces, openLoopTab, showLoopTab, waitForBufferText } from './helpers'

/**
 * T148 — Autocron «Save & run now» and Chat in the Loop tab (backlog 2026-11-16; a window until fb-1204).
 *
 * 1. A new job saved with «Save & run now» runs once (one manual run, the session answers the prompt),
 *    keeps its schedule, and the edit form has no such button. `POST /v1/crons` with `runNow: true`
 *    answers `{ cron, run }`; a non-boolean `runNow` is 400 and saves nothing.
 * 2. Chat in the Loop tab: a job's run that opened a Claude session (chat-mock) → «Talk here» →
 *    the Chat view in the Loop tab shows the conversation; a message sent there reaches the
 *    session's terminal and comes back as an answer. A run whose session is gone says so; a run in a
 *    plain shell says Chat isn't available.
 */

const AGENT_WORK_MS = 800
const TEMPLATE = {
    id: 'tpl-agent-mock',
    name: 'agent-mock',
    icon: 'terminal',
    description: 'Test agent',
    command: `node ${path.join(REPO_ROOT, 'scripts/mock-cli/agent-mock.cjs')} --work-ms ${AGENT_WORK_MS}`
}
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const FIXTURES = path.join(__dirname, 'fixtures/transcripts')
const CLAUDE_ID = '00000000-0000-4000-8000-00000000c142'
const CLAUDE_SESSION = 't148-claude'
const SHELL_SESSION = 't148-shell'
const claudeProjectSlug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')

interface Discovery { url: string; token: string }

function apiFor(home: string) {
    const discovery = JSON.parse(fs.readFileSync(path.join(home, 'control-api.json'), 'utf-8')) as Discovery
    return async <T = any>(method: string, route: string, body?: unknown): Promise<{ status: number; json: T }> => {
        const res = await fetch(discovery.url + route, {
            method,
            headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't148' },
            body: body === undefined ? undefined : JSON.stringify(body)
        })
        const text = await res.text()
        return { status: res.status, json: (text ? JSON.parse(text) : null) as T }
    }
}

async function openAutocron(ctx: LaunchResult): Promise<Page> {
    const loop = await openLoopTab(ctx.page)
    await loop.getByTestId('loop-tab-autocron').click()
    return loop
}

test.describe('T148 autocron run once and chat', () => {
    let ctx: LaunchResult | undefined
    const tempDirs: string[] = []
    const tempDir = (prefix: string) => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
        tempDirs.push(dir)
        return dir
    }

    test.afterEach(async () => {
        if (ctx) await closeApp(ctx)
        ctx = undefined
        for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
    })

    test('Save & run now runs a new job once; the API takes runNow', async () => {
        test.setTimeout(180_000)
        const home = tempDir('climanger-t148-home-')
        const jobFolder = tempDir('climanger-t148-job-')
        ctx = await launchAppWithWorkspaces([{ id: 'ws-1', name: 'T148WS', path: jobFolder, sessions: [] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            customTemplates: [TEMPLATE],
            env: { CLIMANAGER_HOME: home }
        })
        await expect.poll(() => fs.existsSync(path.join(home, 'control-api.json')), { timeout: 15_000 }).toBe(true)
        const api = apiFor(home)
        const loop = await openAutocron(ctx)

        // --- the form: Save & run now ----------------------------------------------------
        await loop.getByTestId('autocron-new').click()
        await loop.getByTestId('autocron-name').fill('T148 ui')
        await loop.getByTestId('autocron-form').locator('select').first().selectOption('template')
        await loop.getByPlaceholder('Template name').fill('agent-mock')
        await loop.getByTestId('autocron-cwd').fill(jobFolder)
        await loop.getByTestId('autocron-prompt').fill('first hello')
        await loop.getByTestId('autocron-schedule').fill('0 8 * * 0')
        await loop.getByTestId('autocron-save-run').click()

        await expect(loop.getByTestId('autocron-detail')).toContainText('T148 ui')
        await expect(loop.getByTestId('autocron-runs')).toContainText('ran', { timeout: 60_000 })
        await expect(loop.getByTestId('autocron-runs')).toContainText('manual')
        const ui = (await api('GET', '/v1/crons/T148%20ui')).json.cron
        expect(ui).toMatchObject({ createdBy: 'app', enabled: true, lastRun: { trigger: 'manual', status: 'started' } })
        expect(ui.nextRunAt).not.toBeNull()
        await expect.poll(async () => (await api('GET', `/v1/sessions/${ui.lastRun.sessionId}/output?mode=tail&lines=100`)).json.lines?.join('\n') ?? '', { timeout: 30_000 })
            .toContain('ANSWER[1]: first hello')
        // one run, not two (the effect that starts it must not fire twice)
        await loop.waitForTimeout(2000)
        expect((await api('GET', '/v1/crons/T148%20ui/runs')).json.runs).toHaveLength(1)

        // editing is Save only
        // scoped: the Loop tab shares the main window, whose session area has buttons named Edit too
        await loop.getByTestId('autocron-detail').getByRole('button', { name: 'Edit' }).click()
        await expect(loop.getByTestId('autocron-form')).toBeVisible()
        await expect(loop.getByTestId('autocron-save-run')).toHaveCount(0)
        await expect(loop.getByTestId('autocron-save')).toBeVisible()

        // --- the API: runNow ----------------------------------------------------------
        const bad = await api('POST', '/v1/crons', { name: 'T148 bad', schedule: '@daily', template: 'agent-mock', cwd: jobFolder, prompt: 'p', runNow: 'yes' })
        expect(bad.status).toBe(400)
        expect(bad.json.error.message).toContain('runNow')
        expect((await api('GET', '/v1/crons/T148%20bad')).status).toBe(404)

        const made = await api('POST', '/v1/crons', { name: 'T148 api', schedule: '@daily', template: 'agent-mock', cwd: jobFolder, prompt: 'api hello', runNow: true })
        expect(made.status).toBe(201)
        expect(made.json.run).toMatchObject({ trigger: 'manual', status: 'started' })
        expect(made.json.cron.lastRun).toMatchObject({ trigger: 'manual', status: 'started' })
        await expect.poll(async () => (await api('GET', `/v1/sessions/${made.json.run.sessionId}/output?mode=tail&lines=100`)).json.lines?.join('\n') ?? '', { timeout: 30_000 })
            .toContain('ANSWER[1]: api hello')
        expect(ctx.pageErrors).toEqual([])
    })

    test('talks to a run session from the Loop tab', async () => {
        test.setTimeout(180_000)
        const home = tempDir('climanger-t148-chat-')
        const project = path.join(home, 'project')
        fs.mkdirSync(project)
        const claudeDir = path.join(home, 'claude')
        const transcript = path.join(claudeDir, 'projects', claudeProjectSlug(project), `${CLAUDE_ID}.jsonl`)
        fs.mkdirSync(path.dirname(transcript), { recursive: true })
        fs.copyFileSync(path.join(FIXTURES, 'claude/tools.jsonl'), transcript)

        const now = Date.now()
        const job = {
            id: 'job-chat', name: 'T148 chat', enabled: true, schedule: '0 8 * * 0', mode: 'new', template: 'chat', cwd: project,
            prompt: 'p', missed: { policy: 'once', withinMinutes: 360 }, createdAt: now - 3600_000, updatedAt: now - 3600_000, createdBy: 'app'
        }
        const run = (id: string, minutesAgo: number, sessionId: string) => ({
            id, cronId: 'job-chat', plannedAt: now - minutesAgo * 60_000, at: now - minutesAgo * 60_000, trigger: 'manual', status: 'started', missedCount: 0, sessionId
        })
        ctx = await launchAppWithWorkspaces(
            [{
                id: 'ws-chat', name: 'T148 project', path: project,
                sessions: [
                    { id: CLAUDE_SESSION, name: 'T148 Claude', cliSessionId: CLAUDE_ID, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript} --work-ms 400 --continue` },
                    { id: SHELL_SESSION, name: 'T148 Shell' }
                ]
            }],
            {
                env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim') },
                config: {
                    autocrons: [job],
                    // newest first, as the store keeps them. The newest run's session is closed, so Chat
                    // opens on the next one that is still open — the Claude run
                    autocronRuns: [run('run-gone', 2, 't148-gone'), run('run-claude', 5, CLAUDE_SESSION), run('run-shell', 10, SHELL_SESSION)],
                    autocronCheckedAt: { 'job-chat': now }
                }
            }
        )
        await waitForBufferText(ctx.page, CLAUDE_SESSION, 'Claude Code (mock)', 20_000)
        const loop = await openAutocron(ctx)
        await expect(loop.getByTestId('autocron-detail')).toContainText('T148 chat')
        await expect(loop.getByTestId('autocron-talk-here')).toHaveCount(3)

        // the Chat tab opens on the newest run whose session is still open (not the closed newest one)
        await loop.getByTestId('autocron-view-chat').click()
        const chat = loop.getByTestId('autocron-chat')
        await expect(chat).toHaveAttribute('data-session-id', CLAUDE_SESSION)
        await expect(loop.getByTestId('autocron-chat-name')).toHaveText('T148 Claude')
        await expect(chat.locator('[data-testid="chat-turn"]').first()).toBeVisible({ timeout: 15_000 })

        // sent here → typed into the session's terminal → answered here
        const composer = chat.getByTestId('chat-composer')
        await composer.fill('hello from the loop tab')
        await composer.press('Enter')
        await waitForBufferText(ctx.page, CLAUDE_SESSION, 'ANSWER[1]: hello from the loop tab', 15_000)
        await expect(chat.locator('[data-testid="chat-answer"]', { hasText: 'Echo: hello from the loop tab' })).toBeVisible({ timeout: 15_000 })
        expect(fs.readFileSync(transcript, 'utf8')).toContain('hello from the loop tab')
        // the detail fits the tab: a long job line once widened the column past the page, and focusing the Chat
        // scrolled the whole Loop tab sideways (fb-1204 — the window was wide enough to hide it)
        const fit = await loop.evaluate(() => {
            const page = document.querySelector('[data-loop-page]')!.getBoundingClientRect()
            const detail = document.querySelector('[data-testid="autocron-detail"]')!.getBoundingClientRect()
            const scrolled = Array.from(document.querySelectorAll<HTMLElement>('[data-loop-page], [data-loop-page] *')).filter((el) => el.scrollLeft > 0 && !el.closest('.chat-view')).length
            return { overRight: Math.round(detail.right - page.right), scrolled }
        })
        expect(fit.overRight).toBeLessThanOrEqual(1)
        expect(fit.scrolled).toBe(0)
        // Esc in the Chat is the Chat's (an agent's Stop) — never «leave the Loop tab» (fb-1204, usePageTabEscape)
        await composer.focus()
        await loop.keyboard.press('Escape')
        await expect(loop.locator('[data-loop-page]')).toHaveAttribute('data-active', 'true')

        // «Go to session» (it was «Open in main window»): the session comes in front, the Loop tab goes behind it
        // (fb-1204 6a5d4ff2 — the Loop Dashboard is a tab of the main window now)
        await chat.getByTestId('autocron-chat-open-main').click()
        const main = ctx.page
        await expect(main.getByTestId('view-toggle')).toBeVisible({ timeout: 10_000 })
        await expect(main.locator('[data-loop-page]')).not.toHaveAttribute('data-active', 'true')
        // a command only the terminal shows, sent from the Loop tab's Chat while that session is on Chat:
        // the session comes in front on its terminal with «Back to Chat»
        await main.getByTestId('view-toggle-chat').click()
        await expect(main.getByTestId('view-toggle')).toHaveAttribute('data-mode', 'chat')
        await showLoopTab(main)
        await expect(chat).toHaveAttribute('data-session-id', CLAUDE_SESSION)
        await composer.fill('/conf')
        await expect(chat.locator('[data-testid="chat-complete-row"]', { hasText: '/config' }).first()).toBeVisible()
        await composer.press('Enter')
        await expect(composer).toHaveValue('/config ')
        await composer.press('Enter')
        await waitForBufferText(main, CLAUDE_SESSION, 'PANEL: /config', 15_000)
        await expect(main.getByTestId('view-toggle')).toHaveAttribute('data-mode', 'terminal', { timeout: 10_000 })
        await expect(main.getByTestId('chat-peek-bar')).toContainText('/config')
        await expect(main.locator('[data-loop-page]')).not.toHaveAttribute('data-active', 'true')
        // the picker's arrows and Enter go to that terminal without a click
        await expect.poll(() => main.evaluate((id) => {
            const el = document.activeElement
            return !!el && el.classList.contains('xterm-helper-textarea')
                && el.closest('[data-session-id]')?.getAttribute('data-session-id') === id
        }, CLAUDE_SESSION), { timeout: 5_000 }).toBe(true)

        // a closed session (pinned with «Talk here» it still says so) and a plain shell
        await showLoopTab(main)
        await loop.getByTestId('autocron-view-details').click()
        await loop.getByTestId('autocron-talk-here').nth(0).click()
        await expect(loop.getByTestId('autocron-chat-notice')).toContainText('This session was closed')
        await loop.getByTestId('autocron-view-details').click()
        await loop.getByTestId('autocron-talk-here').nth(2).click()
        await expect(loop.getByTestId('autocron-chat-notice')).toContainText("Chat isn't available")

        const shots = process.env.T148_SHOTS
        if (shots) {
            fs.mkdirSync(shots, { recursive: true })
            await loop.getByTestId('autocron-view-details').click()
            await loop.getByTestId('autocron-talk-here').nth(1).click()
            await loop.waitForTimeout(500)
            await loop.screenshot({ path: path.join(shots, 'loop-chat-1280.png') })
            // the find button (#287) in the memo's place — this Chat has no memo beside it
            await loop.getByTestId('autocron-chat').getByTestId('chat-find-open').click()
            await loop.waitForTimeout(300)
            await loop.screenshot({ path: path.join(shots, 'loop-chat-find-1280.png') })
            await ctx.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 700))
            await loop.waitForTimeout(800)
            await loop.screenshot({ path: path.join(shots, 'loop-chat-find-900.png') })
        }
        expect(ctx.pageErrors).toEqual([])
    })
})
