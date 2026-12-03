import { test, expect, type Page, type Locator } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow, type LaunchResult, REPO_ROOT } from './helpers'

/**
 * T270 — fb-1203 d9eeace2 «탭 위치 옮길 수 있었으면» (pin on the Board tab's icon).
 *
 * App page tabs (here the Board and the Map) drag anywhere among the session tabs with the real mouse: the Board
 * goes between two session tabs, a session tab dragged past it keeps its own order in config.json, and the stored
 * `sessionTabs` never holds an app page's id (memory only — after a restart page tabs are closed anyway). The split
 * view's drop zone does not light up while a tab is dragged. A neighbour closing leaves the page where it was.
 *
 * Fails on the code before this change: a page tab is not draggable and always sits after the session tabs.
 * FB1203_SHOTS=<dir> + FB1203_LABEL save the row mid-drag and after.
 */

const SHOTS = process.env.FB1203_SHOTS
const LABEL = process.env.FB1203_LABEL ?? 'after'

let ctx: LaunchResult | null = null
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
})

/** The tab row left to right: a session tab's id, a page tab's id in brackets. */
const rowOrder = (page: Page): Promise<string[]> =>
    page.evaluate(() =>
        Array.from(document.querySelectorAll<HTMLElement>('[data-testid="session-tab-bar"] > [data-session-tab], [data-testid="session-tab-bar"] > [data-page-tab]')).map(
            (tab) => (tab.dataset.pageTab ? `[${tab.dataset.pageTab}]` : tab.dataset.sessionTab!)
        )
    )

const storedTabs = (dir: string): string[] =>
    ((JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')) as { sessionTabs?: { ids?: string[] } }).sessionTabs?.ids ?? [])

/** A real mouse drag from `from` to the left (or right) quarter of `onto` — the browser's own HTML5 drag. */
async function mouseDrag(page: Page, from: Locator, onto: Locator, side: 'left' | 'right', midDrag?: () => Promise<void>): Promise<void> {
    const a = (await from.boundingBox())!
    const b = (await onto.boundingBox())!
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2)
    await page.mouse.down()
    await page.mouse.move(a.x + a.width / 2 + 8, a.y + a.height / 2, { steps: 4 })
    const x = side === 'left' ? b.x + b.width * 0.25 : b.x + b.width * 0.75
    await page.mouse.move(x, b.y + b.height / 2, { steps: 12 })
    await page.mouse.move(x + 1, b.y + b.height / 2, { steps: 2 })
    if (midDrag) await midDrag()
    await page.mouse.up()
    await page.waitForTimeout(300)
}

async function show(page: Page, id: string): Promise<void> {
    await page.locator(`[data-session-item="${id}"]`).first().click()
    await expect(page.locator(`[data-session-tab="${id}"]`)).toBeVisible()
}

async function openPage(page: Page, which: 'board' | 'map'): Promise<void> {
    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator(`[data-view-tab="${which}"]`).click()
    await expect(page.locator(`[data-page-tab="app:${which}"]`)).toBeVisible()
}

test('T270 page tabs drag among the session tabs; the stored tabs hold sessions only', async () => {
    test.setTimeout(150_000)
    ctx = await launchAppWithWorkspaces(
        [{
            id: 'w-t270',
            name: 'T270 tabs',
            path: fs.mkdtempSync(path.join(os.tmpdir(), 't270-')),
            sessions: [{ id: 't270-a', name: 'Alpha' }, { id: 't270-b', name: 'Bravo' }, { id: 't270-c', name: 'Charlie' }, { id: 't270-d', name: 'Delta' }]
        }],
        // kept tabs, so three sessions make three tabs
        { settings: { showHomeWorkspace: false, previewSessionTabs: false } }
    )
    const { page, app, userDataDir } = ctx
    await resizeMainWindow(app, 1280, 800)
    for (const id of ['t270-a', 't270-b', 't270-c']) await show(page, id)
    await openPage(page, 'board')
    expect(await rowOrder(page)).toEqual(['t270-a', 't270-b', 't270-c', '[app:board]'])

    const board = page.locator('[data-page-tab="app:board"]')

    // dropped on its own place: nothing moves, and the Board stays unplaced — a new session tab still opens before it
    await mouseDrag(page, board, board, 'right')
    expect(await rowOrder(page)).toEqual(['t270-a', 't270-b', 't270-c', '[app:board]'])
    await show(page, 't270-d')
    expect(await rowOrder(page)).toEqual(['t270-a', 't270-b', 't270-c', 't270-d', '[app:board]'])
    await page.locator('[data-session-tab="t270-d"]').hover()
    await page.locator('[data-session-tab-close="t270-d"]').click()
    await board.click()

    // the Board between Alpha and Bravo — the split view's drop zone stays dark meanwhile
    await mouseDrag(page, board, page.locator('[data-session-tab="t270-b"]'), 'left', async () => {
        await expect(page.getByText('Create split view')).toHaveCount(0)
        if (SHOTS) {
            fs.mkdirSync(SHOTS, { recursive: true })
            await page.screenshot({ path: path.join(SHOTS, `${LABEL}-drag-1280.png`), clip: { x: 0, y: 0, width: 1280, height: 140 } })
        }
    })
    expect(await rowOrder(page)).toEqual(['t270-a', '[app:board]', 't270-b', 't270-c'])
    await expect(board).toHaveAttribute('draggable', 'true')
    // still the one in front
    await expect(board).toHaveAttribute('data-active', 'true')

    // Charlie to the front, past the Board: the sessions' own order is saved, the Board stays before Bravo
    await mouseDrag(page, page.locator('[data-session-tab="t270-c"]'), page.locator('[data-session-tab="t270-a"]'), 'left')
    expect(await rowOrder(page)).toEqual(['t270-c', 't270-a', '[app:board]', 't270-b'])
    await expect.poll(() => storedTabs(userDataDir), { timeout: 5_000 }).toEqual(['t270-c', 't270-a', 't270-b'])

    // the Map opens after the session tabs, and goes before the Board
    await openPage(page, 'map')
    expect(await rowOrder(page)).toEqual(['t270-c', 't270-a', '[app:board]', 't270-b', '[app:map]'])
    await mouseDrag(page, page.locator('[data-page-tab="app:map"]'), board, 'left')
    expect(await rowOrder(page)).toEqual(['t270-c', 't270-a', '[app:map]', '[app:board]', 't270-b'])

    // Alpha's tab closes: the two pages stay before Bravo
    await page.locator('[data-session-tab="t270-a"]').hover()
    await page.locator('[data-session-tab-close="t270-a"]').click()
    expect(await rowOrder(page)).toEqual(['t270-c', '[app:map]', '[app:board]', 't270-b'])

    // nothing of the pages in the stored tabs
    await page.waitForTimeout(800)
    const stored = storedTabs(userDataDir)
    expect(stored).toEqual(['t270-c', 't270-b'])
    expect(stored.some((id) => id.startsWith('app:'))).toBe(false)
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${LABEL}-row-1280.png`), clip: { x: 0, y: 0, width: 1280, height: 140 } })
})

test('T270 a plugin page tab dragged past the Board keeps its frame (no reload)', async () => {
    test.setTimeout(150_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 't270b-'))
    const pluginDir = path.join(home, 'plugins', 'hello-todos')
    fs.cpSync(path.join(REPO_ROOT, 'tests/fixtures/plugins/hello-todos'), pluginDir, { recursive: true })
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w-t270b', name: 'T270 plugin', path: home, sessions: [{ id: 't270-p', name: 'Papa' }] }],
        {
            settings: { showHomeWorkspace: false },
            config: { plugins: { enabled: true, list: [{ id: 'hello-todos', source: { kind: 'folder' }, dir: pluginDir, enabled: true, installedAt: Date.now() }] } }
        }
    )
    const { page, app } = ctx
    await resizeMainWindow(app, 1280, 800)
    await show(page, 't270-p')
    await page.locator('[data-plugin-header-button="hello-todos"]').click({ timeout: 20_000 })
    const pluginTab = page.locator('[data-page-tab="hello-todos"]')
    await expect(pluginTab).toHaveAttribute('data-active', 'true')
    const pluginFrame = () => page.frames().find((frame) => frame.url().startsWith('climanager-plugin:'))
    await expect.poll(() => Boolean(pluginFrame())).toBe(true)
    await expect.poll(async () => pluginFrame()!.evaluate(() => document.readyState).catch(() => '')).toBe('complete')
    await pluginFrame()!.evaluate(() => { (window as unknown as { __t270?: string }).__t270 = 'kept' })
    await openPage(page, 'board')
    expect(await rowOrder(page)).toEqual(['t270-p', '[hello-todos]', '[app:board]'])
    // swap them both ways
    await mouseDrag(page, page.locator('[data-page-tab="app:board"]'), pluginTab, 'left')
    expect(await rowOrder(page)).toEqual(['t270-p', '[app:board]', '[hello-todos]'])
    await mouseDrag(page, page.locator('[data-page-tab="app:board"]'), pluginTab, 'right')
    expect(await rowOrder(page)).toEqual(['t270-p', '[hello-todos]', '[app:board]'])
    await pluginTab.click()
    const mark = await pluginFrame()!.evaluate(() => (window as unknown as { __t270?: string }).__t270 ?? null)
    expect(mark, 'the plugin page was not reloaded').toBe('kept')
})
