import { test, expect, Page } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, writeToTerminal, resizeMainWindow, chooseSidebarView, setMainWindowSeen, termText, LaunchResult, REPO_ROOT } from './helpers'

/**
 * T251 — the sidebar's nits from the agent visualisation review (r3-pr5, ②), in the real app with mock agents
 * (T226's setup, "Show Session Status" on):
 * - a fold made while the status summary filters the Tree no longer forgets the folds of the rows it hides;
 * - picked rows a filter hides stay picked — the bar says «· 1 hidden by filter» and they come back with the rows;
 * - a folded lead says what is inside in the summary's order and colours — with two or more kinds only the numbers,
 *   `+4 · 1 · 1 · 1` (the words are in the tooltip and aria-label) — the badge inside its row at 256px and the name
 *   keeping its first letters on screen (it was «T… ded lead»; the three words once left no name at all);
 * - a short name is drawn without a gap between its front and its end («T251   home»);
 * - Settings › Sidebar's three switches under Show Session Status do not show the defaults and slide into the saved
 *   values when Settings opens (the saved settings arrive late here: the IPC answer is held 1.5s).
 *
 * Fails on the code before this change: the badge says only `+4 · 1 waiting`, the bar has no hidden count, the lead's
 * fold is gone after the filter, the switches never say `data-ready`.
 * `T251_SHOTS=<dir>` leaves captures (`<T251_LABEL>-<name>.png`).
 */

const SHOTS = process.env.T251_SHOTS
const LABEL = process.env.T251_LABEL ?? 'after'
/** `T251_BEFORE=1`: the old build's captures only (`CLIMANAGER_TEST_APP_ROOT=<old checkout>`), no checks. */
const BEFORE = process.env.T251_BEFORE === '1'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/agent-mock.cjs')
const AGENT = `node ${MOCK} --box --work-ms 2500`
const LEAD = 'n-lead'
const ASK = 'n-ask'
const DONE = 'n-done'
const WORK = 'n-work'
const ERR = 'n-err'
const LEAD2 = 'n-lead2'
const ASK2 = 'n-ask2'
const ASK3 = 'n-ask3'
const HOME = 'n-home'
const LEAD_NAME = 'T251 team lead for the embedded lead'

let ctx: LaunchResult | null = null

test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
})

async function launch(extraSettings: Record<string, unknown> = {}): Promise<LaunchResult> {
    return launchAppWithWorkspaces(
        [{
            id: 'w-t251',
            name: 'T251 sidebar',
            sessions: [
                { id: LEAD, name: LEAD_NAME },
                { id: ASK, name: 'T251 asking', initialCommand: AGENT },
                { id: DONE, name: 'T251 finished', initialCommand: AGENT },
                { id: WORK, name: 'T251 working', initialCommand: `node ${MOCK} --box --work-ms 600000` },
                { id: ERR, name: 'T251 error' },
                { id: LEAD2, name: 'T251 second lead' },
                { id: ASK2, name: 'T251 asking worker', initialCommand: AGENT },
                { id: ASK3, name: 'T251 asking helper', initialCommand: AGENT },
                { id: HOME, name: 'T251 home' }
            ]
        }],
        {
            settings: {
                hooks: { enabled: false, claudeCode: { enabled: true, detectRunning: true, detectReady: true, detectError: false, showInSidebar: true, autoDismissSeconds: 5 } },
                showSessionStatus: true,
                ...extraSettings
            },
            config: {
                sessionRelations: [
                    { from: LEAD, to: ASK, kind: 'opened', at: 1 },
                    { from: LEAD, to: DONE, kind: 'opened', at: 2 },
                    { from: LEAD, to: WORK, kind: 'opened', at: 3 },
                    { from: LEAD, to: ERR, kind: 'opened', at: 4 },
                    { from: LEAD2, to: ASK2, kind: 'opened', at: 5 },
                    { from: ASK2, to: ASK3, kind: 'opened', at: 6 }
                ]
            }
        }
    )
}

const summary = (page: Page) => page.getByTestId('sidebar-status-summary')
const pill = (page: Page, state: string) => summary(page).locator(`[data-status-pill="${state}"]`)
const treeRows = (page: Page) => page.locator('[data-testid="sidebar-session-tree"] [data-session-item]').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-session-item')))
const storedFolds = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('sidebar-session-tree-collapsed') ?? '[]') as string[])

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.mouse.move(900, 600)
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(SHOTS, `${LABEL}-${name}.png`) })
}

/** ERR has no agent: its error state is sent the way main sends one (the poller has nothing of its own for it). */
async function sendError(ctx: LaunchResult, sessionId: string): Promise<void> {
    await ctx.app.evaluate(({ BrowserWindow }, id) => {
        for (const win of BrowserWindow.getAllWindows()) {
            win.webContents.send('session-screen-status', { enabled: true, running: true, reset: false, changes: [{ sessionId: id, state: 'error', error: 'Connection dropped (ECONNRESET)' }] })
        }
    }, sessionId)
}

async function setUp(ctx: LaunchResult): Promise<void> {
    const { page } = ctx
    await setMainWindowSeen(ctx, true)
    await chooseSidebarView(page, 'tree')
    await page.locator(`[data-session-item="${HOME}"]`).click()
    for (const id of [ASK, ASK2, ASK3, DONE, WORK]) await expect.poll(() => termText(page, id), { timeout: 20_000 }).toContain('❯')
    for (const id of [ASK, ASK2, ASK3]) await writeToTerminal(page, id, 'ASK\r')
    await writeToTerminal(page, WORK, 'go\r')
    await writeToTerminal(page, DONE, 'go\r')
    await expect.poll(() => termText(page, DONE), { timeout: 20_000 }).toContain('ANSWER[1]: go')
    // each row's own dot first (a loaded machine is slow to settle), then the summary that counts them
    const states = () => page.locator('[data-session-item]').evaluateAll(rows => Object.fromEntries(rows.map(r => [r.getAttribute('data-session-item'), r.querySelector('[data-session-status]')?.getAttribute('data-session-status') ?? null])))
    await expect.poll(states, { timeout: 30_000 }).toMatchObject({ [ASK]: 'waiting', [ASK2]: 'waiting', [ASK3]: 'waiting', [DONE]: 'done', [WORK]: 'working' })
    await expect(pill(page, 'waiting'), JSON.stringify(await states())).toHaveAttribute('data-count', '3', { timeout: 15_000 })
    await expect(pill(page, 'done')).toHaveAttribute('data-count', '1', { timeout: 15_000 })
    await sendError(ctx, ERR)
    await expect(pill(page, 'error')).toHaveAttribute('data-count', '1')
}

test.describe('T251 sidebar nits (②)', () => {
    test.setTimeout(120_000)

    test('a folded lead sums up waiting · error · done; folds and picks survive the status filter', async () => {
        ctx = await launch()
        const { page, app } = ctx
        await resizeMainWindow(app, 1280, 800)
        await setUp(ctx)

        // the folded lead: what is inside, in the summary's order and colours, 0 left out
        await page.locator(`[data-tree-toggle="${LEAD}"]`).click()
        if (BEFORE) {
            await shot(page, 'folded-1280')
            for (const id of [HOME, ASK2]) {
                await page.locator(`[data-session-item="${id}"]`).hover()
                await page.locator(`[data-session-select="${id}"]`).check()
            }
            await pill(page, 'waiting').click()
            await shot(page, 'filtered-picks-1280')
            return
        }
        const badge = page.locator(`[data-tree-hidden-count="${LEAD}"]`)
        await expect(badge).toHaveText('+4 · 1 · 1 · 1')
        await expect(badge).toHaveAttribute('aria-label', '4 folded, 1 waiting, 1 error, 1 done')
        await expect(badge).toHaveAttribute('data-tree-error', '1')
        await expect(badge).toHaveAttribute('data-tree-done', '1')
        expect(await badge.locator('[data-tree-part]').evaluateAll(parts => parts.map(p => p.getAttribute('data-tree-part')))).toEqual(['waiting', 'error', 'done'])
        const colours = await badge.locator('[data-tree-part]').evaluateAll(parts => parts.map(p => getComputedStyle(p).color))
        const pillColours = await summary(page).locator('[data-status-pill]').evaluateAll(pills => pills.map(p => getComputedStyle(p).color))
        expect(colours).toEqual(pillColours)
        await shot(page, 'folded-1280')

        // at the default 256px: the badge whole inside its row, the name still starts with readable letters
        const fit = await page.locator(`[data-session-item="${LEAD}"]`).evaluate((item, id) => {
            const row = item.getBoundingClientRect()
            const count = item.querySelector(`[data-tree-hidden-count="${id}"]`) as HTMLElement
            const name = item.querySelector('[data-testid="session-name"]') as HTMLElement
            const head = name.firstElementChild as HTMLElement
            // what is on screen of the front: the box around the name clips it (overflow hidden)
            const clip = (item.querySelector('[data-testid="session-name-with-path"]') as HTMLElement).getBoundingClientRect()
            const headBox = head.getBoundingClientRect()
            const sidebar = (item.closest('.glass-panel') as HTMLElement).getBoundingClientRect().width
            const em = parseFloat(getComputedStyle(head).fontSize)
            return {
                sidebar,
                countRight: count.getBoundingClientRect().right,
                rowRight: row.right,
                countCut: count.scrollWidth > count.clientWidth,
                headWidth: Math.max(0, Math.min(headBox.right, clip.right) - Math.max(headBox.left, clip.left)),
                em
            }
        }, LEAD)
        expect(fit.sidebar).toBeLessThan(270)
        expect(fit.countCut).toBe(false)
        expect(fit.countRight).toBeLessThanOrEqual(fit.rowRight + 0.5)
        // «T…» was one letter and the ellipsis: at least about four letters now
        expect(fit.headWidth, JSON.stringify(fit)).toBeGreaterThanOrEqual(fit.em * 2)
        // a short name: the front's box is as wide as its letters (no blank before the end)
        const gap = await page.locator(`[data-session-item="${HOME}"] [data-testid="session-name"]`).evaluate((name) => {
            const head = name.firstElementChild as HTMLElement
            const range = document.createRange()
            range.selectNodeContents(head)
            return head.getBoundingClientRect().width - range.getBoundingClientRect().width
        })
        expect(gap).toBeLessThanOrEqual(1)

        // pick two rows, then filter to waiting: HOME hides but stays picked, and the bar says so
        for (const id of [HOME, ASK2]) {
            await page.locator(`[data-session-item="${id}"]`).hover()
            await page.locator(`[data-session-select="${id}"]`).check()
        }
        await expect(page.getByTestId('session-selection-count')).toHaveText('2 selected')
        await pill(page, 'waiting').click()
        await expect.poll(async () => (await treeRows(page)).sort()).toEqual([ASK, ASK2, ASK3].sort())
        await expect(page.getByTestId('session-selection-count')).toHaveText('1 selected')
        await expect(page.getByTestId('session-selection-hidden')).toHaveText('· 1 hidden by filter')
        await shot(page, 'filtered-picks-1280')

        // a fold made while filtered: ASK2 (its helper waits too) — the lead's fold, hidden now, is kept
        await page.locator(`[data-tree-toggle="${ASK2}"]`).click()
        await expect.poll(async () => (await storedFolds(page)).sort()).toEqual([ASK2, LEAD].sort())

        // the filter lets go: the lead is still folded, both picks are back
        await pill(page, 'waiting').click()
        await expect(summary(page)).not.toHaveAttribute('data-filter', 'waiting')
        await expect(page.locator(`[data-tree-hidden-count="${LEAD}"]`)).toBeVisible()
        await expect(page.locator(`[data-session-item="${ASK}"]`)).toHaveCount(0)
        await expect(page.getByTestId('session-selection-count')).toHaveText('2 selected')
        await expect(page.getByTestId('session-selection-hidden')).toHaveCount(0)
    })

    test('the switches under Show Session Status wait for the saved settings instead of sliding into them', async () => {
        test.skip(BEFORE, 'no captures here')
        // the saved settings: two of the three off. Settings has not opened yet: its first open is the one that showed
        // the defaults (it stays mounted and keeps what it read)
        ctx = await launch({ statusSummary: false, summarizeCollapsedBranches: false })
        const { page, app } = ctx
        await resizeMainWindow(app, 1280, 800)
        await expect(page.locator(`[data-session-item="${HOME}"]`)).toBeVisible()

        // Settings' read of the saved values answers 1.5s late
        await app.evaluate(({ ipcMain }) => {
            const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
            const original = handlers.get('get-settings')!
            handlers.set('get-settings', async (...args: unknown[]) => {
                await new Promise((resolve) => setTimeout(resolve, 1500))
                return original(...args)
            })
        })
        // watch the block from the moment it says it is ready: no fade, no slide, already the saved values
        await page.evaluate(() => {
            const seen: Array<Record<string, unknown>> = []
            ;(window as unknown as { __t251: typeof seen }).__t251 = seen
            new MutationObserver(() => {
                const block = document.querySelector('[data-testid="settings-session-status-options"]') as HTMLElement | null
                if (!block || block.getAttribute('data-ready') !== 'true' || seen.length > 0) return
                const switches = Array.from(block.querySelectorAll('[data-status-option]')) as HTMLElement[]
                seen.push({
                    blockTransition: getComputedStyle(block).transitionDuration,
                    switchTransitions: switches.map((s) => getComputedStyle(s).transitionDuration),
                    pressed: switches.map((s) => s.getAttribute('aria-pressed'))
                })
            }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-ready', 'class'] })
        })
        await page.locator('button[title^="Settings"]').click()
        await page.getByTestId('settings-category-sidebar').click()
        const block = page.getByTestId('settings-session-status-options')
        await expect(block).toBeAttached()
        // before the answer: kept in place, not shown
        expect(await block.getAttribute('data-ready')).toBeNull()
        expect(await block.evaluate((el) => getComputedStyle(el).visibility)).toBe('hidden')
        await expect(block).toHaveAttribute('data-ready', 'true', { timeout: 5_000 })
        const seen = await page.evaluate(() => (window as unknown as { __t251: Array<Record<string, unknown>> }).__t251)
        expect(seen[0]).toEqual({ blockTransition: '0s', switchTransitions: ['0s', '0s', '0s'], pressed: ['true', 'false', 'false'] })
        await expect(block).toBeVisible()
    })
})
