import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, writeToTerminal, chooseSidebarView, resizeMainWindow, REPO_ROOT, type LaunchResult } from './helpers'

/**
 * T979 — fb-1222 4e0e385f: with nothing saved, a session stopped on a question gets its yellow dot in the sidebar and
 * a working one its blue dot. The helpers seed `showSessionStatus: false`, so this launches with the key left out.
 * Settings shows the switch on; a saved false starts with no dot and no reader.
 *
 * Fails on origin/main: no row has data-session-status. `T979_SHOTS=<dir>` + `T979_LABEL` leave 1200×800 screens.
 */

const AGENT = `node ${path.join(REPO_ROOT, 'scripts/mock-cli/agent-mock.cjs')} --box`
const SHOTS = process.env.T979_SHOTS
const LABEL = process.env.T979_LABEL ?? 'after'

let ctx: LaunchResult | null = null
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t979-'))
fs.writeFileSync(path.join(home, '.zshrc'), '')
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
})
test.afterAll(() => fs.rmSync(home, { recursive: true, force: true }))

const launch = (showSessionStatus: boolean | undefined): Promise<LaunchResult> => launchAppWithWorkspaces([{
    id: 'w-t979',
    name: 'T979',
    sessions: [
        { id: 't979-home', name: '팀장' },
        { id: 't979-ask', name: '결제 작업', initialCommand: AGENT },
        { id: 't979-work', name: '배포 작업', initialCommand: `${AGENT} --work-ms 600000` }
    ]
}], {
    env: { HOME: home, CLIMANAGER_HOME: path.join(home, '.climanager'), CLAUDE_CONFIG_DIR: path.join(home, '.claude'), CODEX_HOME: path.join(home, '.codex') },
    settings: {
        showSessionStatus,
        showHomeWorkspace: false,
        hooks: { enabled: false, claudeCode: { enabled: true, detectRunning: true, detectReady: true, detectError: false, showInSidebar: true, autoDismissSeconds: 5 } }
    }
})

const dot = (page: Page, id: string) => page.locator(`[data-session-item="${id}"] [data-session-status]`)
const text = (page: Page, id: string): Promise<string> =>
    page.evaluate((sid) => (window as unknown as { __termDebug: { text: (id: string) => string } }).__termDebug.text(sid), id)

async function ask(page: Page): Promise<void> {
    for (const id of ['t979-ask', 't979-work']) await expect.poll(() => text(page, id), { timeout: 20_000 }).toContain('❯')
    await writeToTerminal(page, 't979-work', 'go\r')
    await writeToTerminal(page, 't979-ask', 'ASK\r')
    await expect.poll(() => text(page, 't979-ask'), { timeout: 15_000 }).toContain('proceed')
}

test('nothing saved: a question is yellow, work is blue, Settings says on', async () => {
    ctx = await launch(undefined)
    const { page } = ctx
    await resizeMainWindow(ctx.app, 1200, 800)
    await chooseSidebarView(page, 'list')
    await ask(page)
    if (SHOTS) {
        await page.waitForTimeout(2500)
        fs.mkdirSync(SHOTS, { recursive: true })
        await page.screenshot({ path: path.join(SHOTS, `4e0e385f-sidebar-dots-${LABEL}.png`) })
    }
    await expect(dot(page, 't979-ask')).toHaveAttribute('data-session-status', 'waiting', { timeout: 10_000 })
    await expect(dot(page, 't979-ask')).toHaveCSS('background-color', 'rgb(251, 191, 36)')
    await expect(dot(page, 't979-work')).toHaveAttribute('data-session-status', 'working')
    await page.locator('button[title^="Settings"]').click()
    await page.getByTestId('settings-category-sidebar').click()
    await expect(page.getByTestId('settings-show-session-status')).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByTestId('settings-session-status-options')).not.toHaveAttribute('data-dimmed', 'true')
})

test('a saved off stays off: no dot, no reader', async () => {
    ctx = await launch(false)
    const { page, app } = ctx
    await ask(page)
    await page.waitForTimeout(2500)
    await expect(page.locator('[data-session-status]')).toHaveCount(0)
    expect(await app.evaluate(() => ((globalThis as { __sessionScreenStatusTicks?: unknown[] }).__sessionScreenStatusTicks ?? []).length)).toBe(0)
})
