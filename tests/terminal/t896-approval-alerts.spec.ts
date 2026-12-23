import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, resizeMainWindow, setMainWindowSeen, writeToTerminal, LaunchResult, REPO_ROOT } from './helpers'

/**
 * T896 — an approval that blocks itself after two minutes, in a session nobody is looking at (12-23): one alert for each
 * dialog with Show Session Status off and no hooks, taken back when it is answered or expires, and a press on it brings
 * the session to the front without an AI mark. Test windows show no real alert: main lists them in `__approvalAlerts`.
 */

const HOME = 's-t896-home'
const AGENT = 's-t896-agent'
const MOCK = `node ${path.join(REPO_ROOT, 'tests/terminal/fixtures/timed-approval-mock.cjs')}`
const SETTLED_MS = 3500

let ctx: LaunchResult | null = null
const temps: string[] = []

test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

const visibleTerminal = (page: Page): Promise<string> => page.evaluate(() =>
    Array.from(document.querySelectorAll('[data-session-id]'))
        .filter((el) => getComputedStyle(el).visibility === 'visible')
        .map((el) => el.getAttribute('data-session-id'))
        .join(',') || 'none')

interface Alert { sessionId: string; title: string; body: string; closed: boolean }
const alerts = (): Promise<Alert[]> => ctx!.app.evaluate(() =>
    ((globalThis as { __approvalAlerts?: Alert[] }).__approvalAlerts ?? []).map(({ sessionId, title, body, closed }) => ({ sessionId, title, body, closed })))
const closedFlags = async (): Promise<boolean[]> => (await alerts()).map((alert) => alert.closed)

test('T896 each approval with a deadline is told once, taken back when it is gone, and opens its session', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 't896-'))
    temps.push(home)
    ctx = await launchAppWithWorkspaces([{
        id: 'w-t896', name: 'OPS',
        sessions: [{ id: HOME, name: 'Home' }, { id: AGENT, name: 'OPS X', initialCommand: MOCK, cliToolName: 'claude' }]
    }], { env: { CLIMANAGER_HOME: home } })
    const { app, page } = ctx
    await resizeMainWindow(app, 1280, 800)
    await setMainWindowSeen(ctx, true)
    const row = (id: string) => page.locator(`[data-session-item="${id}"]`).first()
    await row(HOME).click()

    await expect.poll(closedFlags, { timeout: 20_000 }).toEqual([false])
    const [first] = await alerts()
    expect(first).toMatchObject({ sessionId: AGENT, title: 'OPS X needs your approval' })
    expect(first.body).toMatch(/^Blocked automatically in 1:\d\d \(at .+\) unless you answer\.$/)

    // the hook of the same dialog arrives as well, and the countdown runs on
    fs.mkdirSync(path.join(home, 'events'), { recursive: true })
    const cwd = await page.evaluate((id) => window.api.getWorkspaces().then((all) => all.flatMap((w) => w.sessions).find((s) => s.id === id)?.cwd), AGENT)
    fs.writeFileSync(path.join(home, 'events', 'ev-t896'), JSON.stringify({ climanager: { source: 'claude-hook' }, payload: { hook_event_name: 'Notification', message: 'Claude needs your permission', session_id: 'unknown', cwd } }))
    await page.waitForTimeout(SETTLED_MS)
    expect(await closedFlags()).toEqual([false])

    // answered, and the next one is there at once
    await writeToTerminal(page, AGENT, '1')
    await expect.poll(closedFlags, { timeout: 8000 }).toEqual([true, false])

    // expired
    await writeToTerminal(page, AGENT, 'x')
    await expect.poll(closedFlags, { timeout: 8000 }).toEqual([true, true])

    await writeToTerminal(page, AGENT, 'o')
    await expect.poll(closedFlags, { timeout: 8000 }).toEqual([true, true, false])
    await app.evaluate(() => (globalThis as { __approvalAlerts?: { click(): void }[] }).__approvalAlerts!.at(-1)!.click())
    await expect.poll(() => visibleTerminal(page), { timeout: 8000 }).toBe(AGENT)
    await expect.poll(closedFlags, { timeout: 8000 }).toEqual([true, true, true])
    const config = JSON.parse(fs.readFileSync(path.join(ctx.userDataDir, 'config.json'), 'utf8'))
    expect(config.workspaces.flatMap((w: { sessions: unknown[] }) => w.sessions).find((s: { id: string }) => s.id === AGENT).aiControl).toBeUndefined()

    // looking at it: the next one is quiet
    await writeToTerminal(page, AGENT, '1')
    await page.waitForTimeout(SETTLED_MS)
    expect(await alerts()).toHaveLength(3)
})
