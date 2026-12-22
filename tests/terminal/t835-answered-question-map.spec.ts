import { test, expect, Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, writeToTerminal, setMainWindowSeen, LaunchResult, REPO_ROOT } from './helpers'

/**
 * T835 — fb-1222 a594e663: a question answered on screen left the Map pill yellow («Claude needs your permission»)
 * while Claude worked on. Here a Claude-like mock is working when the hook event of its last question stands.
 * T835_SHOTS=<dir> · T835_LABEL.
 */

const AGENT = 's-int'
const HOME = 's-home'
const SHOTS = process.env.T835_SHOTS ?? ''
const LABEL = process.env.T835_LABEL ?? 'after'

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
    await page.screenshot({ path: path.join(SHOTS, `${name}-${LABEL}.png`) })
}

test('T835 a question that was answered leaves no yellow while Claude works on', async () => {
    const workspace = tempDir('t835-ws-')
    const home = tempDir('t835-home-')
    const spool = path.join(home, 'events')
    const transcript = path.join(tempDir('t835-tr-'), 'turns.jsonl')
    const agent = `node ${path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')} --transcript ${transcript} --work-ms 600000`
    ctx = await launchAppWithWorkspaces([{
        id: 'w-t835', name: 'Standup', path: workspace,
        sessions: [{ id: HOME, name: 'Home', cwd: home }, { id: AGENT, name: 'Standup lead', initialCommand: agent, cliToolName: 'claude' }]
    }], { settings: { showSessionStatus: true }, env: { CLIMANAGER_HOME: home } })
    const { page } = ctx
    await setMainWindowSeen(ctx, true)
    const row = (id: string) => page.locator(`[data-session-item="${id}"]`).first()
    await row(AGENT).click()
    await expect.poll(() => screenText(page, AGENT), { timeout: 20_000 }).toContain('❯')
    fs.mkdirSync(spool, { recursive: true })
    const hook = (name: string, payload: Record<string, unknown>): void =>
        fs.writeFileSync(path.join(spool, `ev-t835-${name}`), JSON.stringify({ climanager: { source: 'claude-hook' }, payload: { session_id: 'not-a-known-id', cwd: workspace, ...payload } }))
    const awaiting = (): Promise<boolean | null> => page.evaluate(async (id) => {
        const snapshot = await (window as unknown as { api: { getAgentStatusSnapshot(): Promise<{ terminalId: string; awaitingInput: boolean }[]> } }).api.getAgentStatusSnapshot()
        return snapshot.find((entry) => entry.terminalId === id)?.awaitingInput ?? null
    }, AGENT)

    // the question's hook event, then the turn goes on: Claude Code calls nothing for the answer
    hook('ask', { hook_event_name: 'Notification', message: 'Claude needs your permission' })
    await expect.poll(awaiting, { timeout: 15_000 }).toBe(true)
    await writeToTerminal(page, AGENT, 'go\r')
    await page.waitForTimeout(5000)
    await row(HOME).click()
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('climanager:open-app-page-tab', { detail: { id: 'app:map', title: 'Map' } })))
    const pill = page.locator(`[data-map-node="${AGENT}"]`)
    await pill.waitFor({ timeout: 15_000 })
    await page.waitForTimeout(1500)
    await pill.hover()
    await page.waitForTimeout(700)
    await shot(page, 'a594e663-map')
    expect.soft(await pill.getAttribute('data-map-state')).toBe('working')
    await expect.soft(page.locator(`[data-session-item="${AGENT}"] [data-session-status]`)).toHaveAttribute('data-session-status', 'working')
})
