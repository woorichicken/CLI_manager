import { test, expect, Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, writeToTerminal, resizeMainWindow, chooseSidebarView, LaunchResult, REPO_ROOT } from './helpers'

/**
 * T231 — the Work tab (`app:board`) without bots (the page with bots: T1822).
 *
 * A seeded tree like the mock's (a chief, three leads, workers, a helper, loose sessions) with mock agents for the
 * states. Settings › Sidebar 「Show Session Status」 stays OFF: the Board must get its states anyway (main runs the
 * poller for an open Board tab), the sidebar must still show no dots, and closing the tab must stop the poller.
 *
 * View ▾ › Work → opens a tab (the sidebar's view keeps its ✓), again → the same tab · the questions on top, one row
 * per lead, a lead's tree · Group: Status · the eye menu's Session ID survives a reload · a row shows its session (the
 * page goes behind) · nothing scrolls sideways at 1280 and 900 and no row spills out of the list.
 *
 * Fails on the code before this change: View ▾ has no `[data-view-tab]` row and there is no `[data-board-page]`.
 * `T231_SHOTS=<dir>` leaves 1280 and 900 captures (`<T231_LABEL>-<name>-<width>.png`).
 * `T231_BEFORE=1` (with T231_SHOTS, for the build before this change) only captures View ▾ open and the session screen.
 */

/** Rows a filter let through, without the leads kept above them. */
const PASSING = '[data-board-card]:not([data-aside] *)'
const SHOTS = process.env.T231_SHOTS
const LABEL = process.env.T231_LABEL ?? 'after'
const BEFORE_ONLY = process.env.T231_BEFORE === '1'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/agent-mock.cjs')
const AGENT = `node ${MOCK} --box --work-ms 2500`
const BUSY_AGENT = `node ${MOCK} --box --work-ms 600000`

const CHIEF = 'b-chief'
const L1 = 'b-lead-1'
const L2 = 'b-lead-2'
const L3 = 'b-lead-3'
const L4 = 'b-lead-4'
const L5 = 'b-lead-5'
const ASK1 = 'b-w13'
const ASK2 = 'b-w21'
const DONE = 'b-w11'
const BUSY1 = 'b-w12'
const BUSY2 = 'b-w31'
const HELPER = 'b-w31a'
const LOOSE = ['b-x1', 'b-x2', 'b-x3']

/** Remembered agent names (no conversation, so nothing resumes): the cards' logos and the Agent ▾ filter. */
const TOOLS: Record<string, string> = { 'b-w14': 'claude', 'b-w15': 'codex', 'b-w22': 'claude', 'b-w23': 'claude', [HELPER]: 'claude', 'b-w32': 'claude', 'b-w33': 'codex', [L1]: 'claude', [L2]: 'claude', [L3]: 'claude' }

let ctx: LaunchResult | null = null

test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
})

async function launch(): Promise<LaunchResult> {
    const s = (id: string, name: string, initialCommand?: string) => ({ id, name, ...(initialCommand ? { initialCommand } : {}), ...(TOOLS[id] ? { cliToolName: TOOLS[id] } : {}) })
    return launchAppWithWorkspaces(
        [{
            id: 'w-t231',
            name: 'T231 board',
            // a plain folder: the repository root would import its git worktrees as more workspaces
            path: fs.mkdtempSync(path.join(os.tmpdir(), 't231-board-')),
            sessions: [
                s(CHIEF, '총괄'),
                s(L1, 'fb-1201 팀장'),
                s(DONE, 'fb-1201 · 69b80649 Chat 찾기', AGENT),
                s(BUSY1, 'fb-1201 · 1b25118b Restart', BUSY_AGENT),
                s(ASK1, 'fb-1201 · 16b8be39 단축키 검색', AGENT),
                s('b-w14', 'fb-1201 · 23e5f21f Mine 클릭'),
                s('b-w15', 'fb-1201 · 검수'),
                s(L2, 'standup-1201 팀장'),
                s(ASK2, 'talk-agent-viz', AGENT),
                s('b-w22', 'standup · 메모 정리'),
                s('b-w23', 'standup · 백로그 줄'),
                s(L3, 'night-1201 팀장'),
                s(BUSY2, 'night · e2e T224', BUSY_AGENT),
                s(HELPER, 'night · T224 보조'),
                s('b-w32', 'night · 폰 Tree 폴링 측정'),
                s('b-w33', 'night · release notes'),
                s('b-w34', 'night · docs 머지'),
                s('b-w35', 'night · T219 플러그인'),
                s('b-w36', 'night · 회귀 T65'),
                s(L4, 'contest 팀장'),
                s('b-w41', 'contest · 요강 요약'),
                s(L5, 'brand 팀장'),
                s('b-w51', 'brand · 썸네일'),
                s(LOOSE[0], 'Home'),
                s(LOOSE[1], 'scratch'),
                s(LOOSE[2], 'cardnews dev 서버')
            ]
        }],
        {
            workView: 'list',
            settings: {
showBots: false,
                hooks: { enabled: false, claudeCode: { enabled: true, detectRunning: true, detectReady: true, detectError: false, showInSidebar: true, autoDismissSeconds: 5 } },
                showSessionStatus: false
            },
            config: {
                sessionRelations: [
                    ...[L1, L2, L3, L4, L5].map((to, i) => ({ from: CHIEF, to, kind: 'opened', at: 1 + i })),
                    { from: L4, to: 'b-w41', kind: 'opened', at: 50 },
                    { from: L5, to: 'b-w51', kind: 'opened', at: 51 },
                    ...[DONE, BUSY1, ASK1, 'b-w14', 'b-w15'].map((to, i) => ({ from: L1, to, kind: 'opened', at: 10 + i })),
                    ...[ASK2, 'b-w22', 'b-w23'].map((to, i) => ({ from: L2, to, kind: 'opened', at: 20 + i })),
                    ...[BUSY2, 'b-w32', 'b-w33', 'b-w34', 'b-w35', 'b-w36'].map((to, i) => ({ from: L3, to, kind: 'opened', at: 30 + i })),
                    { from: BUSY2, to: HELPER, kind: 'opened', at: 40 }
                ]
            }
        }
    )
}

const termText = (page: Page, id: string) => page.evaluate((sid) => (window as unknown as { __termDebug: { text: (id: string) => string } }).__termDebug.text(sid), id)
const ticks = (c: LaunchResult) => c.app.evaluate(() => ((globalThis as { __sessionScreenStatusTicks?: unknown[] }).__sessionScreenStatusTicks ?? []).length)
const board = (page: Page) => page.locator('[data-board-page]')
const card = (page: Page, id: string) => page.locator(`[data-board-card="${id}"]`)
const viewChip = (page: Page) => page.getByTestId('sidebar-view-menu')
const viewMenu = (page: Page) => page.getByTestId('sidebar-view-menu-list')

async function shot(c: LaunchResult, name: string, width: number): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await c.page.waitForTimeout(400)
    await c.page.screenshot({ path: path.join(SHOTS, `${LABEL}-${name}-${width}.png`) })
}

/** Agents up, then: two busy, two questions. (The finished turn runs once the Board is open — see below.) */
async function seedStates(page: Page): Promise<void> {
    for (const id of [DONE, BUSY1, ASK1, ASK2, BUSY2]) await expect.poll(() => termText(page, id), { timeout: 20_000 }).toContain('❯')
    await writeToTerminal(page, BUSY1, 'go\r')
    await writeToTerminal(page, BUSY2, 'go\r')
    await writeToTerminal(page, ASK1, 'ASK\r')
    await writeToTerminal(page, ASK2, 'ASK\r')
}

async function openBoardFromMenu(page: Page): Promise<void> {
    await viewChip(page).click()
    await viewMenu(page).locator('[data-view-tab="board"]').click()
}

/** Every row inside the list and not wider than itself; the scroller as measured. */
async function layoutFit(page: Page) {
    return page.evaluate(() => {
        const scroller = document.querySelector('[data-board-page][data-active="true"] [data-board-scroll]') as HTMLElement
        const spills: string[] = []
        const box = scroller.getBoundingClientRect()
        for (const row of Array.from(scroller.querySelectorAll('[data-board-card]')) as HTMLElement[]) {
            const r = row.getBoundingClientRect()
            if (r.left < box.left - 0.5 || r.right > box.right + 0.5 || row.scrollWidth > row.clientWidth + 1) spills.push(row.dataset.boardCard!)
        }
        // the top row: the pills and the controls never overlap (a narrow window wraps the controls)
        const a = (document.querySelector('[data-board-page][data-active="true"] [data-board-pills]') as HTMLElement).getBoundingClientRect()
        const b = (document.querySelector('[data-board-page][data-active="true"] [data-board-controls]') as HTMLElement).getBoundingClientRect()
        const barOverlap = a.right > b.left + 0.5 && a.bottom > b.top + 0.5 && b.bottom > a.top + 0.5
        return { scrollWidth: scroller.scrollWidth, clientWidth: scroller.clientWidth, spills, barOverlap }
    })
}

test.describe('T231 board tab', () => {
    test('View ▾ opens the Board as a tab; questions on top, the tree of a lead, Status, eye menu, card click, sizes, and the poller follows the tab', async () => {
        ctx = await launch()
        const { page, app } = ctx
        await chooseSidebarView(page, 'tree')
        await page.locator(`[data-session-item="${LOOSE[0]}"]`).click()
        await seedStates(page)

        // The session screen before anything is opened — the same steps on the old and the new build, so the two
        // captures compare (no chip focus ring, no menu): the 「same screen while no Board is open」 check.
        if (SHOTS) {
            for (const width of [1280, 900]) {
                await resizeMainWindow(app, width, 800)
                await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width)
                await shot(ctx, 'session', width)
            }
            await resizeMainWindow(app, 1280, 800)
        }

        if (BEFORE_ONLY) {
            // the old build: View ▾ open, at both widths
            for (const width of [1280, 900]) {
                await resizeMainWindow(app, width, 800)
                await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width)
                await viewChip(page).click()
                await expect(viewMenu(page)).toBeVisible()
                await shot(ctx, 'view-menu', width)
                await page.keyboard.press('Escape')
            }
            return
        }

        // The setting is off and no Board yet: the poller is not running.
        const before = await ticks(ctx)
        await page.waitForTimeout(2200)
        expect(await ticks(ctx)).toBe(before)

        // View ▾: the views, a divider, then the pages that open as tabs. Its tooltip names the sidebar's view.
        await viewChip(page).click()
        const boardRow = viewMenu(page).locator('[data-view-tab="board"]')
        await expect(boardRow).toBeVisible()
        await expect(viewMenu(page).locator('[data-view-tab]')).toHaveCount(4)
        await expect(boardRow).toHaveAttribute('title', 'Opens Work in a tab — the sidebar stays on Tree')
        if (SHOTS) {
            await page.keyboard.press('Escape')
            for (const width of [1280, 900]) {
                await resizeMainWindow(app, width, 800)
                await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width)
                await viewChip(page).click()
                await expect(boardRow).toBeVisible()
                await shot(ctx, 'view-menu', width)
                if (width === 900) break
                await page.keyboard.press('Escape')
            }
        }
        await resizeMainWindow(app, 1280, 800)
        await boardRow.click()
        await expect(viewMenu(page)).toHaveCount(0)
        await expect(page.locator('[data-page-tab="app:board"]')).toHaveAttribute('data-active', 'true')
        await expect(board(page)).toHaveAttribute('data-active', 'true')
        // the sidebar stays on Tree with its ✓
        await expect(viewChip(page)).toHaveAttribute('data-view', 'tree')
        await expect(page.getByTestId('sidebar-session-tree')).toBeVisible()

        // A turn that ends while the Board covers the sessions is 「done, not seen」. (A turn that ended while the poller
        // was off is never seen ending — UnseenDone's rule, so this one runs now.)
        await writeToTerminal(page, DONE, 'go\r')
        await expect.poll(() => termText(page, DONE), { timeout: 20_000 }).toContain('ANSWER[1]: go')

        // Lead: the questions of every session on top, then the turn that ended unseen, the chief's row, the loose ones.
        // No bot here: no Bots | Everything switch.
        await expect(board(page)).toHaveAttribute('data-work-shown', 'all')
        await expect(page.locator('[data-work-scope]')).toHaveCount(0)
        const inOrder = (selector: string, name: string) => page.locator(selector).evaluateAll((els, attribute) => els.map(el => el.getAttribute(attribute)), name)
        await expect.poll(async () => (await inOrder('[data-work-question]', 'data-work-question')).sort(), { timeout: 15_000 }).toEqual([ASK1, ASK2].sort())
        await expect.poll(() => inOrder('[data-work-turn]', 'data-work-turn'), { timeout: 15_000 }).toEqual([DONE])
        expect(await inOrder('[data-work-lead]', 'data-work-lead')).toEqual([CHIEF])
        expect(await inOrder('[data-work-section]', 'data-work-section')).toEqual(['waiting', 'your-turn', 'leads', 'loose'])
        for (const id of LOOSE) await expect(page.locator(`[data-work-section="loose"] [data-board-card="${id}"]`)).toHaveCount(1)
        await expect(page.locator(`[data-work-lead="${CHIEF}"] [data-work-members]`)).toHaveAttribute('data-work-members', '22')
        // the pills count the whole page
        await expect(page.locator('[data-board-pill="waiting"]')).toHaveText('Waiting 2')
        await expect(page.locator('[data-board-pill="done"]')).toHaveText('Not seen 1')
        // the seeded 26 and the home workspace's session — the sidebar's sessions, no more
        await expect(page.locator('[data-board-total]')).toHaveText('27')
        for (const id of [ASK1, ASK2]) await expect(page.locator(`[data-work-question="${id}"]`)).toBeInViewport()

        // The chief opened: a big tree starts folded; a branch opens to its sessions with their states
        await page.locator(`[data-work-lead="${CHIEF}"]`).click()
        await expect(board(page)).toHaveAttribute('data-work-shown', 'tree')
        expect(await inOrder('[data-work-tree-row]', 'data-work-tree-row')).toEqual([CHIEF, L1, L2, L3, L4, L5])
        await page.locator(`[data-work-tree-fold="${L1}"]`).click()
        await page.locator(`[data-work-tree-fold="${L3}"]`).click()
        await page.locator(`[data-work-tree-fold="${BUSY2}"]`).click()
        await expect(card(page, ASK1)).toHaveAttribute('data-state', 'waiting')
        await expect(card(page, DONE)).toHaveAttribute('data-state', 'done')
        await expect(card(page, BUSY1)).toHaveAttribute('data-state', 'working')
        await expect(card(page, ASK1).locator('[data-board-card-line]')).toHaveAttribute('data-board-card-line', 'question')
        await expect(page.locator(`[data-work-tree-row="${HELPER}"]`)).toHaveAttribute('data-depth', '3')
        await page.locator('[data-work-back]').click()
        await expect(board(page)).toHaveAttribute('data-work-shown', 'all')
        await page.keyboard.press('Escape')
        await expect(page.locator('[data-session-peek]')).toHaveCount(0)

        // States came with the setting off: no sidebar dot anywhere, while the poller now runs.
        await expect(page.locator('[data-session-status]')).toHaveCount(0)
        // …nor ②'s summary line or a folded branch's 「· k waiting」: those follow the setting, not the open Board
        await expect(page.getByTestId('sidebar-status-summary')).toHaveCount(0)
        await page.locator(`[data-tree-toggle="${L1}"]`).click()
        await expect(page.locator(`[data-tree-hidden-count="${L1}"]`)).toHaveCount(1)
        await expect(page.locator('[data-tree-waiting]')).toHaveCount(0)
        await page.locator(`[data-tree-toggle="${L1}"]`).click()
        const running = await ticks(ctx)
        await page.waitForTimeout(2200)
        expect(await ticks(ctx)).toBeGreaterThan(running)

        for (const width of [1280, 900]) {
            await resizeMainWindow(app, width, 800)
            await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width)
            await page.waitForTimeout(300)
            const fit = await layoutFit(page)
            expect(fit.spills).toEqual([])
            expect(fit.barOverlap).toBe(false)
            expect(fit.scrollWidth).toBeLessThanOrEqual(fit.clientWidth)
            await shot(ctx, 'lead', width)
        }
        await resizeMainWindow(app, 1280, 800)

        // A pill filters: only the waiting sessions remain, those inside a tree too.
        await page.locator('[data-board-pill="waiting"]').click()
        await expect(page.locator(PASSING)).toHaveCount(2)
        // each still under the lead that opened it, which does not wait itself
        await expect(page.locator('[data-board-group-body="lead"] [data-work-tree-row][data-aside]').first()).toBeVisible()
        await page.locator('[data-board-pill="waiting"]').click()

        // Filter ▾ by agent (T267): Codex keeps the two Codex sessions
        const allCards = await page.locator('[data-board-card]').count()
        const codex = page.locator('[data-board-menu-list="filter"] [data-board-menu-item="agent:codex"]')
        await page.locator('[data-board-menu="filter"]').click()
        await codex.click()
        await page.keyboard.press('Escape')
        expect((await page.locator(PASSING).evaluateAll(els => els.map(el => el.getAttribute('data-board-card')))).sort()).toEqual(['b-w15', 'b-w33'])
        await page.locator('[data-board-menu="filter"]').click()
        await codex.click()
        await page.keyboard.press('Escape')
        await expect(page.locator('[data-board-card]')).toHaveCount(allCards)

        // Group: Status — four columns, Needs you first with the questions, the lead's name under each card.
        await page.locator('[data-board-menu="group"]').click()
        await page.locator('[data-board-menu-list="group"] [data-board-menu-item="status"]').click()
        await expect(board(page)).toHaveAttribute('data-board-group', 'status')
        expect(await page.locator('[data-board-column]').evaluateAll(els => els.map(el => el.getAttribute('data-board-column')))).toEqual(['needs', 'done', 'working', 'idle'])
        await expect(page.locator('[data-board-column="needs"] [data-board-card]')).toHaveCount(2)
        await expect(page.locator('[data-board-column="needs"] [data-board-card]').first()).toHaveAttribute('data-state', 'waiting')
        await expect(card(page, ASK1).locator('[data-board-card-lead]')).toHaveText('fb-1201 팀장')
        // Idle holds 18 sessions: 10 shown, 「+8 more」 opens the rest
        await expect(page.locator('[data-board-more="idle"]')).toHaveText(/^\+\d+ more$/)
        for (const width of [1280, 900]) {
            await resizeMainWindow(app, width, 800)
            await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width)
            expect(await layoutFit(page)).toMatchObject({ spills: [], barOverlap: false })
            await shot(ctx, 'status', width)
        }
        await resizeMainWindow(app, 1280, 800)
        await page.locator('[data-board-more="idle"]').click()
        await expect(page.locator('[data-board-more="idle"]')).toHaveCount(0)

        // The eye menu, its right edge on the icon's; Session ID on → `#xxxx` on the cards.
        await page.locator('[data-board-menu="display"]').click()
        const list = page.locator('[data-board-menu-list="display"]')
        await expect(list).toBeVisible()
        if (SHOTS) await page.evaluate(() => document.querySelector('[data-board-page][data-active="true"] [data-board-scroll]')?.scrollTo(0, 0))
        const eye = (await page.locator('[data-board-menu="display"]').boundingBox())!
        const menuBox = (await list.boundingBox())!
        expect(Math.abs((menuBox.x + menuBox.width) - (eye.x + eye.width))).toBeLessThanOrEqual(1)
        await shot(ctx, 'display-menu', 1280)
        if (SHOTS) {
            await page.keyboard.press('Escape')
            await resizeMainWindow(app, 900, 800)
            await expect.poll(() => page.evaluate(() => innerWidth)).toBe(900)
            // 「+N more」 left the columns scrolled down: back to the top for the capture
            await page.evaluate(() => document.querySelector('[data-board-page][data-active="true"] [data-board-scroll]')?.scrollTo(0, 0))
            await page.locator('[data-board-menu="display"]').click()
            await expect(list).toBeVisible()
            await shot(ctx, 'display-menu', 900)
            await page.keyboard.press('Escape')
            await resizeMainWindow(app, 1280, 800)
            await expect.poll(() => page.evaluate(() => innerWidth)).toBe(1280)
            await page.locator('[data-board-menu="display"]').click()
            await expect(list).toBeVisible()
        }
        await list.locator('[data-board-menu-item="sessionId"]').click()
        await page.keyboard.press('Escape')
        await expect(card(page, ASK1).locator('[data-board-card-id]')).toHaveText('#bw13')

        // A reload drops the tab (not saved) — the poller stops with it; the choices stay.
        const atReload = await ticks(ctx)
        await page.reload()
        await expect(page.locator('[data-page-tab="app:board"]')).toHaveCount(0, { timeout: 20_000 })
        await page.waitForTimeout(1500)
        const afterReload = await ticks(ctx)
        await page.waitForTimeout(2200)
        expect(await ticks(ctx)).toBe(afterReload)
        expect(afterReload).toBeGreaterThanOrEqual(atReload)
        await openBoardFromMenu(page)
        await expect(board(page)).toHaveAttribute('data-board-group', 'status')
        await expect(card(page, ASK1).locator('[data-board-card-id]')).toBeVisible({ timeout: 10_000 })

        // A card click opens the session beside the Board (fb-1203 cd60f1da); «Go to session» shows it — the Board goes
        // behind but its tab stays.
        await card(page, BUSY1).click()
        await expect(page.locator(`[data-session-peek="${BUSY1}"]`)).toBeVisible()
        await expect(board(page)).toHaveAttribute('data-active', 'true')
        await page.locator(`[data-session-peek="${BUSY1}"] [data-testid="chat-thread-open-session"]`).click()
        await expect(board(page)).not.toHaveAttribute('data-active', 'true')
        await expect(page.locator('[data-page-tab="app:board"]')).not.toHaveAttribute('data-active', 'true')
        await expect(page.locator(`[data-session-tab="${BUSY1}"]`)).toHaveAttribute('data-active', 'true')
        // the same card again from the Board, when its session is already the one on screen: Enter still shows it, and
        // so does «Go to session» in its panel
        await page.locator('[data-page-tab="app:board"]').click()
        await expect(board(page)).toHaveAttribute('data-active', 'true')
        await expect(page.locator('[data-session-peek]')).toHaveCount(0)
        await card(page, BUSY1).focus()
        await page.keyboard.press('Enter')
        await expect(board(page)).not.toHaveAttribute('data-active', 'true')
        await page.locator('[data-page-tab="app:board"]').click()
        await expect(board(page)).toHaveAttribute('data-active', 'true')
        await card(page, BUSY1).click()
        await page.locator(`[data-session-peek="${BUSY1}"] [data-testid="chat-thread-open-session"]`).click()
        await expect(board(page)).not.toHaveAttribute('data-active', 'true')

        // View ▾ › Board again, by keyboard: the same tab comes to the front (still one).
        await viewChip(page).click()
        await expect(viewMenu(page).locator('[data-view-option="tree"]')).toBeFocused()
        await page.keyboard.press('ArrowDown')
        await expect(viewMenu(page).locator('[data-view-tab="board"]')).toBeFocused()
        await page.keyboard.press('Enter')
        await expect(viewMenu(page)).toHaveCount(0)
        await expect(page.locator('[data-page-tab="app:board"]')).toHaveCount(1)
        await expect(board(page)).toHaveAttribute('data-active', 'true')
        await expect(viewChip(page)).toHaveAttribute('data-view', 'tree')

        // Closing the tab (its × in the tab row) stops the poller: the sidebar setting is off.
        await page.locator('[data-page-tab-close="app:board"]').click({ force: true })
        await expect(page.locator('[data-page-tab="app:board"]')).toHaveCount(0)
        await page.waitForTimeout(1500)
        const closed = await ticks(ctx)
        await page.waitForTimeout(2200)
        expect(await ticks(ctx)).toBe(closed)
    })
})
