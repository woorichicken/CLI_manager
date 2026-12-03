import { test, expect, Page, Locator } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, writeToTerminal, resizeMainWindow, chooseSidebarView, setMainWindowSeen, LaunchResult, REPO_ROOT } from './helpers'

/**
 * T226 — the sidebar status summary, folded-branch summary and their switches (agent visualisation ②).
 *
 * Mock agents in a Tree (T67's setup, "Show Session Status" on): two ask a question, one works, one finished while
 * another session was on screen. The summary line under the toolbar counts them (`2 waiting · 0 error · 1 done ·
 * 1 working`); a pill filters the list to that state and lets go on a second press or Esc. A folded lead with a
 * question inside says `+1 · 1 waiting`. The line stays whole at 256 · 340 · 390 with three-digit counts written
 * into the real line (no style injected). The three switches under Show Session Status turn each part off.
 *
 * Fails on the code before this change: there is no summary line and the folded row says only `+1`.
 * `T226_SHOTS=<dir>` leaves captures there (taken before the checks); `T226_BEFORE=1` only captures (old build).
 */

const SHOTS = process.env.T226_SHOTS
const LABEL = process.env.T226_LABEL ?? 'after'
const BEFORE = process.env.T226_BEFORE === '1'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/agent-mock.cjs')
const AGENT = `node ${MOCK} --box --work-ms 2500`
const LEAD = 's-lead'
const LEAD2 = 's-lead2'
const HOME = 's-home'
const ASK = 's-ask'
const ASK2 = 's-ask2'
const DONE = 's-done'
const WORK = 's-work'

let ctx: LaunchResult | null = null

test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
})

async function launch(): Promise<LaunchResult> {
    return launchAppWithWorkspaces(
        [{
            id: 'w-t226',
            name: 'T226 summary',
            sessions: [
                { id: LEAD, name: 'T226 lead' },
                { id: ASK, name: 'T226 asking', initialCommand: AGENT },
                { id: DONE, name: 'T226 finished', initialCommand: AGENT },
                { id: WORK, name: 'T226 working', initialCommand: `node ${MOCK} --box --work-ms 600000` },
                { id: LEAD2, name: 'T226 folded lead' },
                { id: ASK2, name: 'T226 asking inside', initialCommand: AGENT },
                { id: HOME, name: 'T226 home' }
            ]
        }],
        {
            settings: {
                hooks: { enabled: false, claudeCode: { enabled: true, detectRunning: true, detectReady: true, detectError: false, showInSidebar: true, autoDismissSeconds: 5 } },
                showSessionStatus: true
            },
            config: {
                sessionRelations: [
                    { from: LEAD, to: ASK, kind: 'opened', at: 1 },
                    { from: LEAD, to: DONE, kind: 'opened', at: 2 },
                    { from: LEAD, to: WORK, kind: 'opened', at: 3 },
                    { from: LEAD2, to: ASK2, kind: 'opened', at: 4 }
                ]
            }
        }
    )
}

const termText = (page: Page, id: string) => page.evaluate((sid) => (window as unknown as { __termDebug: { text: (id: string) => string } }).__termDebug.text(sid), id)
const summary = (page: Page): Locator => page.getByTestId('sidebar-status-summary')
const pill = (page: Page, state: string): Locator => summary(page).locator(`[data-status-pill="${state}"]`)
const treeRows = (page: Page) => page.locator('[data-testid="sidebar-session-tree"] [data-session-item]').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-session-item')))

async function setSidebarWidth(page: Page, width: number): Promise<void> {
    const handle = page.locator('.glass-panel .cursor-col-resize').first()
    const box = (await handle.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + 200)
    await page.mouse.down()
    await page.mouse.move(width, box.y + 200, { steps: 8 })
    await page.mouse.up()
}

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    // off the sidebar: a hovered row shows its check box and Delete and squeezes its name
    await page.mouse.move(900, 600)
    await page.waitForTimeout(500)
    await page.screenshot({ path: path.join(SHOTS, `${LABEL}-${name}.png`) })
}

async function setUp(ctx: LaunchResult): Promise<void> {
    const { page } = ctx
    await setMainWindowSeen(ctx, true)
    await chooseSidebarView(page, 'tree')
    await page.locator(`[data-session-item="${HOME}"]`).click()
    for (const id of [ASK, ASK2, DONE, WORK]) await expect.poll(() => termText(page, id), { timeout: 20_000 }).toContain('❯')
    await writeToTerminal(page, ASK, 'ASK\r')
    await writeToTerminal(page, ASK2, 'ASK\r')
    await writeToTerminal(page, WORK, 'go\r')
    await writeToTerminal(page, DONE, 'go\r')
    await expect.poll(() => termText(page, DONE), { timeout: 20_000 }).toContain('ANSWER[1]: go')
    await page.locator(`[data-tree-toggle="${LEAD2}"]`).click()
}

/**
 * The summary line with three-digit counts written into its own elements (the app's CSS untouched): whether the
 * line overflows and where its last letter ends against the line's inner right edge.
 */
async function worstCaseFit(page: Page): Promise<{ sidebar: number; scroll: number; client: number; lastRight: number; innerRight: number; numbersWhole: boolean }> {
    return summary(page).evaluate((line) => {
        line.querySelectorAll('[data-status-pill] b').forEach((b) => { b.textContent = '120' })
        const working = line.querySelector('[data-status-working]') as HTMLElement
        working.textContent = '120 working'
        const range = document.createRange()
        range.selectNodeContents(working)
        const rects = range.getClientRects()
        const lastRight = rects[rects.length - 1].right
        const box = line.getBoundingClientRect()
        const style = getComputedStyle(line)
        const sidebar = (line.closest('.glass-panel') as HTMLElement | null)?.getBoundingClientRect().width ?? 0
        // each number whole and inside its own pill (the words may give way, the numbers may not)
        const numbersWhole = Array.from(line.querySelectorAll('[data-status-pill]')).every((pill) => {
            const b = pill.querySelector('b') as HTMLElement
            return b.scrollWidth <= b.clientWidth && b.getBoundingClientRect().right <= pill.getBoundingClientRect().right + 0.5
        })
        return {
            sidebar: Math.round(sidebar),
            scroll: line.scrollWidth,
            client: line.clientWidth,
            lastRight: Math.round(lastRight * 10) / 10,
            innerRight: Math.round((box.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight)) * 10) / 10,
            numbersWhole
        }
    })
}

test.describe('T226 sidebar status summary', () => {
    test('the line counts and filters; a folded lead names its question; the line fits at 256, 340 and 390', async () => {
        ctx = await launch()
        const { page, app } = ctx
        await resizeMainWindow(app, 1280, 800)
        await setUp(ctx)
        await expect(page.locator(`[data-session-item="${ASK}"] [data-session-status]`)).toHaveAttribute('data-session-status', 'waiting', { timeout: 15_000 })
        // the old build has no done state: capture it as it is
        if (!BEFORE) await expect(page.locator(`[data-session-item="${DONE}"] [data-session-status]`)).toHaveAttribute('data-session-status', 'done', { timeout: 15_000 })
        await page.waitForTimeout(1500)
        await shot(page, 'tree-1280-256')
        await setSidebarWidth(page, 340)
        await shot(page, 'tree-1280-340')
        await setSidebarWidth(page, 256)
        await resizeMainWindow(app, 390, 800)
        await shot(page, 'tree-390')
        await resizeMainWindow(app, 1280, 800)
        if (BEFORE) {
            // the Settings tab as it was, for the review's before
            await page.locator('button[title^="Settings"]').click()
            await page.getByTestId('settings-category-sidebar').click()
            await page.getByTestId('settings-show-session-status').scrollIntoViewIfNeeded()
            await shot(page, 'settings')
            return
        }

        // the line: counts of what the list shows, a 0 dim and not pressable (main's own judgement first: a slow machine
        // settles late, and a wrong count then names the session)
        const states = () => page.evaluate(async () => {
            const message = await (window as unknown as { api: { getSessionScreenStatuses: () => Promise<{ changes: Array<{ sessionId: string; state: string; question?: string | null }> }> } }).api.getSessionScreenStatuses()
            return Object.fromEntries(message.changes.map((c) => [c.sessionId, c.state + (c.question ? `: ${c.question}` : '')]))
        })
        await expect.poll(states, { timeout: 20_000 }).toMatchObject({ [ASK]: expect.stringMatching(/^waiting/), [ASK2]: expect.stringMatching(/^waiting/), [DONE]: 'done', [WORK]: 'working' })
        await expect(pill(page, 'waiting'), JSON.stringify(await states())).toHaveAttribute('data-count', '2', { timeout: 10_000 })
        await expect(pill(page, 'done')).toHaveAttribute('data-count', '1')
        await expect(pill(page, 'error')).toHaveAttribute('data-count', '0')
        await expect(pill(page, 'error')).toBeDisabled()
        await expect(summary(page).locator('[data-status-working]')).toHaveText('1 working')
        await expect(pill(page, 'waiting')).toHaveAttribute('aria-label', '2 waiting')
        await expect(pill(page, 'waiting')).toHaveText(/^2\s*waiting$/)

        // the folded lead says what waits inside it, amber
        const folded = page.locator(`[data-tree-hidden-count="${LEAD2}"]`)
        await expect(folded).toHaveText('+1 · 1 waiting')
        await expect(folded).toHaveAttribute('data-tree-waiting', '1')
        await expect(folded).toHaveClass(/text-amber-300/)

        // filter: waiting only → press again → all; waiting → Esc → all
        const total = (await treeRows(page)).length
        await pill(page, 'waiting').click()
        await expect(pill(page, 'waiting')).toHaveAttribute('aria-pressed', 'true')
        await expect(summary(page)).toHaveAttribute('data-filter', 'waiting')
        await expect.poll(async () => (await treeRows(page)).sort()).toEqual([ASK, ASK2].sort())
        await pill(page, 'waiting').click()
        await expect(summary(page)).not.toHaveAttribute('data-filter', /./)
        await expect.poll(async () => (await treeRows(page)).length).toBe(total)
        await pill(page, 'waiting').click()
        await expect.poll(async () => (await treeRows(page)).length).toBe(2)
        await page.keyboard.press('Escape')
        await expect.poll(async () => (await treeRows(page)).length).toBe(total)
        await expect(pill(page, 'waiting')).toHaveAttribute('aria-pressed', 'false')

        // done only: opening the one finished session takes it out of the filter (it has been seen) — and with none
        // left the filter lets go by itself, rather than an empty list with only «Clear filter» (r3-pr5 ②)
        await pill(page, 'done').click()
        await expect.poll(async () => await treeRows(page)).toEqual([DONE])
        await page.locator(`[data-session-item="${DONE}"]`).click()
        await expect(summary(page)).not.toHaveAttribute('data-filter', 'done', { timeout: 10_000 })
        await expect(page.getByTestId('all-sessions-filter-empty')).toHaveCount(0)
        await expect.poll(async () => (await treeRows(page)).length).toBe(total)

        // the worst case written into the real line: no overflow, the last letter inside — 256, 340, 390
        const fits: Record<string, Awaited<ReturnType<typeof worstCaseFit>>> = {}
        for (const [name, width, sidebar] of [['256', 1280, 0], ['340', 1280, 340], ['390', 390, 0]] as const) {
            await resizeMainWindow(app, width, 800)
            if (sidebar) await setSidebarWidth(page, sidebar)
            await page.locator(`[data-session-item="${HOME}"]`).click()
            await expect(summary(page)).toBeVisible()
            fits[name] = await worstCaseFit(page)
            if (sidebar) await setSidebarWidth(page, 256)
        }
        if (SHOTS) fs.writeFileSync(path.join(SHOTS, `${LABEL}-fit.json`), JSON.stringify(fits, null, 2))
        for (const [name, fit] of Object.entries(fits)) {
            expect(fit.scroll, `${name}: ${JSON.stringify(fit)}`).toBeLessThanOrEqual(fit.client)
            expect(fit.lastRight, `${name}: ${JSON.stringify(fit)}`).toBeLessThanOrEqual(fit.innerRight + 0.5)
            expect(fit.numbersWhole, `${name}: ${JSON.stringify(fit)}`).toBe(true)
        }
        expect(fits['256'].sidebar).toBeLessThan(270)
        expect(fits['340'].sidebar).toBeGreaterThan(320)
    })

    test('the three switches under Show Session Status turn each part off, and are dim while the dots are off', async () => {
        test.skip(BEFORE, 'capture-only run')
        ctx = await launch()
        const { page, app } = ctx
        await resizeMainWindow(app, 1280, 800)
        await setUp(ctx)
        await expect(pill(page, 'done')).toHaveAttribute('data-count', '1', { timeout: 15_000 })

        const option = (key: string) => page.locator(`[data-status-option="${key}"]`)
        const openSidebarSettings = async () => {
            await page.locator('button[title^="Settings"]').click()
            await page.getByTestId('settings-category-sidebar').click()
        }
        const save = () => page.getByRole('button', { name: 'Save', exact: true }).click()

        await openSidebarSettings()
        await expect(page.getByTestId('settings-session-status-options')).not.toHaveAttribute('data-dimmed', 'true')
        for (const key of ['markUnseenDone', 'statusSummary', 'summarizeCollapsedBranches']) await expect(option(key)).toHaveAttribute('aria-pressed', 'true')
        await page.getByTestId('settings-show-session-status').scrollIntoViewIfNeeded()
        await shot(page, 'settings')
        // unseen-done off: the green dot and the done pill go; main still holds the mark
        await option('markUnseenDone').click()
        await save()
        await expect(page.locator(`[data-session-item="${DONE}"] [data-session-status]`)).toHaveCount(0, { timeout: 10_000 })
        await expect(pill(page, 'done')).toHaveCount(0)
        await expect(pill(page, 'waiting')).toBeVisible()
        await openSidebarSettings()
        await option('markUnseenDone').click()
        await save()
        await expect(page.locator(`[data-session-item="${DONE}"] [data-session-status]`)).toHaveAttribute('data-session-status', 'done', { timeout: 10_000 })

        // summary and folded summary off
        await openSidebarSettings()
        await option('statusSummary').click()
        await option('summarizeCollapsedBranches').click()
        await save()
        await expect(summary(page)).toHaveCount(0, { timeout: 10_000 })
        await expect(page.locator(`[data-tree-hidden-count="${LEAD2}"]`)).toHaveText('+1')

        // dots off: the three are dim (and still there for the settings search)
        await openSidebarSettings()
        await page.getByTestId('settings-show-session-status').click()
        await expect(page.getByTestId('settings-session-status-options')).toHaveAttribute('data-dimmed', 'true')
        await expect(option('statusSummary')).toBeVisible()
    })
})
