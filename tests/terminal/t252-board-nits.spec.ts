import { test, expect, Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, writeToTerminal, resizeMainWindow, termText, LaunchResult, REPO_ROOT } from './helpers'

/**
 * T252 — the Board's nits from the agent visualisation review (r3-pr5, ③), in the real app:
 * - a chief is one row; opened, a session that opened nothing stands beside the leads under it;
 * - until main's status reader answers, the Board says Loading… instead of every card reading idle (the first answer
 *   is held 2s here);
 * - with Settings › Sidebar 「Show Session Tabs」 off, a Board sent behind the sessions still has its tab, alone in the
 *   row: back to it and closed from there.
 *
 * `T252_SHOTS=<dir>` leaves captures (`<T252_LABEL>-<name>.png`).
 */

const SHOTS = process.env.T252_SHOTS
const LABEL = process.env.T252_LABEL ?? 'after'
/** `T252_BEFORE=1`: the old build's captures only (`CLIMANAGER_TEST_APP_ROOT=<old checkout>`), no checks. */
const BEFORE = process.env.T252_BEFORE === '1'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/agent-mock.cjs')
const AGENT = `node ${MOCK} --box --work-ms 2500`

const CHIEF = 'k-chief'
const L1 = 'k-lead-1'
const W1 = 'k-w1'
const SOLO = 'k-lead-solo'
const DIRECT = 'k-direct'
const LOOSE = 'k-loose'

let ctx: LaunchResult | null = null

test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
})

async function launch(settings: Record<string, unknown> = {}): Promise<LaunchResult> {
    return launchAppWithWorkspaces(
        [{
            id: 'w-t252',
            name: 'T252 board',
            // a plain folder: the repository root would import its git worktrees as more workspaces
            path: fs.mkdtempSync(path.join(os.tmpdir(), 't252-board-')),
            sessions: [
                { id: CHIEF, name: '총괄' },
                { id: L1, name: 'fb-1201 팀장' },
                { id: W1, name: 'fb-1201 · worker' },
                { id: SOLO, name: 'contest 팀장 (no workers yet)' },
                { id: DIRECT, name: 'talk-agent-viz', initialCommand: AGENT },
                { id: LOOSE, name: 'scratch' }
            ]
        }],
        {
            workView: 'list',
            settings: { showBots: false, showHomeWorkspace: false, showSessionStatus: false, ...settings },
            config: {
                sessionRelations: [
                    { from: CHIEF, to: L1, kind: 'opened', at: 1 },
                    { from: CHIEF, to: SOLO, kind: 'opened', at: 2 },
                    { from: CHIEF, to: DIRECT, kind: 'opened', at: 3 },
                    { from: L1, to: W1, kind: 'opened', at: 4 }
                ]
            }
        }
    )
}

const board = (page: Page) => page.locator('[data-board-page]')

async function openBoard(page: Page): Promise<void> {
    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="board"]').click()
}

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(SHOTS, `${LABEL}-${name}.png`) })
}

test.describe('T252 board nits (③)', () => {
    test.setTimeout(90_000)

    test("a chief is one row that opens to everyone under it; Loading until the first status", async () => {
        ctx = await launch()
        const { page, app } = ctx
        await resizeMainWindow(app, 1280, 800)
        await page.locator(`[data-session-item="${CHIEF}"]`).first().click()
        await expect.poll(() => termText(page, DIRECT), { timeout: 20_000 }).toContain('❯')
        await writeToTerminal(page, DIRECT, 'ASK\r')

        // main's first status answer is held 2s: the Board says so instead of drawing everyone idle
        await app.evaluate(({ BrowserWindow }) => {
            for (const win of BrowserWindow.getAllWindows()) {
                const original = win.webContents.send.bind(win.webContents)
                win.webContents.send = (channel: string, ...args: unknown[]) => {
                    if (channel === 'session-screen-status') {
                        setTimeout(() => original(channel, ...args), 2000)
                        return
                    }
                    return original(channel, ...args)
                }
            }
        })
        await openBoard(page)
        await expect(board(page)).toHaveAttribute('data-active', 'true')
        if (BEFORE) {
            await shot(page, 'loading')
            await page.waitForTimeout(4000)
            await shot(page, 'direct-group')
            return
        }
        await expect(board(page).locator('[data-board-loading]')).toBeVisible()
        await expect(board(page).locator('[data-board-card]')).toHaveCount(0)
        await shot(page, 'loading')
        await expect(board(page).locator('[data-board-loading]')).toHaveCount(0, { timeout: 10_000 })

        // one row for the chief, the loose sessions apart; the question under it is on top
        await expect(board(page).locator('[data-work-lead]')).toHaveCount(1)
        await expect(board(page).locator(`[data-work-section="loose"] [data-board-card="${LOOSE}"]`)).toHaveCount(1)
        await expect(board(page).locator(`[data-work-question="${DIRECT}"]`)).toBeVisible({ timeout: 15_000 })
        // opened: everyone under the chief, a session that opened nothing beside the leads
        await board(page).locator(`[data-work-lead="${CHIEF}"]`).click()
        expect(await board(page).locator('[data-work-tree-row]').evaluateAll(els => els.map(el => `${el.getAttribute('data-depth')} ${el.getAttribute('data-work-tree-row')}`)))
            .toEqual([`0 ${CHIEF}`, `1 ${L1}`, `2 ${W1}`, `1 ${SOLO}`, `1 ${DIRECT}`])
        await shot(page, 'direct-group')
    })

    test('with session tabs off, a Board behind the sessions keeps its tab, alone in the row', async () => {
        ctx = await launch({ showSessionTabs: false })
        const { page, app } = ctx
        await resizeMainWindow(app, 1280, 800)
        await page.locator(`[data-session-item="${CHIEF}"]`).first().click()
        // no tab row while there is no page tab
        await expect(page.locator('[data-page-tab]')).toHaveCount(0)
        await expect(page.locator('[data-session-tab]')).toHaveCount(0)

        await openBoard(page)
        await expect(board(page)).toHaveAttribute('data-active', 'true')
        const tab = page.locator('[data-page-tab="app:board"]')
        if (!BEFORE) {
            await expect(tab).toBeVisible()
            await expect(page.locator('[data-session-tab]')).toHaveCount(0)
        }

        // a session from the sidebar: the Board goes behind, its tab stays
        await page.locator(`[data-session-item="${LOOSE}"]`).first().click()
        await expect(board(page)).not.toHaveAttribute('data-active', 'true')
        if (BEFORE) return void (await shot(page, 'tabs-off-behind'))
        await expect(tab).toBeVisible()
        await shot(page, 'tabs-off-behind')
        await tab.click()
        await expect(board(page)).toHaveAttribute('data-active', 'true')

        // closed from its tab: the row goes with it
        await page.locator('[data-page-tab-close="app:board"]').click()
        await expect(board(page)).toHaveCount(0)
        await expect(page.locator('[data-page-tab]')).toHaveCount(0)
    })
})
