import { test, expect, Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, writeToTerminal, resizeMainWindow, termText, LaunchResult, REPO_ROOT } from './helpers'

/**
 * T252 — the Board's nits from the agent visualisation review (r3-pr5, ③), in the real app:
 * - a chief's sessions that opened nothing (a lead with no workers yet, a worker straight under the chief) are cards in
 *   one 「Under <chief>」 group beside 「Not in a tree」, not lanes of a header and no card;
 * - until main's status reader answers, the Board says Loading… instead of every card reading idle (the first answer
 *   is held 2s here);
 * - with Settings › Sidebar 「Show Session Tabs」 off, a Board sent behind the sessions still has its tab, alone in the
 *   row: back to it and closed from there.
 *
 * - board-lead-role-1204: the same leaf lead marked role lead (0015) has its own lane — its head, then 「No sessions
 *   yet」 — and only the worker stays in 「Under 총괄」 (fails before that change: the lead is a card in the group).
 *
 * Fails on the code before this change: the leaf leads are empty lanes, there is no `data-board-loading`, and with
 * tabs off there is no tab row at all.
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

async function launch(settings: Record<string, unknown> = {}, soloRole?: string): Promise<LaunchResult> {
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
                { id: SOLO, name: 'contest 팀장 (no workers yet)', ...(soloRole ? { role: soloRole } : {}) },
                { id: DIRECT, name: 'talk-agent-viz', initialCommand: AGENT },
                { id: LOOSE, name: 'scratch' }
            ]
        }],
        {
            settings: { showHomeWorkspace: false, showSessionStatus: false, ...settings },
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

    test("a chief's sessions that opened nothing are cards beside 「Not in a tree」; Loading until the first status", async () => {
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

        // lanes: only the lead with workers; the leaf lead and the worker under the chief as cards in one group
        const lanes = await board(page).locator('[data-board-lane]').evaluateAll(els => els.map(el => el.getAttribute('data-board-lane')))
        expect(lanes).toEqual([L1, 'direct', 'loose'])
        const group = board(page).locator(`[data-board-direct="${CHIEF}"]`)
        await expect(group.locator('[data-board-direct-name]')).toHaveText('Under 총괄')
        // most urgent first: the asking worker before the quiet lead
        await expect.poll(() => group.locator('[data-board-card]').evaluateAll(els => els.map(el => el.getAttribute('data-board-card'))), { timeout: 15_000 }).toEqual([DIRECT, SOLO])
        await expect(board(page).locator(`[data-board-lane-head="${SOLO}"]`)).toHaveCount(0)
        // no lane is a header alone
        const empty = await board(page).locator('[data-board-lane]').evaluateAll(els => els.filter(el => el.querySelectorAll('[data-board-card]').length === 0).map(el => el.getAttribute('data-board-lane')))
        expect(empty).toEqual([])
        await shot(page, 'direct-group')
    })

    test('a role-lead session that opened nothing has its own lane saying 「No sessions yet」 (board-lead-role-1204)', async () => {
        ctx = await launch({}, 'lead')
        const { page, app } = ctx
        await resizeMainWindow(app, 1280, 800)
        await page.locator(`[data-session-item="${CHIEF}"]`).first().click()
        await openBoard(page)
        await expect(board(page)).toHaveAttribute('data-active', 'true')
        await expect(board(page).locator('[data-board-loading]')).toHaveCount(0, { timeout: 10_000 })
        if (BEFORE) {
            await shot(page, 'lead-role')
            return
        }
        const lanes = await board(page).locator('[data-board-lane]').evaluateAll(els => els.map(el => el.getAttribute('data-board-lane')))
        expect(lanes).toEqual([L1, SOLO, 'direct', 'loose'])
        const solo = board(page).locator(`[data-board-lane="${SOLO}"]`)
        await expect(solo.locator(`[data-board-lane-head="${SOLO}"] [data-board-lane-name]`)).toHaveText('contest 팀장 (no workers yet)')
        await expect(solo.locator('[data-board-lane-empty]')).toHaveText('No sessions yet')
        await expect(solo.locator('[data-board-lane-counts]')).toHaveCount(0)
        await expect(solo.locator('[data-board-card]')).toHaveCount(0)
        // the lead with workers keeps its counts; the group under the chief has only the worker now
        await expect(board(page).locator(`[data-board-lane="${L1}"] [data-board-lane-empty]`)).toHaveCount(0)
        await expect(board(page).locator(`[data-board-direct="${CHIEF}"] [data-board-card]`)).toHaveCount(1)
        await expect(board(page).locator(`[data-board-direct="${CHIEF}"] [data-board-card="${DIRECT}"]`)).toHaveCount(1)
        await shot(page, 'lead-role')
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
