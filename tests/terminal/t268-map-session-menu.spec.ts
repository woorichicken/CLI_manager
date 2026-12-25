import { test, expect, Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, resizeMainWindow, LaunchResult } from './helpers'

/**
 * T268 — a Map pill's right-click is the sidebar row's session menu too (fb-1203 6d9a9b3b, with the Board's — T267).
 *
 * Map › All sessions: right-click a pill → the session menu over the Map, the pill's hover card gone · Esc closes the
 * menu and the Map stays (its own Esc would go back to the session tab) · Rename's box: Esc leaves the name and the
 * Map, Enter saves it on the pill and in config.json.
 *
 * Fails on the code before this change: a right-click opens no menu.
 * `T268_SHOTS=<dir>` leaves a 1280 capture of the menu (`<T268_LABEL>-pill-menu.png`); `T268_BEFORE=1` only captures.
 */

const SHOTS = process.env.T268_SHOTS
const LABEL = process.env.T268_LABEL ?? 'after'
const BEFORE_ONLY = process.env.T268_BEFORE === '1'

const LEAD = 'm-lead'
const KID = 'm-kid'
const KID2 = 'm-kid2'

let ctx: LaunchResult | null = null

test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
})

const map = (page: Page) => page.locator('[data-map-page]')
const pill = (page: Page, id: string) => page.locator(`[data-map-node="${id}"]`)
const sessionMenu = (page: Page) => page.locator('[data-sidebar-menu="session"]')

function savedName(c: LaunchResult, id: string): string | undefined {
    const config = JSON.parse(fs.readFileSync(path.join(c.userDataDir, 'config.json'), 'utf8')) as { workspaces: Array<{ sessions: Array<{ id: string; name: string }> }> }
    return config.workspaces.flatMap(w => w.sessions).find(s => s.id === id)?.name
}

test.describe('T268 map session menu', () => {
    test('a pill right-click opens the session menu over the Map; Esc and Rename keep the Map', async () => {
        ctx = await launchAppWithWorkspaces(
            [{
                id: 'w-t268',
                name: 'T268 map',
                path: fs.mkdtempSync(path.join(os.tmpdir(), 't268-map-')),
                sessions: [
                    { id: LEAD, name: '지도 팀장', cliToolName: 'claude' },
                    { id: KID, name: '지도 작업', cliToolName: 'claude' },
                    { id: KID2, name: '지도 보조' }
                ]
            }],
            {
                settings: { showSessionStatus: false },
                config: { sessionRelations: [{ from: LEAD, to: KID, kind: 'opened', at: 1 }, { from: LEAD, to: KID2, kind: 'opened', at: 2 }] }
            }
        )
        const { page, app } = ctx
        await resizeMainWindow(app, 1280, 800)
        await expect.poll(() => page.evaluate(() => innerWidth)).toBe(1280)

        await page.getByTestId('sidebar-view-menu').click()
        await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="map"]').click()
        await expect(map(page)).toHaveAttribute('data-active', 'true')
        await expect(pill(page, KID)).toBeVisible({ timeout: 15_000 })

        // hover first: the card shows, then the right-click takes it away
        await pill(page, KID).hover()
        await expect(page.locator('[data-map-card]')).toBeVisible()
        await pill(page, KID).click({ button: 'right' })
        if (BEFORE_ONLY) {
            await page.waitForTimeout(300)
            if (SHOTS) {
                fs.mkdirSync(SHOTS, { recursive: true })
                await page.screenshot({ path: path.join(SHOTS, `${LABEL}-pill-menu.png`) })
            }
            return
        }
        await expect(sessionMenu(page)).toBeVisible()
        await expect(page.locator('[data-map-card]')).toHaveCount(0)
        const onTop = await page.evaluate(() => {
            const menu = document.querySelector('[data-sidebar-menu="session"]') as HTMLElement
            const box = menu.getBoundingClientRect()
            const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
            return !!hit && menu.contains(hit)
        })
        expect(onTop).toBe(true)
        await expect(sessionMenu(page).getByRole('button', { name: 'Rename' })).toBeVisible()
        await expect(sessionMenu(page).getByRole('button', { name: 'Go to Folder' })).toBeVisible()
        if (SHOTS) {
            fs.mkdirSync(SHOTS, { recursive: true })
            await page.waitForTimeout(300)
            await page.screenshot({ path: path.join(SHOTS, `${LABEL}-pill-menu.png`) })
        }

        // Esc: the menu only — the Map stays in front
        await page.keyboard.press('Escape')
        await expect(sessionMenu(page)).toHaveCount(0)
        await page.waitForTimeout(300)
        await expect(map(page)).toHaveAttribute('data-active', 'true')

        // Rename's box: Esc leaves the name and the Map; Enter saves
        await pill(page, KID).click({ button: 'right' })
        await sessionMenu(page).getByRole('button', { name: 'Rename' }).click()
        const input = page.locator('[data-page-rename-input]')
        await expect(input).toBeFocused()
        await page.keyboard.press('Escape')
        await expect(input).toHaveCount(0)
        await page.waitForTimeout(300)
        await expect(map(page)).toHaveAttribute('data-active', 'true')
        expect(savedName(ctx, KID)).toBe('지도 작업')
        await pill(page, KID).click({ button: 'right' })
        await sessionMenu(page).getByRole('button', { name: 'Rename' }).click()
        await input.fill('지도 작업 · 이름 바꿈')
        await input.press('Enter')
        await expect(pill(page, KID).locator('[data-map-node-name]')).toHaveText('지도 작업 · 이름 바꿈')
        await expect.poll(() => savedName(ctx!, KID)).toBe('지도 작업 · 이름 바꿈')
        await expect(map(page)).toHaveAttribute('data-active', 'true')

        // A click, then a right-click before the click's wait is over (#260 review 4): the menu stays and the Map
        // stays in front — the waiting click must not go on to the session under it.
        const at = await pill(page, KID2).boundingBox()
        await page.mouse.click(at!.x + at!.width / 2, at!.y + at!.height / 2)
        await page.mouse.click(at!.x + at!.width / 2, at!.y + at!.height / 2, { button: 'right' })
        await expect(sessionMenu(page)).toBeVisible()
        await page.waitForTimeout(700)
        await expect(sessionMenu(page)).toBeVisible()
        await expect(map(page)).toHaveAttribute('data-active', 'true')
        // the waiting click went nowhere: no session panel beside the map either (fb-1203 b943c54c)
        await expect(page.locator('[data-session-peek]')).toHaveCount(0)
        await page.keyboard.press('Escape')
        await expect(map(page)).toHaveAttribute('data-active', 'true')

        // Go to Folder with the sidebar closed: opens Folders view at the row, Map stays in front (#260 review #10.3)
        await page.locator('button[title^="Close Sidebar"]').click()
        await expect(page.locator(`[data-session-item="${KID}"]`)).toHaveCount(0)
        await pill(page, KID).click({ button: 'right' })
        await sessionMenu(page).getByRole('button', { name: 'Go to Folder' }).click()
        await expect(page.getByTestId('sidebar-view-menu')).toHaveAttribute('data-view', 'folders')
        await expect(page.locator(`[data-session-item="${KID}"]`)).toBeInViewport()
        await expect(map(page)).toHaveAttribute('data-active', 'true')

        // Delete from the Map pill menu: removes the session and keeps the Map in front (#260 review #10.3)
        await app.evaluate(({ dialog }) => {
            dialog.showMessageBox = (async () => ({ response: 1, checkboxChecked: false })) as unknown as typeof dialog.showMessageBox
        })
        await pill(page, KID2).click({ button: 'right' })
        await sessionMenu(page).getByRole('button', { name: 'Delete' }).click()
        await expect.poll(() => savedName(ctx!, KID2)).toBeUndefined()
        await expect(pill(page, KID2)).toHaveCount(0)
        await page.waitForTimeout(300)
        await expect(map(page)).toHaveAttribute('data-active', 'true')
    })
})
