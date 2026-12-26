import { test, expect, type Locator, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow, type LaunchResult } from './helpers'

/**
 * T571 — an app tab's page does not repeat its tab (fb-1218 fa3c18e4, 「몇몇 탭들이, 위에 X & refresh 등 탭으로 보이는데,
 * 필요할까」).
 *
 * Board, Map, System Monitor, Plugins, Loop, Notices and Browser each open as a tab; the tab row already names the page
 * and closes it (its × and ⌘W). So inside the page there is no second title and no Close button. What the tab row does
 * not do stays, small, at the page's top right: System Monitor's Refresh, Notices' New notice; Loop keeps its Loops ·
 * Autocron switch, Board its count, Map its Back.
 *
 * T571_SHOTS + T571_LABEL save each page at 1200×800 as `fa3c18e4-<page>-<label>.png`; the checks are soft so the old
 * build (CLIMANAGER_TEST_APP_ROOT) still leaves every page's before shot.
 */

const LABEL = process.env.T571_LABEL ?? 'after'

interface PageCase {
    name: string
    tabId: string
    title: string
    root: string
    /** The words the page's own header used to show: none of them may be a leaf span/b in the page now. */
    oldTitles: string[]
    open: (page: Page) => Promise<void>
    /** drawn once this is on screen (the shot waits for it) */
    ready?: string
}

const openAppTab = (id: string, title: string) => async (page: Page): Promise<void> => {
    await page.evaluate(({ id, title }) => window.dispatchEvent(new CustomEvent('climanager:open-app-page-tab', { detail: { id, title } })), { id, title })
}

const CASES: PageCase[] = [
    { name: 'board', tabId: 'app:board', title: 'Board', root: '[data-board-page]', oldTitles: ['Board'], open: openAppTab('app:board', 'Board') },
    { name: 'map', tabId: 'app:map', title: 'Map', root: '[data-map-page]', oldTitles: ['Map'], open: openAppTab('app:map', 'Map') },
    { name: 'system-monitor', tabId: 'app:monitor', title: 'System Monitor', root: '[data-system-monitor-page]', oldTitles: ['System Monitor'], open: openAppTab('app:monitor', 'System Monitor'), ready: '[data-system-monitor="cpu"]' },
    { name: 'plugins', tabId: 'app:plugins', title: 'Plugins', root: '[data-plugins-page]', oldTitles: ['Plugins'], open: openAppTab('app:plugins', 'Plugins') },
    { name: 'loop', tabId: 'app:loop', title: 'Loop', root: '[data-loop-page]', oldTitles: ['Loop', 'Loop Dashboard'], open: openAppTab('app:loop', 'Loop') },
    { name: 'notices', tabId: 'app:notices', title: 'Notices', root: '[data-notices-page]', oldTitles: ['Notices'], open: openAppTab('app:notices', 'Notices') },
    {
        name: 'browser',
        tabId: '',
        title: 'New tab',
        root: '[data-browser-page]',
        oldTitles: ['Browser'],
        open: async (page) => { await page.locator('button[data-browser-button]').click() }
    }
]

async function leafTexts(root: Locator): Promise<string[]> {
    return root.evaluate((element) => Array.from(element.querySelectorAll('span, b'))
        .filter((node) => node.children.length === 0 && (node as HTMLElement).offsetParent !== null)
        .map((node) => (node.textContent ?? '').trim()))
}

/** Makes the scrolling box around `inside` long, scrolls it to the end, and checks `button` did not move or hide. */
async function stillAfterScroll(page: Page, inside: Locator, button: Locator): Promise<void> {
    const before = (await button.boundingBox())!
    const scrolled = await inside.evaluate((element) => {
        let box: HTMLElement | null = element as HTMLElement
        while (box && !/(auto|scroll)/.test(getComputedStyle(box).overflowY)) box = box.parentElement
        if (!box) return 0
        const filler = document.createElement('div')
        filler.style.height = '3000px'
        filler.setAttribute('data-t571-filler', '')
        element.appendChild(filler)
        box.scrollTop = box.scrollHeight
        return box.scrollTop
    })
    expect(scrolled).toBeGreaterThan(1000)
    await page.waitForTimeout(200)
    await expect(button).toBeInViewport()
    const after = (await button.boundingBox())!
    expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(1)
    const covered = await button.evaluate((element) => {
        const box = element.getBoundingClientRect()
        const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
        return top !== null && !element.contains(top)
    })
    expect(covered).toBe(false)
    await inside.evaluate((element) => element.querySelector('[data-t571-filler]')?.remove())
}

let ctx: LaunchResult | null = null
let root = ''
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    if (root) fs.rmSync(root, { recursive: true, force: true })
    root = ''
})

test('T571 an app tab\'s page has no second title or close button', async () => {
    test.setTimeout(240_000)
    root = fs.mkdtempSync(path.join(os.tmpdir(), 't571-'))
    const project = path.join(root, 'project')
    fs.mkdirSync(project)
    ctx = await launchAppWithWorkspaces(
        [{ id: 'ws-t571', name: 'T571WS', path: project, sessions: [{ id: 's-t571-a', name: 'T571 lead' }, { id: 's-t571-b', name: 'T571 worker' }] }],
        { config: { sessionRelations: [{ from: 's-t571-a', to: 's-t571-b', kind: 'opened', at: 1700000000000 }] }, env: { CLIMANAGER_HOME: root } }
    )
    const { app, page } = ctx
    await resizeMainWindow(app, 1200, 800)
    await page.locator('[data-session-item="s-t571-a"]').first().click()

    for (const item of CASES) {
        await item.open(page)
        const tab = item.tabId ? page.locator(`[data-page-tab="${item.tabId}"]`) : page.locator('[data-page-tab][data-active="true"]')
        await expect(tab, item.name).toHaveAttribute('data-active', 'true')
        // the tab row names the page and closes it
        await expect(tab.locator('[data-page-tab-name]'), item.name).toHaveText(item.title)
        await expect(tab.locator('[data-page-tab-close], [data-browser-tab-close]').first(), item.name).toBeAttached()

        const pageRoot = page.locator(`${item.root}:visible`).first()
        await expect(pageRoot, item.name).toBeVisible()
        if (item.ready) await expect(pageRoot.locator(item.ready).first(), item.name).toBeVisible({ timeout: 15_000 })
        await page.waitForTimeout(400)
        const closers = pageRoot.locator('button[title^="Close"]:visible, button[aria-label^="Close"]:visible')
        expect.soft(await closers.count(), `${item.name}: a close button inside the page`).toBe(0)
        const texts = await leafTexts(pageRoot)
        for (const old of item.oldTitles) expect.soft(texts, `${item.name}: «${old}» shown again inside the page`).not.toContain(old)

        if (process.env.T571_SHOTS) {
            fs.mkdirSync(process.env.T571_SHOTS, { recursive: true })
            await page.screenshot({ path: path.join(process.env.T571_SHOTS, `fa3c18e4-${item.name}-${LABEL}.png`) })
        }
    }

    // what the tab row does not do stays, at the top right in a row of its own: over no card, and still there after the
    // page's content scrolls (r2 review — a floating Refresh covered a card's corner, New notice scrolled away)
    await openAppTab('app:monitor', 'System Monitor')(page)
    const monitor = page.locator('[data-system-monitor-page]')
    const refresh = monitor.locator('button[title="Refresh"]')
    await expect(refresh).toBeVisible()
    await expect(monitor.locator('[data-system-monitor="uptime"]')).toBeVisible()
    const panelBox = (await monitor.locator('[data-system-monitor-panel]').boundingBox())!
    const refreshBox = (await refresh.boundingBox())!
    expect(refreshBox.height).toBeLessThanOrEqual(28)
    expect(Math.abs(refreshBox.x + refreshBox.width - (panelBox.x + panelBox.width))).toBeLessThanOrEqual(2)
    expect(refreshBox.y + refreshBox.height).toBeLessThanOrEqual(panelBox.y)
    await stillAfterScroll(page, monitor.locator('[data-system-monitor-panel]'), refresh)

    await openAppTab('app:notices', 'Notices')(page)
    const notices = page.locator('[data-notices-page]')
    const newNotice = notices.locator('[data-notice-new]')
    await expect(newNotice).toBeVisible()
    const noticesBox = (await notices.boundingBox())!
    const newBox = (await newNotice.boundingBox())!
    expect(newBox.y).toBeLessThan(noticesBox.y + 48)
    const list = (await notices.locator('[data-notice-list]').boundingBox())!
    expect(newBox.x).toBeGreaterThan(list.x + list.width / 2)
    expect(newBox.x + newBox.width).toBeLessThanOrEqual(list.x + list.width)
    await stillAfterScroll(page, notices.locator('[data-notices-empty]'), newNotice)

    await openAppTab('app:loop', 'Loop')(page)
    await expect(page.getByTestId('loop-tab-loops')).toBeVisible()
    await expect(page.getByTestId('loop-tab-autocron')).toBeVisible()

    // the tab's own × still closes the page
    await page.locator('[data-page-tab-close="app:monitor"]').click({ force: true })
    await expect(page.locator('[data-page-tab="app:monitor"]')).toHaveCount(0)
})
