import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, resizeMainWindow } from './helpers'

/**
 * T326 — f23569f9 «각 view 에 대한 단축키 필요», in the app.
 *
 * ⌘1 Folders · ⌘2 List · ⌘3 Tree in the sidebar, ⌘4 the Board tab, ⌘5 the Map tab (opened, or brought to the front —
 * never sent back). Keys go through main (`webContents.sendInputEvent`, as T54) so they meet what a real press meets.
 * Judged in the DOM (View ▾'s `data-view`, the page tab in front) and localStorage (the keys View ▾ writes):
 *  - each key from a session on screen; ⌘5 twice keeps the Map in front; a sidebar key with a page in front changes
 *    the sidebar only;
 *  - View ▾'s rows show their keys at the right, and the Board · Map rows too;
 *  - closed sidebar: ⌘2 opens it on List;
 *  - Settings › Show Session Tree off: ⌘3 does nothing (no Tree in View ▾ either), ⌘2 still works.
 * On origin/main none of the five keys exists, so the first press changes nothing and the test fails.
 * T326_SHOTS=<folder> keeps `<T326_LABEL or after>-*.png` there before the checks.
 */

const LABEL = process.env.T326_LABEL ?? 'after'
const IDS = { lead: 's-t326-lead', work: 's-t326-work', other: 's-t326-other' }

let ctx: LaunchResult | null = null
const dirs: string[] = []
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})
const dir = (prefix: string): string => {
    const made = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
    dirs.push(made)
    return made
}

async function launch(settings: Record<string, unknown> = {}): Promise<LaunchResult> {
    ctx = await launchAppWithWorkspaces(
        [{ id: 'ws-t326', name: 'T326WS', path: dir('climanger-t326-ws-'), sessions: [
            { id: IDS.lead, name: 'T326 lead' },
            { id: IDS.work, name: 'T326 work' },
            { id: IDS.other, name: 'T326 other' }
        ] }],
        {
            settings: { showHomeWorkspace: false, ...settings },
            config: { sessionRelations: [{ from: IDS.lead, to: IDS.work, kind: 'opened', at: 1 }] },
            env: { CLIMANAGER_HOME: dir('climanger-t326-home-') }
        }
    )
    await resizeMainWindow(ctx.app, 1280, 800)
    await ctx.page.getByText('T326 lead', { exact: true }).first().click()
    await ctx.page.waitForFunction((id) => {
        const debug = (window as unknown as { __termDebug?: { ids: () => string[] } }).__termDebug
        return Boolean(debug?.ids().includes(id))
    }, IDS.lead, { timeout: 30_000 })
    return ctx
}

/** ⌘<digit> through main, into whatever has the keyboard — as a real press arrives */
async function press(app: ElectronApplication, digit: string): Promise<void> {
    await app.evaluate(({ BrowserWindow }, keyCode) => {
        const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().includes('index.html'))
            ?? BrowserWindow.getAllWindows()[0]
        win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers: ['meta'] })
        win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers: ['meta'] })
    }, digit)
}

const viewChip = (page: Page) => page.getByTestId('sidebar-view-menu')
const pageInFront = (page: Page) => page.locator('[data-page-tab][data-active="true"]')

async function shot(page: Page, name: string): Promise<void> {
    const out = process.env.T326_SHOTS
    if (!out) return
    fs.mkdirSync(out, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(out, `${LABEL}-${name}.png`) })
}

test('T326 f23569f9: ⌘1–⌘5 show Folders · List · Tree and bring the Board · Map tab to the front; View ▾ shows the keys', async () => {
    test.setTimeout(150_000)
    const { app, page } = await launch()
    await expect(viewChip(page)).toHaveAttribute('data-view', 'folders')

    // the menu first: each row with its key at the right (before: no keys)
    await viewChip(page).click()
    const menu = page.getByTestId('sidebar-view-menu-list')
    await shot(page, 'menu-1280')
    const keyOf = (selector: string) => menu.locator(`${selector} [data-view-shortcut]`)
    await expect(keyOf('[data-view-option="folders"]')).toHaveText('⌘1')
    await expect(keyOf('[data-view-option="list"]')).toHaveText('⌘2')
    await expect(keyOf('[data-view-option="tree"]')).toHaveText('⌘3')
    await expect(keyOf('[data-view-tab="board"]')).toHaveText('⌘4')
    await expect(keyOf('[data-view-tab="map"]')).toHaveText('⌘5')
    await expect(keyOf('[data-view-tab="memos"]')).toHaveText('⌘6')
    // the rows stay one line inside the menu
    const fits = await menu.evaluate((el) => Array.from(el.querySelectorAll<HTMLElement>('[data-view-option], [data-view-tab]'))
        // a Preview row (decision 0022) carries one more 9px line for its PREVIEW word above the name
        .every((row) => row.scrollWidth <= row.clientWidth && row.getBoundingClientRect().height < (row.querySelector('[data-preview-mark]') ? 40 : 30)))
    expect(fits).toBe(true)
    await page.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)

    await press(app, '2')
    await expect(viewChip(page)).toHaveAttribute('data-view', 'list', { timeout: 3_000 })
    expect(await page.evaluate(() => [localStorage.getItem('sidebar-view-mode'), localStorage.getItem('sidebar-all-sessions-layout')])).toEqual(['all', 'list'])
    await press(app, '3')
    await expect(viewChip(page)).toHaveAttribute('data-view', 'tree', { timeout: 3_000 })
    await expect(page.locator(`[data-tree-depth="1"]`).filter({ hasText: 'T326 work' })).toHaveCount(1)
    await press(app, '1')
    await expect(viewChip(page)).toHaveAttribute('data-view', 'folders', { timeout: 3_000 })

    await press(app, '4')
    await expect(pageInFront(page)).toHaveAttribute('data-page-tab', 'app:board', { timeout: 5_000 })
    await expect(page.locator('[data-board-page][data-active="true"]')).toBeVisible()
    await press(app, '5')
    await expect(pageInFront(page)).toHaveAttribute('data-page-tab', 'app:map', { timeout: 5_000 })
    await press(app, '6')
    await expect(pageInFront(page)).toHaveAttribute('data-page-tab', 'app:memos', { timeout: 5_000 })
    await press(app, '5')
    await expect(pageInFront(page)).toHaveAttribute('data-page-tab', 'app:map', { timeout: 5_000 })
    // a second ⌘5: still in front (opens or brings forward — not a toggle)
    await press(app, '5')
    await page.waitForTimeout(500)
    await expect(pageInFront(page)).toHaveAttribute('data-page-tab', 'app:map')
    // a sidebar key with a page in front: the sidebar changes, the page stays
    await press(app, '2')
    await expect(viewChip(page)).toHaveAttribute('data-view', 'list', { timeout: 3_000 })
    await expect(pageInFront(page)).toHaveAttribute('data-page-tab', 'app:map')
    await shot(page, 'map-list-1280')

    // a closed sidebar opens on the view asked for
    await page.locator('[title^="Close Sidebar"]').first().click()
    await expect(viewChip(page)).toHaveCount(0)
    await press(app, '3')
    await expect(viewChip(page)).toHaveAttribute('data-view', 'tree', { timeout: 5_000 })
})

test('T326 f23569f9: with Show Session Tree off, ⌘3 does nothing and ⌘2 still works', async () => {
    test.setTimeout(120_000)
    const { app, page } = await launch({ showSessionTree: false })
    await press(app, '3')
    await page.waitForTimeout(600)
    await expect(viewChip(page)).toHaveAttribute('data-view', 'folders')
    expect(await page.evaluate(() => localStorage.getItem('sidebar-all-sessions-layout'))).toBeNull()
    // closed sidebar: ⌘3 does not even open it
    await page.locator('[title^="Close Sidebar"]').first().click()
    await press(app, '3')
    await page.waitForTimeout(600)
    await expect(viewChip(page)).toHaveCount(0)
    await press(app, '2')
    await expect(viewChip(page)).toHaveAttribute('data-view', 'list', { timeout: 5_000 })
    await viewChip(page).click()
    await expect(page.getByTestId('sidebar-view-menu-list').locator('[data-view-option="tree"]')).toHaveCount(0)
})

test('T326 review #294: behind a dialog (New session) the view keys do nothing', async () => {
    test.setTimeout(120_000)
    const { app, page } = await launch()
    await page.getByTestId('all-sessions-new-session').click()
    const dialog = page.locator('[data-new-session-dialog]')
    await expect(dialog).toBeVisible()
    await press(app, '2')
    await press(app, '4')
    await page.waitForTimeout(600)
    await expect(viewChip(page)).toHaveAttribute('data-view', 'folders')
    await expect(pageInFront(page)).toHaveCount(0)
    await expect(dialog).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await press(app, '2')
    await expect(viewChip(page)).toHaveAttribute('data-view', 'list', { timeout: 3_000 })
})
