import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, resizeMainWindow, waitForBufferText, writeToTerminal } from './helpers'

/**
 * T323 — fb-1205 ddb24d92 「언제 마지막 활동? 작업인지 없음」: an Antigravity session beside the Map said only
 * «Antigravity» under its answer, where a Claude turn says «Took 16s · done 8:31».
 *
 * (a) The agy answer's foot says when its last answer started: «last answer <time>» — agy records no end time and no
 *     length (T320), so no «Took» and not «done».
 * (b) The panel's status line says when the session last printed, «Idle · 1m ago» — a shell's panel too.
 *
 * The agy is scripts/mock-cli/agy-mock.cjs as `agy` on a PATH with no real one (T178's sandbox), its ledger seeded.
 * Fails on the code before this change. `T323_SHOTS=<dir>` leaves `<T323_LABEL>-agy-panel.png` and
 * `-shell-panel.png` at 1280; `T323_BEFORE=1` (on the build before) takes only those.
 */

const SHOTS = process.env.T323_SHOTS
const LABEL = process.env.T323_LABEL ?? 'after'
const BEFORE_ONLY = process.env.T323_BEFORE === '1'

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/agy-mock.cjs')
const CONVERSATION = '00000000-0000-4000-8000-000000032301'
const HOME = 't323-home'
const AGY = 't323-agy'
const SHELL = 't323-shell'
/** the ledger's last answer started then (its last planner response's created_at) */
const ANSWERED_AT = '2026-12-05T00:31:07Z'

let ctx: LaunchResult | null = null
let root: string | null = null
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    if (root) fs.rmSync(root, { recursive: true, force: true })
    root = null
})

const pill = (page: Page, id: string) => page.locator(`[data-map-page] [data-map-node="${id}"]`)
const peek = (page: Page, id: string) => page.locator(`[data-session-peek="${id}"]`)

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(500)
    await page.screenshot({ path: path.join(SHOTS, `${LABEL}-${name}.png`) })
}

function seedLedger(agyHome: string): void {
    const file = path.join(agyHome, 'brain', CONVERSATION, '.system_generated', 'logs', 'transcript_full.jsonl')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const rows = [
        { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-05T00:30:51Z', content: '<USER_REQUEST>\nList the files here\n</USER_REQUEST>' },
        { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-05T00:30:51Z', model: 'gemini-3.8-flash-low', content: '', tool_calls: [{ name: 'run_command', args: { CommandLine: 'ls -la' } }] },
        { step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: '2026-12-05T00:31:05Z', content: 'Created At: 2026-12-05T09:31:05+09:00\nCompleted At: 2026-12-05T09:31:06+09:00\ntotal 0\nnotes.txt' },
        { step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: ANSWERED_AT, model: 'gemini-3.8-flash-low', content: 'There is one file, notes.txt.' }
    ]
    fs.writeFileSync(file, rows.map((row) => JSON.stringify(row)).join('\n') + '\n')
}

test('T323 the side panel says when an Antigravity turn was done, and when the session last printed', async () => {
    test.setTimeout(150_000)
    root = fs.mkdtempSync(path.join(os.tmpdir(), 't323-'))
    const home = path.join(root, 'home')
    const bin = path.join(root, 'bin')
    const project = path.join(root, 'project')
    const agyHome = path.join(root, 'agy-data')
    for (const dir of [home, bin, project, agyHome]) fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(home, '.zshrc'), `export PATH=${JSON.stringify(bin)}:$PATH\n`)
    fs.writeFileSync(path.join(bin, 'agy'), `#!${process.execPath}\nrequire(${JSON.stringify(MOCK)})\n`, { mode: 0o755 })
    seedLedger(agyHome)
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w-t323', name: 'T323 project', path: project, sessions: [
            { id: HOME, name: 'T323 home' },
            { id: AGY, name: 'T323 agy', cliSessionId: CONVERSATION, cliToolName: 'agy', cliCommand: 'agy --model gemini-3.8-flash-low' },
            { id: SHELL, name: 'T323 shell' }
        ] }],
        {
            settings: { showSessionStatus: false, showHomeWorkspace: false },
            env: {
                HOME: home,
                ZDOTDIR: home,
                PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
                SHELL: '/bin/zsh',
                ANTIGRAVITY_APP_DATA_DIR: agyHome,
                AGY_MOCK_ID: CONVERSATION,
                CLIMANAGER_AGY_SYNC_MS: '300',
                CLIMANAGER_HOME: path.join(root, 'clim')
            }
        }
    )
    const { app, page } = ctx
    await resizeMainWindow(app, 1280, 800)
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(1280)
    await waitForBufferText(page, AGY, 'Antigravity CLI (mock)', 30_000)
    await writeToTerminal(page, SHELL, 'echo T323-SHELL-$((40+2))\r')
    await waitForBufferText(page, SHELL, 'T323-SHELL-42', 10_000)
    await page.locator(`[data-session-item="${HOME}"]`).first().click()

    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="map"]').click()
    await expect(page.locator('[data-map-page]')).toHaveAttribute('data-active', 'true')

    // --- (a) the agy answer's foot -----------------------------------------------------------------------------------
    await pill(page, AGY).click()
    await expect(peek(page, AGY)).toBeVisible()
    const panelChat = peek(page, AGY).getByTestId('chat-view')
    await expect(panelChat).toBeVisible({ timeout: 15_000 })
    await expect(panelChat.getByText('There is one file, notes.txt.')).toBeVisible({ timeout: 15_000 })
    await shot(page, 'agy-panel')
    if (!BEFORE_ONLY) {
        const foot = panelChat.getByTestId('chat-turn-foot').last()
        await expect(foot.getByTestId('chat-turn-agent')).toHaveText('Antigravity')
        const done = foot.getByTestId('chat-turn-done')
        await expect(done).toBeVisible()
        // the chat's own clock words for that time (ChatTurn clockTime): today's time, or month/day then the time
        const expected = await page.evaluate((iso) => {
            const date = new Date(iso)
            const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
            return new Date().toDateString() === date.toDateString() ? time : `${date.toLocaleDateString([], { month: 'numeric', day: 'numeric' })} ${time}`
        }, ANSWERED_AT)
        // agy records when its last answer started, not when it ended: the foot says so (#295 review 4)
        await expect(done).toHaveText(`last answer ${expected}`)
        await expect(done).not.toContainText('Took')
        const full = await page.evaluate((iso) => new Date(iso).toLocaleString(), ANSWERED_AT)
        expect(await done.getAttribute('title')).toBe(`${full} — when the last answer started (the agent records no end time)`)

        // --- (b) the panel's status line: when it last printed ------------------------------------------------------
        const activity = peek(page, AGY).locator(`header [data-session-peek-activity="${AGY}"]`)
        await expect(activity).toHaveText(/^· (just now|\d+m ago)$/)
        expect(await activity.getAttribute('title')).toMatch(/^Last output /)
        const status = peek(page, AGY).locator('.chat-thread-panel-status')
        await expect(status).toContainText(/Idle\s*· (just now|\d+m ago)/)
    }
    await page.keyboard.press('Escape')

    // --- (b) a shell's panel too: it has no turn foot to say when ----------------------------------------------------
    await pill(page, SHELL).click()
    await expect(peek(page, SHELL)).toBeVisible()
    await expect(page.locator(`[data-session-peek-tail="${SHELL}"]`)).toContainText('T323-SHELL-42', { timeout: 10_000 })
    await shot(page, 'shell-panel')
    if (BEFORE_ONLY) return
    await expect(peek(page, SHELL).locator(`header [data-session-peek-activity="${SHELL}"]`)).toHaveText(/^· (just now|\d+m ago)$/)
})
