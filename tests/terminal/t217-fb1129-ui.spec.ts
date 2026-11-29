import { test, expect, type Page } from '@playwright/test'
import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, resizeMainWindow, waitForBufferText } from './helpers'
import { DEFAULT_SHORTCUTS } from '../../src/shared/types'

/**
 * T217 — fb-1129 UI: header AI mark · preview window resize · System Monitor cores · shortcut hints.
 *
 * ba3e72b1  the green robot in the main header starts hidden; Settings › Sidebar › Header buttons turns it on.
 * 5c8154fd  the file preview window can be dragged to another size, stays on screen, keeps its size, resets on a
 *           double-click, and a drag that lets go over the backdrop does not close it.
 * 2eef9f1a  System Monitor: the core count is split Performance/Efficiency, and every core has its own bar.
 * cbbb5d7d · 5dec4dad · 9b88d500  the Settings search box and the sidebar search button show their keys, ⌘⇧S
 *           opens the sidebar search (also from a closed sidebar), and the tab and sidebar session menus show
 *           the shortcuts their items have — the person's own, once remapped.
 *
 * T217_SHOTS=<dir> (+ T217_LABEL) saves captures before the checks.
 * Fails on the code before this change: none of these attributes, handles, keys or the action exist.
 */

const LABEL = process.env.T217_LABEL ?? 'run'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const FIXTURES = path.join(__dirname, 'fixtures/transcripts')
const CHAT_ID = '00000000-0000-4000-8000-0000000a0217'
const claudeProjectSlug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')
const MAC = process.platform === 'darwin'
const keycaps = (mods: string[], key: string): string => (MAC ? [...mods, key].join('') : [...mods, key].join('+'))
const CMD = MAC ? '⌘' : 'Ctrl'

let ctx: LaunchResult | null = null
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
})

async function shot(page: Page, name: string): Promise<void> {
    const dir = process.env.T217_SHOTS
    if (!dir) return
    fs.mkdirSync(dir, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(dir, `${name}-${LABEL}.png`) })
}

const box = async (page: Page, selector: string) => (await page.locator(selector).boundingBox())!

test('T217 ba3e72b1: the header AI mark starts hidden and Settings › Header buttons turns it on', async () => {
    test.setTimeout(120_000)
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w-t217a', name: 'T217 AI', sessions: [{ id: 's-t217-ai', name: 'T217 AI session' }] }],
        {
            config: {
                workspaces: [{
                    id: 'w-t217a', name: 'T217 AI', path: REPO_ROOT, createdAt: 1700000000000,
                    sessions: [{ id: 's-t217-ai', name: 'T217 AI session', cwd: REPO_ROOT, type: 'regular', aiControl: { client: 't217-client', since: 1700000000000 } }]
                }]
            }
        }
    )
    const { page, app } = ctx
    await resizeMainWindow(app, 1280, 800)
    await page.locator('[data-session-item="s-t217-ai"]').first().click()
    await expect(page.locator('[data-crumb="session"]:visible')).toHaveText('T217 AI session')
    await page.waitForTimeout(600)
    await shot(page, 't217-1-header-default')
    // the header shows no robot (before: a green robot left of Terminal / Chat) — the sidebar row still carries the mark
    await expect(page.locator('[data-ai-badge="s-t217-ai"]')).toHaveCount(0)

    await page.locator('button[title^="Settings"]').first().click()
    await page.getByTestId('settings-category-sidebar').click()
    const card = page.getByTestId('settings-header-buttons')
    await card.scrollIntoViewIfNeeded()
    const mark = card.locator('[data-header-button="aiBadge"]')
    await expect(mark).toHaveAttribute('aria-checked', 'false')
    // every other header button is on
    const others = await card.locator('[data-header-button]:not([data-header-button="aiBadge"])').evaluateAll((rows) => rows.map((row) => row.getAttribute('aria-checked')))
    expect(others.length).toBeGreaterThan(5)
    expect(others.every((value) => value === 'true')).toBe(true)
    await mark.click()
    await expect(mark).toHaveAttribute('aria-checked', 'true')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    const badge = page.locator('[data-ai-badge="s-t217-ai"]')
    await expect(badge).toBeVisible({ timeout: 15_000 })
    expect(await badge.getAttribute('title')).toContain('AI connected')
    await shot(page, 't217-2-header-on')
    const saved = JSON.parse(fs.readFileSync(path.join(ctx.userDataDir, 'config.json'), 'utf8')) as { settings: { showAiBadge?: boolean } }
    expect(saved.settings.showAiBadge).toBe(true)
})

test('T217 5c8154fd: the file preview window resizes, stays on screen, keeps its size and resets', async () => {
    test.setTimeout(180_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t217-'))
    const project = path.join(home, 'project')
    fs.mkdirSync(path.join(project, 'src'), { recursive: true })
    fs.writeFileSync(path.join(project, 'src/a.ts'), Array.from({ length: 80 }, (_, i) => `export const line${i} = ${i}`).join('\n'))
    const claudeDir = path.join(home, 'claude')
    const transcript = path.join(claudeDir, 'projects', claudeProjectSlug(project), `${CHAT_ID}.jsonl`)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.copyFileSync(path.join(FIXTURES, 'claude/tools.jsonl'), transcript)
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w-t217b', name: 'T217 files', path: project, sessions: [{ id: 's-t217-chat', name: 'T217 Chat', cliSessionId: CHAT_ID, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript} --work-ms 300` }] }],
        { env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim') } }
    )
    const { page, app } = ctx
    await resizeMainWindow(app, 1280, 800)
    await waitForBufferText(page, 's-t217-chat', 'Claude Code (mock)', 30_000)
    await page.locator('[data-session-item="s-t217-chat"]').first().click()
    await page.getByTestId('view-toggle-chat').click()
    const open = async () => {
        await page.getByTestId('chat-file-link').filter({ hasText: 'src/a.ts' }).first().click()
        await expect(page.getByTestId('file-preview-window')).toBeVisible()
        await page.waitForTimeout(300)
    }
    await expect(page.getByTestId('chat-file-link').filter({ hasText: 'src/a.ts' }).first()).toBeVisible({ timeout: 15_000 })
    await open()
    const win = page.getByTestId('file-preview-window')
    const before = (await win.boundingBox())!
    await shot(page, 't217-3-preview-before-resize')

    // drag the bottom-right corner out: the window is centred, so both sides move and the corner follows the pointer
    const corner = (await page.getByTestId('file-preview-resize-se').boundingBox())!
    const startX = corner.x + corner.width / 2
    const startY = corner.y + corner.height / 2
    await page.mouse.move(startX, startY)
    await page.mouse.down()
    await page.mouse.move(startX + 100, startY + 80, { steps: 6 })
    // let go over the backdrop, outside the window: this must not close the preview
    await page.mouse.up()
    await expect(win).toBeVisible()
    await expect(win).toHaveAttribute('data-resized', 'true')
    const grown = (await win.boundingBox())!
    expect(grown.width).toBeGreaterThan(before.width + 150)
    expect(grown.height).toBeGreaterThan(before.height + 100)
    await shot(page, 't217-4-preview-resized')

    // never past the screen: a drag far outside is held to the window minus the backdrop's margin
    const edge = (await page.getByTestId('file-preview-resize-se').boundingBox())!
    await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2)
    await page.mouse.down()
    await page.mouse.move(1270, 790, { steps: 5 })
    await page.mouse.up()
    const huge = (await win.boundingBox())!
    expect(huge.x).toBeGreaterThanOrEqual(0)
    expect(huge.y).toBeGreaterThanOrEqual(0)
    expect(huge.x + huge.width).toBeLessThanOrEqual(1280)
    expect(huge.y + huge.height).toBeLessThanOrEqual(800)
    // and not below the minimum
    const small = (await page.getByTestId('file-preview-resize-nw').boundingBox())!
    await page.mouse.move(small.x + 3, small.y + 3)
    await page.mouse.down()
    await page.mouse.move(640, 400, { steps: 5 })
    await page.mouse.up()
    const least = (await win.boundingBox())!
    expect(least.width).toBeGreaterThanOrEqual(419)
    expect(least.height).toBeGreaterThanOrEqual(239)

    // keeps its size: closed and opened again
    await page.keyboard.press('Escape')
    await expect(win).toBeHidden()
    const stored = await page.evaluate(() => window.localStorage.getItem('file-preview-size'))
    expect(JSON.parse(stored!)).toMatchObject({ width: Math.round(least.width), height: Math.round(least.height) })
    await open()
    const again = (await win.boundingBox())!
    expect(Math.round(again.width)).toBe(Math.round(least.width))
    expect(Math.round(again.height)).toBe(Math.round(least.height))

    // double-click an edge: back to the default
    await page.getByTestId('file-preview-resize-e').dblclick()
    await expect(win).not.toHaveAttribute('data-resized', 'true')
    const reset = (await win.boundingBox())!
    expect(Math.round(reset.width)).toBe(Math.round(before.width))
    expect(await page.evaluate(() => window.localStorage.getItem('file-preview-size'))).toBeNull()
})

test('T217 2eef9f1a: System Monitor splits the cores and shows one bar per core', async () => {
    test.setTimeout(120_000)
    ctx = await launchAppWithWorkspaces([{ id: 'w-t217c', name: 'T217 monitor', sessions: [{ id: 's-t217-m', name: 'T217 monitor session' }] }])
    const { page, app } = ctx
    await resizeMainWindow(app, 1280, 800)
    await page.locator('[data-session-item="s-t217-m"]').first().click()
    await page.locator('button[title="System Monitor"]').click()
    await expect(page.getByText('Uptime', { exact: true })).toBeVisible({ timeout: 15_000 })
    const cores = os.cpus().length
    let split = ''
    if (process.platform === 'darwin') {
        try {
            const [p, e] = execFileSync('sysctl', ['-n', 'hw.perflevel0.logicalcpu', 'hw.perflevel1.logicalcpu'], { encoding: 'utf8' }).trim().split('\n').map(Number)
            if (p > 0 && p + e === cores) split = ` (${p} P + ${e} E)`
        } catch { /* Intel: no perflevel keys */ }
    }
    await shot(page, 't217-5-monitor')
    const cpuRow = page.locator('[data-system-monitor="cpu"]')
    await expect(cpuRow.locator('[data-system-monitor-detail]')).toHaveText(`${cores} cores${split}`)
    const bars = cpuRow.locator('[data-system-monitor-core]')
    await expect(bars).toHaveCount(cores)
    const values = await cpuRow.locator('[data-core-percent]').evaluateAll((nodes) => nodes.map((node) => Number(node.getAttribute('data-core-percent'))))
    expect(values.every((value) => Number.isFinite(value) && value >= 0 && value <= 100)).toBe(true)
    const total = Number((await cpuRow.locator('[data-system-monitor-value]').first().innerText()).replace('%', ''))
    expect(total).toBeGreaterThanOrEqual(0)
    expect(total).toBeLessThanOrEqual(100)
    // the whole is the mean of the cores (same window, equal-length samples) — within rounding and sampling skew
    const mean = values.reduce((sum, value) => sum + value, 0) / values.length
    expect(Math.abs(mean - total)).toBeLessThan(8)
})

test('T217 cbbb5d7d · 5dec4dad · 9b88d500: shortcut hints and ⌘⇧S', async () => {
    test.setTimeout(150_000)
    const remapped = { key: 'U', modifiers: ['mod', 'shift'] as ('mod' | 'shift' | 'alt')[], code: 'u' }
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w-t217d', name: 'T217 keys', sessions: [{ id: 's-t217-k1', name: 'T217 one' }, { id: 's-t217-k2', name: 'T217 two' }] }],
        { settings: { keyboard: { scrollShortcuts: true, showScrollButtons: true, shortcuts: { ...DEFAULT_SHORTCUTS, renameSession: remapped } } } }
    )
    const { page, app } = ctx
    await resizeMainWindow(app, 1280, 800)
    await page.locator('[data-session-item="s-t217-k1"]').first().click()
    await page.locator('[data-session-item="s-t217-k2"]').first().click()

    // cbbb5d7d: the Settings search box says its key
    await page.locator('button[title^="Settings"]').first().click()
    const settingsSearch = page.getByTestId('settings-search')
    const settingsKey = `${CMD}${MAC ? '' : '+'}F`
    await expect.soft(settingsSearch).toHaveAttribute('placeholder', `Search (${settingsKey})`)
    expect.soft(await settingsSearch.getAttribute('title')).toContain(`(${settingsKey})`)
    await page.keyboard.press('Meta+,')
    await expect.soft(settingsSearch).toHaveCount(0)

    // 5dec4dad: the sidebar search button says ⌘⇧S, and the key opens the box with the cursor in it
    const searchButton = page.getByTestId('sidebar-search-toggle')
    const searchKeys = keycaps([CMD, MAC ? '⇧' : 'Shift'], 'S')
    expect.soft(await searchButton.getAttribute('title')).toBe(`Search projects and sessions (${searchKeys})`)
    await expect.soft(page.getByTestId('sidebar-search-input')).toHaveCount(0)
    await page.locator('[data-session-item="s-t217-k1"]').first().click()
    await page.keyboard.press('Meta+Shift+S')
    await expect.soft(page.getByTestId('sidebar-search-input')).toBeFocused()
    // (a soft miss above must not hang here: the earlier checks are soft so a before-capture reaches the menus)
    await page.getByTestId('sidebar-search-input').fill('two', { timeout: 3_000 }).catch(() => undefined)
    // asked again with the cursor elsewhere: back in the box, text selected, nothing lost
    await page.locator('[data-session-tab="s-t217-k1"]').click()
    await page.keyboard.press('Meta+Shift+S')
    await expect.soft(page.getByTestId('sidebar-search-input')).toBeFocused()
    await expect.soft(page.getByTestId('sidebar-search-input')).toHaveValue('two')
    await page.keyboard.press('Escape')
    await expect.soft(page.getByTestId('sidebar-search-input')).toHaveCount(0)
    // from a closed sidebar: it opens, and the search is open with the cursor in it
    await page.keyboard.press('Meta+b')
    await expect.soft(page.getByTestId('sidebar-header')).toHaveCount(0)
    await page.keyboard.press('Meta+Shift+S')
    await expect.soft(page.getByTestId('sidebar-search-input')).toBeFocused({ timeout: 5_000 })
    await page.keyboard.press('Escape')

    // the sidebar is open for the menus (a miss above leaves it closed)
    if ((await page.getByTestId('sidebar-header').count()) === 0) await page.keyboard.press('Meta+b')
    await page.keyboard.press('Escape')
    // 9b88d500: the tab menu (a preview tab: open the session again so it has its tab)
    await page.locator('[data-session-item="s-t217-k2"]').first().click()
    await page.locator('[data-session-tab="s-t217-k2"]').click({ button: 'right' })
    const tabMenu = page.locator('[data-session-tab-menu="s-t217-k2"]')
    await expect(tabMenu).toBeVisible()
    await shot(page, 't217-6-tab-menu')
    // the person's own binding, not the default (⌘R)
    await expect(tabMenu.locator('[data-tab-menu-item="rename"] [data-menu-shortcut]')).toHaveText(keycaps([CMD, MAC ? '⇧' : 'Shift'], 'U'))
    await expect(tabMenu.locator('[data-tab-menu-item="end-session"] [data-menu-shortcut]')).toHaveText(keycaps([CMD], 'W'))
    // items that have no shortcut show none
    await expect(tabMenu.locator('[data-tab-menu-item="close-others"] [data-menu-shortcut]')).toHaveCount(0)
    await expect(tabMenu.locator('[data-tab-menu-item="side-by-side"] [data-menu-shortcut]')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(tabMenu).toHaveCount(0)

    // 9b88d500: the sidebar row menu
    await page.locator('[data-session-item="s-t217-k2"]').first().click({ button: 'right' })
    const rowMenu = page.locator('[data-sidebar-menu="session"]')
    await expect(rowMenu).toBeVisible()
    await shot(page, 't217-7-row-menu')
    const keysIn = (label: string) => rowMenu.locator('button', { hasText: label }).first().locator('[data-menu-shortcut]')
    await expect(keysIn('Clear Terminal')).toHaveText(keycaps([CMD], 'K'))
    await expect(keysIn('Rename')).toHaveText(keycaps([CMD, MAC ? '⇧' : 'Shift'], 'U'))
    await expect(keysIn('Delete')).toHaveText(keycaps([CMD], 'W'))
    await expect(keysIn('Copy Name')).toHaveCount(0)
    // nothing runs off the menu's edge
    const menuBox = (await rowMenu.boundingBox())!
    for (const item of await rowMenu.locator('button').all()) {
        const itemBox = (await item.boundingBox())!
        expect(itemBox.x + itemBox.width).toBeLessThanOrEqual(menuBox.x + menuBox.width + 1)
    }
})
