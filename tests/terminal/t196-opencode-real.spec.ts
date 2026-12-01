import { test, expect, type Page } from '@playwright/test'
import { execFileSync } from 'child_process'
import fs from 'fs'
import { DatabaseSync } from 'node:sqlite'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, termText, waitForBufferText, writeToTerminal } from './helpers'

/**
 * T196 — the real OpenCode in the app (opt-in: REAL_OPENCODE=1; REAL_OPENCODE_MODEL=<provider/model> to pick
 * one, else OpenCode's default). It runs this Mac's `opencode` with four short prompts: found after its first
 * answer names the session, read in the Chat, sent to from the Chat, stopped (two Esc), resumed after a
 * restart. What T195's mock stands in for, checked against OpenCode itself when it changes version.
 *
 * OpenCode's store is a temporary data folder (XDG_DATA_HOME), with the sign-in file copied in (0600, removed
 * after). v2 runs its own standalone server with the selected model in temporary inline config.
 */

const REAL = process.env.REAL_OPENCODE === '1'
const MODEL = process.env.REAL_OPENCODE_MODEL
const SHOTS = process.env.T196_SHOTS

const chat = (page: Page) => page.locator(`[data-testid="chat-view"][data-session-id]:visible`)

function sessionIn(userDataDir: string, id: string): Record<string, unknown> | undefined {
    const config = JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8'))
    return (config.workspaces as Array<{ sessions: Array<Record<string, unknown>> }>).flatMap((workspace) => workspace.sessions).find((session) => session.id === id)
}

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.screenshot({ path: path.join(SHOTS, `t196-${name}.png`) })
}

test.skip(!REAL, 'opt-in: REAL_OPENCODE=1 [REAL_OPENCODE_MODEL=<provider/model>]')

let result: LaunchResult | null = null
let root: string | null = null
test.afterEach(async ({}, testInfo) => {
    // a real model can stall (a free tier's limit, a retry): what the terminal showed says which
    if (result && testInfo.status !== testInfo.expectedStatus) {
        const screen = await termText(result.page, 't196').catch((error) => String(error))
        await testInfo.attach('terminal', { body: screen.split('\n').slice(-40).join('\n'), contentType: 'text/plain' })
        console.log(`[T196] terminal at failure:\n${screen.split('\n').slice(-40).join('\n')}`)
    }
    if (result) await closeApp(result)
    result = null
    if (root) fs.rmSync(root, { recursive: true, force: true })
    root = null
})

test('T196 real opencode: found, read, sent to, stopped, resumed', async () => {
    test.setTimeout(420_000)
    const v2 = /(?:^|\bv)2\./.test(execFileSync('opencode', ['--version'], { encoding: 'utf8' }).trim())
    const model = MODEL ?? 'opencode/big-pickle'
    if (!/^[a-zA-Z0-9_./-]+$/.test(model)) throw new Error('REAL_OPENCODE_MODEL must be a provider/model id')
    const command = v2 ? 'opencode --standalone' : `opencode -m ${model}`
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't196-')))
    const project = path.join(root, 'project')
    const data = path.join(root, 'xdg-data')
    fs.mkdirSync(project, { recursive: true })
    fs.mkdirSync(path.join(data, 'opencode'), { recursive: true })
    fs.writeFileSync(path.join(project, 'notes.txt'), 'alpha\n')
    const signIn = path.join(os.homedir(), '.local', 'share', 'opencode', 'auth.json')
    const authCopy = path.join(data, 'opencode', 'auth.json')
    if (fs.existsSync(signIn)) {
        fs.copyFileSync(signIn, authCopy)
        fs.chmodSync(authCopy, 0o600)
    }
    fs.chmodSync(path.join(data, 'opencode'), 0o700)
    const database = path.join(data, 'opencode', 'opencode.db')
    const env = {
        XDG_DATA_HOME: data,
        XDG_STATE_HOME: path.join(root, 'xdg-state'),
        XDG_CONFIG_HOME: path.join(root, 'xdg-config'),
        XDG_CACHE_HOME: path.join(root, 'xdg-cache'),
        OPENCODE_DB: database,
        OPENCODE_CONFIG_CONTENT: JSON.stringify({ model, agent: { build: { model }, plan: { model } } }),
        OPENCODE_DISABLE_AUTOUPDATE: '1',
        CLIMANAGER_OPENCODE_SYNC_MS: '500'
    }
    const workspace = { id: 'w-t196', name: 'T196 real opencode', path: project }
    result = await launchAppWithWorkspaces([{ ...workspace, sessions: [{ id: 't196', name: 'T196 opencode', initialCommand: command }] }], { env })
    let { page, userDataDir } = result
    await page.getByText('T196 opencode', { exact: true }).first().click()
    await waitForBufferText(page, 't196', 'ctrl+p commands', 90_000)

    // the first answer names the session (`OC | <title>`): bound then, with its folder
    const greeting = 'Reply with exactly one word: hi'
    await writeToTerminal(page, 't196', greeting)
    await waitForBufferText(page, 't196', greeting, 10_000)
    const greetingInComposer = (screen: string): boolean => {
        const rows = screen.split('\n')
        const composer = rows.findIndex((row) => /^\s*╹▀{8,}/.test(row))
        if (composer < 0) return false
        const draftRows = []
        for (let row = composer - 1; row >= 0 && /^\s*┃/.test(rows[row]); row--) draftRows.push(rows[row])
        return draftRows.some((row) => row.includes(greeting))
    }
    await writeToTerminal(page, 't196', '\r')
    if (v2) {
        // A redraw can swallow Enter. Retry only while the original draft is still in the composer.
        for (const key of ['\r', '\x1b[13u']) {
            await page.waitForTimeout(800)
            if (!greetingInComposer(await termText(page, 't196'))) break
            await writeToTerminal(page, 't196', key)
        }
        await expect.poll(async () => greetingInComposer(await termText(page, 't196')), { timeout: 5_000 }).toBe(false)
    }
    await expect.poll(() => sessionIn(userDataDir, 't196')?.cliToolName, { timeout: 120_000 }).toBe('opencode')
    const id = sessionIn(userDataDir, 't196')?.cliSessionId as string
    expect(id).toMatch(/^ses_[A-Za-z0-9]+$/)
    expect(sessionIn(userDataDir, 't196')?.cliCommand).toBe(command)

    await page.getByTestId('view-toggle-chat').click()
    const view = chat(page)
    await expect(view.locator('[data-testid="chat-turn"][data-role="user"]').first()).toContainText('Reply with exactly one word: hi', { timeout: 30_000 })
    await expect(view.locator('[data-testid="chat-answer"]').last()).toContainText(/hi/i, { timeout: 90_000 })
    await expect(view.getByTestId('chat-model-chip')).toHaveAttribute('data-readonly', 'true')

    // sent from the Chat (its idle composer shows a grey hint: no typed text)
    const composer = view.getByTestId('chat-composer')
    await composer.fill('Reply with exactly one word: pong')
    await composer.press('Enter')
    await expect(view.locator('[data-testid="chat-answer"]', { hasText: /pong/i })).toBeVisible({ timeout: 120_000 })
    await expect(view.getByTestId('chat-working')).toHaveCount(0, { timeout: 60_000 })
    await shot(page, 'chat')

    // stopped from the Chat: OpenCode wants Esc twice
    await composer.fill('Count from 1 to 400, one number per line, nothing else.')
    await composer.press('Enter')
    await expect(view.getByTestId('chat-working')).toBeVisible({ timeout: 60_000 })
    await view.getByTestId('chat-stop').click()
    if (v2) {
        // The v2 TUI can restore the interrupted draft without printing an "interrupted" line.
        await expect.poll(() => {
            const db = new DatabaseSync(database, { readOnly: true })
            try {
                return db.prepare('SELECT idle_outcome FROM session_v2 WHERE id = ?').get(id)?.idle_outcome
            } finally {
                db.close()
            }
        }, { timeout: 30_000 }).toBe('interrupted')
    } else {
        await waitForBufferText(page, 't196', 'interrupted', 30_000)
    }
    await expect(view.getByTestId('chat-working')).toHaveCount(0, { timeout: 30_000 })

    // a restart resumes the same session with the same command
    await closeApp(result)
    result = await launchAppWithWorkspaces([{ ...workspace, sessions: [{ id: 't196', name: 'T196 opencode', cliToolName: 'opencode', cliSessionId: id, cliCommand: command }] }], { env })
    ;({ page, userDataDir } = result)
    await page.getByText('T196 opencode', { exact: true }).first().click()
    await waitForBufferText(page, 't196', 'ctrl+p commands', 90_000)
    await waitForBufferText(page, 't196', 'pong', 30_000)
    await page.getByTestId('view-toggle-chat').click()
    await expect(chat(page).locator('[data-testid="chat-answer"]', { hasText: /pong/i })).toBeVisible({ timeout: 30_000 })
    await shot(page, 'resumed')
    expect(sessionIn(userDataDir, 't196')).toMatchObject({ cliToolName: 'opencode', cliSessionId: id })
})
