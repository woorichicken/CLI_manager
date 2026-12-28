import { test, expect, Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, resizeMainWindow, chooseSidebarView, LaunchResult } from './helpers'

/**
 * T267 — the Board's report fixes of 2026-12-03 (fb-1203), in the real app.
 *
 * fbb437b1 「리스트는 없는게 좋아 보임」: no Board | List switch; a saved `board-layout: list` opens the leads.
 * 172d3f35 「에이전트가 agy 랑 클로드코드밖에 없음」: Filter ▾ lists all five with their counts; the empty ones greyed
 *   out, not pickable, passed over by ↑/↓.
 * 6d9a9b3b 「우클릭으로 rename 등」: a card's right-click is the sidebar row's session menu, over the Board — Rename (a box
 *   where the menu was), Pin, Role, Delete (the Board stays in front, even for the session on screen), Go to Folder
 *   (opens a closed sidebar on the Folders view at the row), Esc closes the menu only.
 *
 * Fails on the code before this change: the toolbar has `[data-board-layout]` buttons, Filter ▾ lists three items and a
 * right-click opens no menu.
 * `T267_SHOTS=<dir>` leaves 1280 captures (`<T267_LABEL>-<name>.png`); `T267_BEFORE=1` (with T267_SHOTS, for the build
 * before this change) only takes the captures — the Board, Filter ▾ open, after a right-click — and stops.
 */

/** Rows a filter let through, without the leads kept above them. */
const PASSING = '[data-board-card]:not([data-aside] *)'
const SHOTS = process.env.T267_SHOTS
const LABEL = process.env.T267_LABEL ?? 'after'
const BEFORE_ONLY = process.env.T267_BEFORE === '1'

const LEAD = 'k-lead'
const W1 = 'k-w1'
const AGY = 'k-agy'
const REN = 'k-ren'
const SHELL = 'k-shell'
const END = 'k-end'

let ctx: LaunchResult | null = null

test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
})

async function launch(): Promise<LaunchResult> {
    return launchAppWithWorkspaces(
        [{
            id: 'w-t267',
            name: 'T267 board',
            // a plain folder: the repository root would import its git worktrees as more workspaces
            path: fs.mkdtempSync(path.join(os.tmpdir(), 't267-board-')),
            sessions: [
                { id: LEAD, name: 'fb-1203 팀장', cliToolName: 'claude' },
                { id: W1, name: 'fb-1203 · Board 고침', cliToolName: 'claude' },
                { id: AGY, name: 'agy 확인', cliToolName: 'agy' },
                { id: REN, name: 'rename me', cliToolName: 'claude' },
                { id: SHELL, name: 'plain shell' },
                { id: END, name: 'end me' }
            ]
        }],
        {
            workView: 'list',
            settings: { showBots: false, showSessionStatus: false },
            config: {
                sessionRelations: [
                    { from: LEAD, to: W1, kind: 'opened', at: 1 },
                    { from: LEAD, to: AGY, kind: 'opened', at: 2 }
                ]
            }
        }
    )
}

const board = (page: Page) => page.locator('[data-board-page]')
const card = (page: Page, id: string) => page.locator(`[data-board-card="${id}"]`)
const sessionMenu = (page: Page) => page.locator('[data-sidebar-menu="session"]')
const agentItems = (page: Page) => page.locator('[data-board-menu-list="filter"] [data-board-menu-item^="agent:"]')

function savedSessions(c: LaunchResult): Array<{ id: string; name: string; isPinned?: boolean; role?: string }> {
    const config = JSON.parse(fs.readFileSync(path.join(c.userDataDir, 'config.json'), 'utf8')) as { workspaces: Array<{ sessions: Array<{ id: string; name: string; isPinned?: boolean; role?: string }> }> }
    return config.workspaces.flatMap(w => w.sessions)
}
const saved = (c: LaunchResult, id: string) => savedSessions(c).find(s => s.id === id)

async function shot(c: LaunchResult, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await c.page.waitForTimeout(400)
    await c.page.screenshot({ path: path.join(SHOTS, `${LABEL}-${name}.png`) })
}

const visibleTerminals = (page: Page) =>
    page.evaluate(() => Array.from(document.querySelectorAll('[data-session-id]'))
        .filter(el => getComputedStyle(el).visibility === 'visible' && (el as HTMLElement).offsetWidth > 0)
        .map(el => el.getAttribute('data-session-id')))

async function openBoard(page: Page): Promise<void> {
    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="board"]').click()
    await expect(board(page)).toHaveAttribute('data-active', 'true')
    await expect(page.locator('[data-board-loading]')).toHaveCount(0, { timeout: 15_000 })
}

/** The topmost element at the middle of the menu is the menu — it is drawn over the Board (z 60), not under it. */
async function menuOnTop(page: Page): Promise<boolean> {
    return page.evaluate(() => {
        const menu = document.querySelector('[data-sidebar-menu="session"]') as HTMLElement | null
        if (!menu) return false
        const box = menu.getBoundingClientRect()
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
        return !!hit && menu.contains(hit)
    })
}

test.describe('T267 board fb-1203', () => {
    test('no List; Filter ▾ all five with counts; a card right-click is the session menu', async () => {
        ctx = await launch()
        const { page, app } = ctx
        await resizeMainWindow(app, 1280, 800)
        await expect.poll(() => page.evaluate(() => innerWidth)).toBe(1280)

        // END is the session on screen: ending it from the Board must not send the Board back.
        await chooseSidebarView(page, 'list')
        await page.locator(`[data-session-item="${END}"]`).click()
        await expect(page.locator(`[data-session-tab="${END}"]`)).toHaveAttribute('data-active', 'true')

        // A List choice saved by the build before: the page still opens on its leads.
        await page.evaluate(() => localStorage.setItem('board-layout', 'list'))
        await page.reload()
        await expect(page.locator(`[data-session-item="${END}"]`)).toBeVisible({ timeout: 20_000 })
        // the reload keeps END on screen — the Delete below is the on-screen case (#260 review)
        await expect(page.locator(`[data-session-tab="${END}"]`)).toHaveAttribute('data-active', 'true')
        await expect.poll(() => visibleTerminals(page)).toEqual([END])
        await openBoard(page)
        await shot(ctx, 'board')

        if (BEFORE_ONLY) {
            await page.locator('[data-board-menu="filter"]').click()
            await shot(ctx, 'agent-menu')
            await page.keyboard.press('Escape')
            await card(page, REN).click({ button: 'right' })
            await shot(ctx, 'card-menu')
            return
        }

        // fbb437b1 — no layout switch, the leads are drawn
        await expect(page.locator('[data-board-layout]')).toHaveCount(0)
        await expect(board(page)).toHaveAttribute('data-board-group', 'lead')
        await expect(page.locator(`[data-work-lead="${LEAD}"]`)).toBeVisible()
        await expect(page.locator('[data-board-group-body="list"]')).toHaveCount(0)

        // 172d3f35 — all five, each with its count; Codex and OpenCode have none here
        await page.locator('[data-board-menu="filter"]').click()
        expect(await agentItems(page).evaluateAll(els => els.map(el => el.getAttribute('data-board-menu-item')))).toEqual(['agent:claude', 'agent:codex', 'agent:agy', 'agent:opencode', 'agent:none'])
        expect(await agentItems(page).evaluateAll(els => els.map(el => el.textContent?.trim()))).toEqual(['Claude Code3', 'Codex0', 'Antigravity1', 'OpenCode0', expect.stringMatching(/^Shell \(no agent\)\d+$/)])
        const shells = Number((await agentItems(page).nth(4).textContent())!.replace(/\D/g, ''))
        expect(shells).toBeGreaterThanOrEqual(2)
        for (const empty of ['codex', 'opencode']) await expect(page.locator(`[data-board-menu-list="filter"] [data-board-menu-item="agent:${empty}"]`)).toBeDisabled()
        for (const used of ['claude', 'agy', 'none']) await expect(page.locator(`[data-board-menu-list="filter"] [data-board-menu-item="agent:${used}"]`)).toBeEnabled()
        // the first focus and ↑/↓ pass over the greyed-out ones
        await expect(page.locator('[data-board-menu-list="filter"] [data-board-menu-item="agent:claude"]')).toBeFocused()
        await page.keyboard.press('ArrowDown')
        await expect(page.locator('[data-board-menu-list="filter"] [data-board-menu-item="agent:agy"]')).toBeFocused()
        await page.keyboard.press('ArrowDown')
        await expect(page.locator('[data-board-menu-list="filter"] [data-board-menu-item="agent:none"]')).toBeFocused()
        await shot(ctx, 'agent-menu')
        // Antigravity keeps its one card
        await page.locator('[data-board-menu-list="filter"] [data-board-menu-item="agent:agy"]').click()
        await page.keyboard.press('Escape')
        await expect(page.locator(PASSING)).toHaveCount(1)
        await expect(card(page, AGY)).toBeVisible()
        await page.locator('[data-board-menu="filter"]').click()
        await page.locator('[data-board-menu-list="filter"] [data-board-menu-item="agent:agy"]').click()
        await page.keyboard.press('Escape')

        // 6d9a9b3b — the sidebar row's menu, over the Board
        await card(page, REN).click({ button: 'right' })
        await expect(sessionMenu(page)).toBeVisible()
        expect(await menuOnTop(page)).toBe(true)
        for (const item of ['Clear Terminal', 'Go to Folder', 'Copy Name', 'Copy Session ID', 'Copy for agent', 'Role', 'Edit Tags…', 'Pin to Top', 'Rename', 'Delete']) {
            await expect(sessionMenu(page).getByRole('button', { name: item, exact: false }).first()).toBeVisible()
        }
        await shot(ctx, 'card-menu')
        // over a page tab ⌘W closes the tab and ⌘K clears nothing: the menu shows no shortcut (#260 review 6)
        await expect(sessionMenu(page).locator('[data-menu-shortcut]')).toHaveCount(0)
        // Esc closes the menu, nothing else: the Board stays in front
        await page.keyboard.press('Escape')
        await expect(sessionMenu(page)).toHaveCount(0)
        await expect(board(page)).toHaveAttribute('data-active', 'true')

        // Rename: a box where the menu was, the old name chosen; Esc keeps it, Enter saves it
        await card(page, REN).click({ button: 'right' })
        await sessionMenu(page).getByRole('button', { name: 'Rename' }).click()
        const input = page.locator('[data-page-rename-input]')
        await expect(input).toBeFocused()
        await expect(input).toHaveValue('rename me')
        await shot(ctx, 'rename-box')
        await page.keyboard.press('Escape')
        await expect(input).toHaveCount(0)
        await expect(board(page)).toHaveAttribute('data-active', 'true')
        await card(page, REN).click({ button: 'right' })
        await sessionMenu(page).getByRole('button', { name: 'Rename' }).click()
        await input.fill('이름 바뀐 세션')
        await input.press('Enter')
        await expect(input).toHaveCount(0)
        await expect(card(page, REN).locator('[data-board-card-name]')).toHaveText('이름 바뀐 세션')
        await expect.poll(() => saved(ctx!, REN)?.name).toBe('이름 바뀐 세션')
        await expect(page.locator(`[data-session-item="${REN}"]`)).toContainText('이름 바뀐 세션')

        // Pin to Top and Role ▸ Work, saved
        await card(page, REN).click({ button: 'right' })
        await sessionMenu(page).getByRole('button', { name: 'Pin to Top' }).click()
        await expect.poll(() => saved(ctx!, REN)?.isPinned).toBe(true)
        await card(page, REN).click({ button: 'right' })
        await page.getByTestId('session-menu-role').click()
        await page.locator('[data-role-option="work"]').click()
        await expect.poll(() => saved(ctx!, REN)?.role).toBe('work')
        await expect(board(page)).toHaveAttribute('data-active', 'true')

        // Delete the session on screen: gone, and the Board is still in front
        await app.evaluate(({ dialog }) => {
            dialog.showMessageBox = (async () => ({ response: 1, checkboxChecked: false })) as unknown as typeof dialog.showMessageBox
        })
        await card(page, END).click({ button: 'right' })
        await sessionMenu(page).getByRole('button', { name: 'Delete' }).click()
        await expect.poll(() => saved(ctx!, END)).toBeUndefined()
        await expect(card(page, END)).toHaveCount(0)
        await page.waitForTimeout(500)
        await expect(board(page)).toHaveAttribute('data-active', 'true')
        // …and the next session brought on screen sends it back as usual
        await page.locator(`[data-session-item="${SHELL}"]`).click()
        await expect(board(page)).not.toHaveAttribute('data-active', 'true')
        await page.locator('[data-page-tab="app:board"]').click()
        await expect(board(page)).toHaveAttribute('data-active', 'true')

        // Go to Folder with the sidebar closed: it opens on the Folders view, the row on screen; the Board stays
        await page.locator('button[title^="Close Sidebar"]').click()
        await expect(page.locator(`[data-session-item="${AGY}"]`)).toHaveCount(0)
        await page.locator(`[data-work-lead="${LEAD}"]`).click()
        await card(page, AGY).click({ button: 'right' })
        await sessionMenu(page).getByRole('button', { name: 'Go to Folder' }).click()
        await expect(page.getByTestId('sidebar-view-menu')).toHaveAttribute('data-view', 'folders')
        await expect(page.locator(`[data-session-item="${AGY}"]`)).toBeInViewport()
        await expect(board(page)).toHaveAttribute('data-active', 'true')
    })

    test('ending a split pane session from the Board keeps the Board in front (#260 review 1)', async () => {
        ctx = await launch()
        const { page, app } = ctx
        await resizeMainWindow(app, 1280, 800)
        await chooseSidebarView(page, 'list')
        await page.locator(`[data-session-item="${SHELL}"]`).click()
        // SHELL and END side by side, picked in All sessions
        const row = (id: string) => page.locator(`[data-testid="sidebar-all-sessions"] [data-session-item="${id}"]`)
        for (const id of [SHELL, END]) {
            await row(id).hover()
            await page.locator(`[data-session-select="${id}"]`).click()
        }
        await page.getByTestId('session-selection-split').click()
        await expect.poll(async () => (await visibleTerminals(page)).sort()).toEqual([END, SHELL].sort())
        await page.getByTestId('session-selection-clear').click()

        await openBoard(page)
        await app.evaluate(({ dialog }) => {
            dialog.showMessageBox = (async () => ({ response: 1, checkboxChecked: false })) as unknown as typeof dialog.showMessageBox
        })
        await card(page, END).click({ button: 'right' })
        await sessionMenu(page).getByRole('button', { name: 'Delete' }).click()
        await expect.poll(() => saved(ctx!, END)).toBeUndefined()
        await expect(card(page, END)).toHaveCount(0)
        await page.waitForTimeout(500)
        await expect(board(page)).toHaveAttribute('data-active', 'true')
        // the pane is gone under the Board: SHELL alone is left
        await expect.poll(() => page.evaluate(() => Array.from(document.querySelectorAll('[data-session-id]'))
            .filter(el => (el as HTMLElement).offsetWidth > 0 && getComputedStyle(el).visibility !== 'hidden')
            .map(el => el.getAttribute('data-session-id')))).not.toContain(END)
        // …and the next session brought on screen still sends the Board back
        await page.locator(`[data-session-item="${AGY}"]`).click()
        await expect(board(page)).not.toHaveAttribute('data-active', 'true')
    })

    test('checked agent that drops to 0 stays untickable and recovers focus (#260 review #10.1)', async () => {
        ctx = await launch()
        const { page, app } = ctx
        await resizeMainWindow(app, 1280, 800)
        await expect.poll(() => page.evaluate(() => innerWidth)).toBe(1280)

        await openBoard(page)
        await page.locator('[data-board-menu="filter"]').click()
        await page.locator('[data-board-menu-list="filter"] [data-board-menu-item="agent:agy"]').click()
        await page.keyboard.press('Escape')
        await expect(page.locator(PASSING)).toHaveCount(1)
        await expect(card(page, AGY)).toBeVisible()

        // Delete the sole Antigravity session while its agent filter is checked.
        await app.evaluate(({ dialog }) => {
            dialog.showMessageBox = (async () => ({ response: 1, checkboxChecked: false })) as unknown as typeof dialog.showMessageBox
        })
        await card(page, AGY).click({ button: 'right' })
        await sessionMenu(page).getByRole('button', { name: 'Delete' }).click()
        await expect.poll(() => saved(ctx!, AGY)).toBeUndefined()
        await expect(page.locator('[data-board-card]')).toHaveCount(0)

        // Filter ▾ keeps the 0-count checked item enabled so it can be unticked, then moves focus to the first enabled item.
        await page.locator('[data-board-menu="filter"]').click()
        const agyItem = page.locator('[data-board-menu-list="filter"] [data-board-menu-item="agent:agy"]')
        const claudeItem = page.locator('[data-board-menu-list="filter"] [data-board-menu-item="agent:claude"]')
        const noneItem = page.locator('[data-board-menu-list="filter"] [data-board-menu-item="agent:none"]')
        await expect(agyItem).toContainText('Antigravity0')
        await expect(agyItem).toHaveAttribute('aria-checked', 'true')
        await expect(agyItem).toBeEnabled()

        await agyItem.click()
        await expect(agyItem).toHaveAttribute('aria-checked', 'false')
        await expect(agyItem).toBeDisabled()
        await expect(claudeItem).toBeFocused()
        await page.keyboard.press('ArrowDown')
        await expect(noneItem).toBeFocused()
        await page.keyboard.press('Escape')
        await expect(page.locator('[data-board-card]')).not.toHaveCount(0)
    })

    test('deleting the active session from Board lands on its tab neighbor when session tabs are on (#260 review #10.2)', async () => {
        ctx = await launch()
        const { page, app } = ctx
        await resizeMainWindow(app, 1280, 800)
        await expect.poll(() => page.evaluate(() => innerWidth)).toBe(1280)

        // Keep three tabs [REN, SHELL, END]; make REN the most recent other session (and sidebar above SHELL),
        // while END is SHELL's right tab neighbor so `landing = 'tab'` picks END instead of REN.
        await chooseSidebarView(page, 'list')
        for (const id of [REN, SHELL, END]) {
            await page.locator(`[data-session-item="${id}"]`).click()
            const tab = page.locator(`[data-session-tab="${id}"]`)
            await expect(tab).toBeVisible()
            await tab.click({ button: 'right' })
            await page.getByRole('button', { name: 'Keep Open' }).click()
            await expect(tab).not.toHaveAttribute('data-preview', 'true')
        }
        await page.locator(`[data-session-tab="${REN}"]`).click()
        await expect(page.locator(`[data-session-tab="${REN}"]`)).toHaveAttribute('data-active', 'true')
        await page.locator(`[data-session-tab="${SHELL}"]`).click()
        await expect(page.locator(`[data-session-tab="${SHELL}"]`)).toHaveAttribute('data-active', 'true')

        await openBoard(page)
        await app.evaluate(({ dialog }) => {
            dialog.showMessageBox = (async () => ({ response: 1, checkboxChecked: false })) as unknown as typeof dialog.showMessageBox
        })
        await card(page, SHELL).click({ button: 'right' })
        await sessionMenu(page).getByRole('button', { name: 'Delete' }).click()
        await expect.poll(() => saved(ctx!, SHELL)).toBeUndefined()
        await expect(page.locator(`[data-session-tab="${SHELL}"]`)).toHaveCount(0)
        await expect(board(page)).toHaveAttribute('data-active', 'true')

        // Closing the Board tab reveals the tab neighbor (END) active underneath.
        await page.locator('[data-page-tab-close="app:board"]').click()
        await expect(board(page)).toHaveCount(0)
        await expect(page.locator(`[data-session-tab="${END}"]`)).toHaveAttribute('data-active', 'true')
    })
})
