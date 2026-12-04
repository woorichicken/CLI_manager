import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow, type LaunchResult } from './helpers'

/**
 * T303 — fb-1204 e4f2392b «board 등 view 로는 단축키로 이동 못함».
 *
 * ⌘⇧. / ⌘⇧, step over the tab row as drawn — the Board and the Map are tabs in it. Row: Alpha · Bravo · Charlie ·
 * Board · Map. From Charlie ⌘⇧. → the Board in front; again → the Map; again → round to Alpha. ⌘⇧, back from Alpha →
 * the Map; again → the Board; again → Charlie; from the Board back to Charlie when it is the session under the page (the
 * page just goes behind). A page tab between two session tabs is stepped in its place (T300). ⌘] with a page in front
 * shows a session (decided:
 * ⌘[ ] stay «sidebar order», where page tabs have no place).
 *
 * Fails on the code before this change: ⌘⇧. from Charlie goes round to Alpha and never brings the Board in front.
 */

const SHOTS = process.env.T303_SHOTS
const LABEL = process.env.T303_LABEL ?? 'after'

let ctx: LaunchResult | null = null
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
})

/** What is in front: the active page tab's id, else the session tab on screen. */
const front = (page: Page): Promise<string | null> =>
    page.evaluate(() => {
        const pageTab = document.querySelector<HTMLElement>('[data-page-tab][data-active="true"]')
        if (pageTab) return pageTab.dataset.pageTab ?? null
        return document.querySelector<HTMLElement>('[data-session-tab][data-active="true"]')?.dataset.sessionTab ?? null
    })

const visibleTerminal = (page: Page) => page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>('[data-session-id]'))
        .filter(el => getComputedStyle(el).visibility !== 'hidden' && el.offsetWidth > 0)
        .map(el => el.getAttribute('data-session-id')))

async function show(page: Page, id: string): Promise<void> {
    await page.locator(`[data-session-item="${id}"]`).first().click()
    await expect(page.locator(`[data-session-tab="${id}"]`)).toBeVisible()
}

async function openPage(page: Page, which: 'board' | 'map'): Promise<void> {
    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator(`[data-view-tab="${which}"]`).click()
    await expect(page.locator(`[data-page-tab="app:${which}"]`)).toBeVisible()
}

async function step(page: Page, key: 'Period' | 'Comma', expected: string): Promise<void> {
    await page.keyboard.press(`Meta+Shift+${key}`)
    await expect.poll(() => front(page)).toBe(expected)
}

test('T303 ⌘⇧. ⌘⇧, step through the Board and the Map in the tab row', async () => {
    test.setTimeout(150_000)
    ctx = await launchAppWithWorkspaces(
        [{
            id: 'w-t303',
            name: 'T303 tabs',
            path: fs.mkdtempSync(path.join(os.tmpdir(), 't303-')),
            sessions: [{ id: 't303-a', name: 'Alpha' }, { id: 't303-b', name: 'Bravo' }, { id: 't303-c', name: 'Charlie' }]
        }],
        { settings: { showHomeWorkspace: false, previewSessionTabs: false } }
    )
    const { page, app } = ctx
    await resizeMainWindow(app, 1280, 800)
    for (const id of ['t303-a', 't303-b', 't303-c']) await show(page, id)
    await openPage(page, 'board')
    await openPage(page, 'map')
    // back on Charlie: the pages go behind
    await page.locator('[data-session-tab="t303-c"]').click()
    await expect.poll(() => front(page)).toBe('t303-c')

    await step(page, 'Period', 'app:board')
    if (SHOTS) {
        fs.mkdirSync(SHOTS, { recursive: true })
        await page.screenshot({ path: path.join(SHOTS, `${LABEL}-board-by-key.png`) })
    }
    await step(page, 'Period', 'app:map')
    await step(page, 'Period', 't303-a')
    await expect.poll(() => visibleTerminal(page)).toContain('t303-a')

    await step(page, 'Comma', 'app:map')
    await step(page, 'Comma', 'app:board')
    // Charlie is not the session under the pages (Alpha is): shown, its terminal takes the keys
    await step(page, 'Comma', 't303-c')
    await expect.poll(() => visibleTerminal(page)).toContain('t303-c')
    await expect.poll(() => page.evaluate(() => document.activeElement?.closest('[data-session-id]')?.getAttribute('data-session-id') ?? null)).toBe('t303-c')
    // the session under the page: only the page goes behind, and its terminal has the keyboard again
    await step(page, 'Period', 'app:board')
    await step(page, 'Comma', 't303-c')
    await expect.poll(() => visibleTerminal(page)).toContain('t303-c')
    await expect.poll(() => page.evaluate(() => document.activeElement?.closest('[data-session-id]')?.getAttribute('data-session-id') ?? null)).toBe('t303-c')

    // ⌘] with a page in front brings a session back (sidebar order — decided, not a tab step)
    await step(page, 'Period', 'app:board')
    await page.keyboard.press('Meta+BracketRight')
    await expect.poll(async () => (await front(page))?.startsWith('t303-')).toBe(true)
})
