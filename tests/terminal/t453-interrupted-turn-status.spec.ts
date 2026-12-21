import { test, expect, Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, writeToTerminal, setMainWindowSeen, LaunchResult, REPO_ROOT } from './helpers'

/**
 * T453 — fb-1212 20e528d0: a turn stopped with Esc stayed blue in the sidebar and the Map. Claude Code fires
 * UserPromptSubmit and no Stop when a turn is interrupted (2.1.345, T450), so the hook said `running` until the
 * next prompt. Here a Claude-like mock (chat-mock: spinner while it works, `⎿ Interrupted` and its idle box after
 * Esc) gets the hook event the installed hook would write, then Esc.
 *
 * Fails on the code before: the dot and the Map pill stay `working`.
 */

const AGENT = 's-int'
const HOME = 's-home'
const SHOTS = process.env.T453_SHOTS ?? ''
const LABEL = process.env.T453_LABEL ?? 'after'

let ctx: LaunchResult | null = null
const temps: string[] = []

test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function tempDir(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
    temps.push(dir)
    return dir
}

const screenText = (page: Page, id: string): Promise<string> =>
    page.evaluate((target) => (window as unknown as { __termDebug: { text: (id: string) => string } }).__termDebug.text(target), id)

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.screenshot({ path: path.join(SHOTS, `${LABEL}-${name}.png`) })
}

test('T453 an interrupted Claude turn leaves the sidebar dot and the Map pill idle', async () => {
    const workspace = tempDir('t453-ws-')
    const home = tempDir('t453-home-')
    const spool = path.join(home, 'events')
    const transcript = path.join(tempDir('t453-tr-'), 'turns.jsonl')
    const agent = `node ${path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')} --transcript ${transcript} --work-ms 600000`

    ctx = await launchAppWithWorkspaces(
        [{
            id: 'w-t453',
            name: 'T453 interrupt',
            path: workspace,
            sessions: [
                { id: HOME, name: 'T453 home', cwd: home },
                { id: AGENT, name: 'T453 claude', initialCommand: agent, cliToolName: 'claude' }
            ]
        }],
        { settings: { showSessionStatus: true }, env: { CLIMANAGER_HOME: home } }
    )
    const { page } = ctx
    await setMainWindowSeen(ctx, true)
    const dot = page.locator(`[data-session-item="${AGENT}"] [data-session-status]`)

    const row = (id: string) => page.locator(`[data-session-item="${id}"]`).first()
    await row(AGENT).click()
    await expect.poll(() => screenText(page, AGENT), { timeout: 20_000 }).toContain('❯')
    await writeToTerminal(page, AGENT, 'go\r')
    fs.mkdirSync(spool, { recursive: true })
    fs.writeFileSync(path.join(spool, 'ev-t453'), JSON.stringify({ climanager: { source: 'claude-hook' }, payload: { hook_event_name: 'UserPromptSubmit', session_id: 'not-a-known-id', cwd: workspace } }))
    await expect.poll(() => page.evaluate(async (id) => {
        const snapshot = await (window as unknown as { api: { getAgentStatusSnapshot(): Promise<{ terminalId: string; status: string }[]> } }).api.getAgentStatusSnapshot()
        return snapshot.find((entry) => entry.terminalId === id)?.status ?? null
    }, AGENT), { timeout: 15_000 }).toBe('running')
    await row(HOME).click()
    await expect(dot).toHaveAttribute('data-session-status', 'working', { timeout: 15_000 })
    await shot(page, 'working')

    await row(AGENT).click()
    await writeToTerminal(page, AGENT, '\x1b')
    await expect.poll(() => screenText(page, AGENT), { timeout: 10_000 }).toContain('Interrupted')
    await page.waitForTimeout(4000)
    await row(HOME).click()
    await page.waitForTimeout(2000)
    await shot(page, 'after-esc-sidebar')
    expect.soft(await dot.count() === 0 ? 'none' : await dot.getAttribute('data-session-status')).toBe('none')

    await page.evaluate(() => window.dispatchEvent(new CustomEvent('climanager:open-app-page-tab', { detail: { id: 'app:map', title: 'Map' } })))
    const pill = page.locator(`[data-map-node="${AGENT}"]`)
    await pill.waitFor({ timeout: 15_000 })
    await page.waitForTimeout(1500)
    await shot(page, 'after-esc-map')
    expect.soft(await pill.getAttribute('data-map-state')).toBe('idle')
})
