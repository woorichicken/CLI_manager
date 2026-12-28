import { test, expect, Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, resizeMainWindow, openMapAround, LaunchResult } from './helpers'

/**
 * T391 — Hide in Map (e1faa547, 12-07 «집에 가면 회사 관련은 안보고 싶을수 있잖아»): the Map only leaves sessions out.
 *
 * Two projects (Work: chief → lead A → a1 · a2, chief → lead B → b1; Home: h1 → h2). A pill's right-click › Hide in Map
 * › This branch takes lead A and what is under it off the map, the toolbar says «3 hidden · Show all», the sidebar and
 * the Board still show them, config.json gets no `hidden` on any session (decision 7 — localStorage only) · Show all
 * brings them back · ⌘F does not count a hidden session · Project Home → Focus ▾ › Save current as «집» → None → «집»
 * again · after a reload it is still «집» · Around a hidden session keeps it in the middle, its children stay out (Map
 * and List) · a session panel open on a session that gets hidden closes.
 *
 * Fails on origin/main: the session menu has no Hide in Map. `T391_SHOTS=<dir>` leaves `r2-<T391_LABEL>-<situation>.png`
 * (map · menu · focus · hidden · around, 1280×800; hidden-900 with the sidebar open, from T392); `T391_BEFORE=1` only captures, on the
 * build before this change.
 */

const SHOTS = process.env.T391_SHOTS
const LABEL = process.env.T391_LABEL ?? 'after'
const BEFORE_ONLY = process.env.T391_BEFORE === '1'

const CHIEF = 'w-chief'
const LEAD_A = 'w-lead-a'
const A1 = 'w-a1'
const A2 = 'w-a2'
const LEAD_B = 'w-lead-b'
const B1 = 'w-b1'
const H1 = 'h-1'
const H2 = 'h-2'
const ALL = [CHIEF, LEAD_A, A1, A2, LEAD_B, B1, H1, H2]

let ctx: LaunchResult | null = null

test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
})

async function launch(): Promise<LaunchResult> {
    return launchAppWithWorkspaces(
        [
            {
                id: 'ws-work',
                name: 'Company',
                path: fs.mkdtempSync(path.join(os.tmpdir(), 't391-work-')),
                sessions: [
                    { id: CHIEF, name: '회사 총괄' },
                    { id: LEAD_A, name: '결제 팀장' },
                    { id: A1, name: '결제 alpha 작업' },
                    { id: A2, name: '결제 alpha 보조' },
                    { id: LEAD_B, name: '배포 팀장' },
                    { id: B1, name: '배포 작업' }
                ]
            },
            {
                id: 'ws-home',
                name: 'Hobby',
                path: fs.mkdtempSync(path.join(os.tmpdir(), 't391-home-')),
                sessions: [
                    { id: H1, name: '집 블로그' },
                    { id: H2, name: '집 블로그 사진' }
                ]
            }
        ],
        {
            workView: 'list',
            settings: { showBots: false, showHomeWorkspace: false, showSessionStatus: false },
            config: {
                sessionRelations: [
                    { from: CHIEF, to: LEAD_A, kind: 'opened', at: 1 },
                    { from: LEAD_A, to: A1, kind: 'opened', at: 2 },
                    { from: LEAD_A, to: A2, kind: 'opened', at: 3 },
                    { from: CHIEF, to: LEAD_B, kind: 'opened', at: 4 },
                    { from: LEAD_B, to: B1, kind: 'opened', at: 5 },
                    { from: H1, to: H2, kind: 'opened', at: 6 }
                ]
            }
        }
    )
}

const map = (page: Page) => page.locator('[data-map-page][data-active="true"]')
const pill = (page: Page, id: string) => page.locator(`[data-map-page][data-active="true"] [data-map-node="${id}"]`)
const sessionMenu = (page: Page) => page.locator('[data-sidebar-menu="session"]')
const hiddenCount = (page: Page) => page.locator('[data-map-hidden-count]')

async function shot(page: Page, situation: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(SHOTS, `r2-${LABEL}-${situation}.png`) })
}

async function openMap(page: Page): Promise<void> {
    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="map"]').click()
    await expect(map(page)).toBeVisible()
}

async function scopeAll(page: Page): Promise<void> {
    const all = map(page).locator('[data-map-scope-all]')
    if (await all.getAttribute('aria-pressed') !== 'true') await all.click()
    await expect(pill(page, CHIEF).or(pill(page, H1)).first()).toBeVisible({ timeout: 15_000 })
}

async function hideFromPill(page: Page, id: string, unit: 'session' | 'branch' | 'project'): Promise<void> {
    await pill(page, id).click({ button: 'right' })
    await sessionMenu(page).getByTestId('session-menu-hide-in-map').hover()
    await page.locator(`[data-testid="session-menu-hide-in-map-submenu"] [data-hide-in-map="${unit}"]`).click()
    await expect(sessionMenu(page)).toHaveCount(0)
}

async function shownPills(page: Page): Promise<string[]> {
    return map(page).locator('[data-map-node]').evaluateAll(els => els.map(el => (el as HTMLElement).dataset.mapNode!).sort())
}

function savedSessions(c: LaunchResult): Array<Record<string, unknown>> {
    const config = JSON.parse(fs.readFileSync(path.join(c.userDataDir, 'config.json'), 'utf8')) as { workspaces: Array<{ sessions: Array<Record<string, unknown>> }> }
    return config.workspaces.flatMap(w => w.sessions)
}

test('T391 Hide in Map: branch, project, Focus sets, reload, Around centre, the panel, ⌘F', async () => {
    ctx = await launch()
    const { page, app } = ctx
    await resizeMainWindow(app, 1280, 800)
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(1280)
    await page.locator(`[data-session-item="${H1}"]`).first().click()

    await openMap(page)
    await scopeAll(page)
    await expect.poll(() => shownPills(page)).toEqual([...ALL].sort())
    await shot(page, 'map')

    await pill(page, LEAD_A).click({ button: 'right' })
    await expect(sessionMenu(page)).toBeVisible()
    if (BEFORE_ONLY) {
        await shot(page, 'menu')
        await page.keyboard.press('Escape')
        await shot(page, 'focus')
        await shot(page, 'hidden')
        await page.keyboard.press('Escape')
        await openMapAround(page, H1)
        await map(page).locator('[data-map-view-option="map"]').click()
        await shot(page, 'around')
        return
    }
    await sessionMenu(page).getByTestId('session-menu-hide-in-map').hover()
    const sub = page.getByTestId('session-menu-hide-in-map-submenu')
    await expect(sub).toBeVisible()
    await expect(sub.locator('[data-hide-in-map="branch"]')).toContainText('+2')
    await expect(sub.locator('[data-hide-in-map="project"]')).toContainText('Project Company')
    await shot(page, 'menu')
    await sub.locator('[data-hide-in-map="branch"]').click()

    await expect.poll(() => shownPills(page)).toEqual([CHIEF, LEAD_B, B1, H1, H2].sort())
    await expect(hiddenCount(page)).toHaveText('3 hidden')
    await expect(map(page).locator('[data-map-total]')).toContainText('5 sessions')

    await map(page).locator('[data-map-find-input]').fill('alpha')
    await expect(map(page).locator('[data-map-find-count]')).toHaveText('No match')
    await map(page).locator('[data-map-find-input]').fill('배포')
    await expect(map(page).locator('[data-map-find-count]')).toHaveText('1 / 2')
    await map(page).locator('[data-map-find-input]').fill('')

    for (const id of [LEAD_A, A1, A2]) expect(await page.locator(`[data-session-item="${id}"]`).count(), `${id} in the sidebar`).toBeGreaterThan(0)
    expect(savedSessions(ctx).filter(s => 'hidden' in s).map(s => s.id)).toEqual([])
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('map-hidden') ?? 'null'))).toEqual({ projects: [], branches: [LEAD_A], sessions: [] })

    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="board"]').click()
    await page.locator(`[data-work-lead="${CHIEF}"]`).click()
    await expect.poll(() => page.locator('[data-board-card]').evaluateAll(els => els.map(el => (el as HTMLElement).dataset.boardCard)), { timeout: 15_000 })
        .toEqual(expect.arrayContaining([A1, A2]))
    await expect(page.locator(`[data-work-tree-row="${LEAD_A}"]`)).toHaveCount(1)
    await page.locator(`[data-board-card="${A1}"]`).first().click({ button: 'right' })
    await expect(sessionMenu(page)).toBeVisible()
    await expect(sessionMenu(page).getByTestId('session-menu-hide-in-map')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await page.locator(`[data-session-item="${A1}"]`).first().click({ button: 'right' })
    await expect(sessionMenu(page)).toBeVisible()
    await expect(sessionMenu(page).getByTestId('session-menu-hide-in-map')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await openMap(page)

    await map(page).locator('[data-map-show-all]').click()
    await expect.poll(() => shownPills(page)).toEqual([...ALL].sort())
    await expect(hiddenCount(page)).toHaveCount(0)

    await hideFromPill(page, H1, 'project')
    await expect.poll(() => shownPills(page)).toEqual([CHIEF, LEAD_A, A1, A2, LEAD_B, B1].sort())
    await expect(hiddenCount(page)).toHaveText('2 hidden')

    const chip = map(page).locator('[data-map-focus-chip]')
    await chip.click()
    const menu = map(page).locator('[data-map-focus-menu]')
    await expect(menu).toBeVisible()
    await menu.locator('[data-map-focus-save-as]').click()
    await menu.locator('[data-map-focus-name]').fill('집')
    await shot(page, 'focus')
    await menu.locator('[data-map-focus-name]').press('Enter')
    await expect(menu).toHaveCount(0)
    await expect(chip).toHaveAttribute('data-map-focus-chip', '집')
    await expect(chip).toContainText('집')
    await shot(page, 'hidden')

    await chip.click()
    await expect(menu.locator('[data-map-focus-apply="집"]')).toHaveAttribute('aria-checked', 'true')
    await page.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)
    await expect(map(page)).toBeVisible()

    await chip.click()
    await menu.locator('[data-map-focus-none]').click()
    await expect.poll(() => shownPills(page)).toEqual([...ALL].sort())
    await expect(chip).toHaveAttribute('data-map-focus-chip', '')
    await chip.click()
    await menu.locator('[data-map-focus-apply="집"]').click()
    await expect.poll(() => shownPills(page)).toEqual([CHIEF, LEAD_A, A1, A2, LEAD_B, B1].sort())
    await expect(chip).toHaveAttribute('data-map-focus-chip', '집')

    await page.reload()
    await page.locator(`[data-session-item="${H1}"]`).first().waitFor({ timeout: 20_000 })
    await page.locator(`[data-session-item="${H1}"]`).first().click()
    await openMap(page)
    await scopeAll(page)
    await expect.poll(() => shownPills(page)).toEqual([CHIEF, LEAD_A, A1, A2, LEAD_B, B1].sort())
    await expect(map(page).locator('[data-map-focus-chip]')).toHaveAttribute('data-map-focus-chip', '집')
    await expect(hiddenCount(page)).toHaveText('2 hidden')

    await page.keyboard.press('Escape')
    await openMapAround(page, H1)
    await expect(map(page).locator(`[data-related-row="${H2}"]`)).toHaveCount(0)
    await map(page).locator('[data-map-view-option="map"]').click()
    await expect(pill(page, H1)).toBeVisible()
    await expect(pill(page, H2)).toHaveCount(0)
    await expect(hiddenCount(page)).toHaveText('1 hidden')
    await shot(page, 'around')
    await pill(page, H1).click({ button: 'right' })
    await expect(sessionMenu(page)).toBeVisible()
    await expect(sessionMenu(page).getByTestId('session-menu-hide-in-map')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(sessionMenu(page)).toHaveCount(0)

    await map(page).locator('[data-map-scope-all]').click()
    await expect(map(page)).not.toHaveAttribute('data-map-around', /.+/)
    await expect(map(page).locator('[data-map-back]')).toBeEnabled()
    await chip.focus()
    await page.keyboard.press('Backspace')
    await expect(map(page)).not.toHaveAttribute('data-map-around', /.+/)
    await chip.click()
    await menu.locator('[data-map-focus-none]').click()
    await expect.poll(() => shownPills(page)).toEqual([...ALL].sort())
    await pill(page, B1).click()
    await expect(page.locator(`[data-session-peek="${B1}"]`)).toBeVisible()
    await hideFromPill(page, B1, 'session')
    await expect(page.locator('[data-session-peek]')).toHaveCount(0)
    await expect(pill(page, B1)).toHaveCount(0)
    await expect(hiddenCount(page)).toHaveText('1 hidden')

    await map(page).locator('[data-map-show-all]').click()
    await pill(page, LEAD_A).click({ button: 'right' })
    const row = sessionMenu(page).getByTestId('session-menu-hide-in-map')
    await row.focus()
    await page.keyboard.press('ArrowRight')
    const keySub = page.getByTestId('session-menu-hide-in-map-submenu')
    await expect(keySub.locator('[data-hide-in-map="session"]')).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(keySub.locator('[data-hide-in-map="branch"]')).toBeFocused()
    await page.keyboard.press('ArrowLeft')
    await expect(keySub).toHaveCount(0)
    await expect(row).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(keySub.locator('[data-hide-in-map="session"]')).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(sessionMenu(page)).toHaveCount(0)
    await expect.poll(() => shownPills(page)).toEqual([CHIEF, A1, A2, LEAD_B, B1, H1, H2].sort())
    await expect(hiddenCount(page)).toHaveText('1 hidden')
    const a1 = await pill(page, A1).boundingBox()
    const lb = await pill(page, LEAD_B).boundingBox()
    expect(Math.abs(a1!.x - lb!.x), 'a1 now sits in the chief\'s children column').toBeLessThan(1)
    await page.mouse.move(5, 790)
    await shot(page, 'session-hidden')

    await page.evaluate(() => localStorage.setItem('map-hidden', JSON.stringify({ projects: ['ws-gone'], branches: ['closed'], sessions: ['gone'] })))
    await page.reload()
    await page.locator(`[data-session-item="${H1}"]`).first().waitFor({ timeout: 20_000 })
    await page.locator(`[data-session-item="${H1}"]`).first().click()
    await openMap(page)
    await scopeAll(page)
    await expect.poll(() => shownPills(page)).toEqual([...ALL].sort())
    await expect(hiddenCount(page)).toHaveCount(0)
    await expect(map(page).locator('[data-map-show-all]')).toHaveCount(0)
})
