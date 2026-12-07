import { test, expect, Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, resizeMainWindow, LaunchResult } from './helpers'

/**
 * T392 — the Map toolbar with Hide in Map's Focus chip, «N hidden · Show all» and a find (e1faa547): nothing spills out
 * at 1280 or at 900 with the sidebar open (T315's check). Seeded as T391. `T391_SHOTS` / `T391_LABEL` leave
 * `r2-<label>-hidden-900.png`; `T391_BEFORE=1` runs it on the build before this change without hiding.
 *
 * Fails on origin/main: the session menu has no Hide in Map.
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
            settings: { showHomeWorkspace: false, showSessionStatus: false },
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

test('T392 the toolbar holds the Focus chip and «N hidden · Show all» at 1280 and at 900 with the sidebar open', async () => {
    ctx = await launch()
    const { page, app } = ctx
    for (const width of [1280, 900]) {
        await resizeMainWindow(app, width, 800)
        await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width)
        await page.locator(`[data-session-item="${H1}"]`).first().click()
        await openMap(page)
        await scopeAll(page)
        if (width === 1280 && !BEFORE_ONLY) {
            await hideFromPill(page, LEAD_A, 'branch')
            await hideFromPill(page, H1, 'project')
        }
        await map(page).locator('[data-map-find-input]').fill('결제')
        if (!BEFORE_ONLY) await expect(hiddenCount(page)).toHaveText('5 hidden')
        const toolbar = map(page).locator('[data-map-toolbar]')
        const fit = await toolbar.evaluate((el) => {
            const box = el.getBoundingClientRect()
            const end = el.querySelector('[data-map-toolbar-end]')!.getBoundingClientRect()
            const out = Array.from(el.querySelectorAll<HTMLElement>('*')).filter(child => {
                const r = child.getBoundingClientRect()
                return r.width > 0 && (r.right > box.right + 0.5 || r.left < box.left - 0.5)
            }).length
            return { overflow: el.scrollWidth - el.clientWidth, endRight: end.right, right: box.right, out }
        })
        expect(fit.overflow, `${width}: toolbar overflow`).toBeLessThanOrEqual(0)
        expect(fit.out, `${width}: children outside the toolbar`).toBe(0)
        expect(fit.endRight).toBeLessThanOrEqual(fit.right + 0.5)
        if (width === 900) await shot(page, 'hidden-900')
        await page.keyboard.press('Escape')
    }
})
