import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult, resizeMainWindow } from './helpers'
import { focusedFrameUrl, focusablePlugin, pluginConfig, pluginFrame, recordFrameKeys, sendKey, takeFrameKeys } from './pluginFrameKeys'

/**
 * T467 — the app's shortcuts with the keys inside a plugin's tab (147a14f2). The frame is another process: before,
 * the renderer saw none of its presses and only ⌘W was handed over by main.
 *
 *  - the focus is in the plugin's frame (main's `focusedFrame` says so) before every press
 *  - ⌘B closes the sidebar once and opens it again once (no double firing); ⌘4 brings the Board tab in front;
 *    ⌘⇧W (Close Tab) closes the plugin's tab (docs/found-defects.md 12-01)
 *  - the page keeps its keys: letters, ⌘A ⌘C ⌘V ⌘Z, ←, Enter, Esc pass main untouched and nothing is handed to the
 *    renderer; so do the keys for the session hidden under the tab (⌘J ⌘K ⌘F ⌘R ⌥⌘C — #357 review); the tab stays in front after its Esc. ⌘W still takes the old way (main asks for the tab to close)
 *
 *  - a split under the plugin's tab (#357 review 2·3): ⌘[ ⌘] send the tab back and step between the panes — the
 *    layout stays, a session outside the split does not replace a pane; ⌘` is the page's
 *
 * Keys go in through main (`webContents.sendInputEvent`, as T54 / T209) and main records what it did with each — those
 * keys stop at the main frame's widget, so the page's own keydown log cannot tell. The macOS menu's path is not this test's.
 * Fails on the code before this change at main's record: ⌘B is not kept from the frame (prevented false) and nothing is
 * handed over — the sidebar itself toggles there too, since `sendInputEvent` keys reach the main frame's renderer. T467_SHOTS=<dir> saves captures.
 */

const SESSION = '46700000-0000-4000-8000-000000000001'
const SECOND = '46700000-0000-4000-8000-000000000002'
const THIRD = '46700000-0000-4000-8000-000000000003'

let result: LaunchResult | null = null
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
})

async function shot(page: Page, name: string): Promise<void> {
    const dir = process.env.T467_SHOTS
    if (!dir) return
    fs.mkdirSync(dir, { recursive: true })
    await page.waitForTimeout(300)
    await page.screenshot({ path: path.join(dir, `${name}.png`) })
}

test('T467 keys in a plugin tab: the app\'s shortcuts act once, the page keeps its own keys', async () => {
    test.setTimeout(150_000)
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't467-')))
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const plugin = focusablePlugin(home)
    result = await launchAppWithWorkspaces([{ id: 'w-t467', name: 'T467 project', path: project, sessions: [{ id: SESSION, name: 'T467 shell' }, { id: THIRD, name: 'T467 third' }, { id: SECOND, name: 'T467 second' }] }], { config: pluginConfig(plugin), settings: { previewSessionTabs: false } })
    const run = result
    const { app, page } = run
    await resizeMainWindow(app, 1400, 900)
    await page.locator(`[data-session-item="${SESSION}"]`).first().click()

    const pageTab = page.locator('[data-page-tab="hello-todos"]')
    const tabFrame = page.frameLocator('[data-plugin-tab-page="hello-todos"] [data-plugin-frame="hello-todos"]')
    const openTab = async (): Promise<void> => {
        await page.getByTestId('plugins-header-button').click()
        await page.locator('[data-plugin-tab-open="hello-todos"]').click()
        await expect(pageTab).toHaveAttribute('data-active', 'true')
        await expect(tabFrame.locator('[data-todo="t1"]')).toHaveText('Write the release notes', { timeout: 10_000 })
    }
    const focusFrame = async (): Promise<void> => {
        await tabFrame.locator('#plugin-input').click()
        await pluginFrame(page).evaluate(() => (document.getElementById('plugin-input') as HTMLInputElement).focus())
        await expect.poll(() => focusedFrameUrl(run)).toMatch(/^climanager-plugin:/)
    }
    const sidebar = page.getByTestId('sidebar-header')

    await openTab()
    await recordFrameKeys(run)
    await focusFrame()
    await shot(page, 't467-1-tab-focused')

    // ---- the page's own keys: letters, ⌘A ⌘C ⌘V ⌘Z, ←, Enter, Esc — main lets them all through, hands nothing over ----
    for (const [keyCode, mods] of [['h', []], ['i', []], ['a', ['meta']], ['c', ['meta']], ['v', ['meta']], ['z', ['meta']], ['Left', []], ['Left', ['meta']], ['Return', []], ['Escape', []]] as const) {
        await sendKey(run, keyCode, [...mods])
    }
    const own = await takeFrameKeys(run)
    expect(own.keys).toHaveLength(10)
    expect(own.keys.filter((key) => key.prevented)).toEqual([])
    expect(own.sends).toEqual([])
    // Esc was the page's: the tab is still in front
    await expect(pageTab).toHaveAttribute('data-active', 'true')
    await expect(sidebar).toHaveCount(1)

    // ---- ⌘B: once, then once back ----
    await focusFrame()
    await sendKey(run, 'b', ['meta'])
    await expect(sidebar).toHaveCount(0)
    await page.waitForTimeout(400)
    await expect(sidebar).toHaveCount(0)
    await shot(page, 't467-2-sidebar-closed')
    await expect.poll(() => focusedFrameUrl(run)).toMatch(/^climanager-plugin:/)
    await sendKey(run, 'b', ['meta'])
    await expect(sidebar).toHaveCount(1)
    await page.waitForTimeout(400)
    await expect(sidebar).toHaveCount(1)
    const toggles = await takeFrameKeys(run)
    expect(toggles.keys.map((key) => key.prevented)).toEqual([true, true])
    expect(toggles.sends).toEqual(['plugin-frame-shortcut:b', 'plugin-frame-shortcut:b'])

    // ---- ⌘4: the Board tab ----
    await focusFrame()
    await sendKey(run, '4', ['meta'])
    await expect(page.locator('[data-page-tab="app:board"]')).toHaveAttribute('data-active', 'true')
    await shot(page, 't467-3-board')

    // ---- ⌘⇧W: the plugin's tab closes, the window stays ----
    await pageTab.click()
    await expect(pageTab).toHaveAttribute('data-active', 'true')
    await focusFrame()
    const windows = app.windows().length
    await sendKey(run, 'W', ['meta', 'shift'])
    await expect(pageTab).toHaveCount(0)
    expect(app.windows().length).toBe(windows)

    // ---- ⌘W still goes the old way: main asks for the tab to close ----
    await openTab()
    await focusFrame()
    await takeFrameKeys(run)
    // keys for the session hidden under the tab (#357 review): ⌘J ⌘K ⌘F ⌘R ⌥⌘C stay the page's — main lets them through.
    // (`sendInputEvent` keys main lets through land in the main frame's renderer, not the page: what the app then does
    // with them is this test's artefact, so this comes last, before ⌘W.)
    for (const [keyCode, mods] of [['j', ['meta']], ['k', ['meta']], ['f', ['meta']], ['r', ['meta']], ['c', ['meta', 'alt']]] as const) {
        await sendKey(run, keyCode, [...mods])
    }
    const hidden = await takeFrameKeys(run)
    expect(hidden.keys.map((key) => key.prevented)).toEqual([false, false, false, false, false])
    expect(hidden.sends).toEqual([])
    await focusFrame()
    await takeFrameKeys(run)
    await sendKey(run, 'w', ['meta'])
    await expect(pageTab).toHaveCount(0)
    expect((await takeFrameKeys(run)).sends).toEqual(['plugin-frame-close-key:'])
    expect(app.windows().length).toBe(windows)

    // ---- a split under the plugin's tab (#357 review 2·3): ⌘[ ⌘] send the tab back and step the panes; ⌘` is the page's ----
    await page.locator(`[data-session-item="${SECOND}"]`).first().click()
    await page.locator(`[data-session-tab="${SESSION}"]`).click({ button: 'right' })
    await page.locator('[data-tab-menu-item="side-by-side"]').click()
    await expect(page.locator(`[data-session-id="${SESSION}"] .xterm`)).toBeVisible()
    await expect(page.locator(`[data-session-id="${SECOND}"] .xterm`)).toBeVisible()
    await openTab()
    await focusFrame()
    await takeFrameKeys(run)
    for (const direction of [']', '[', ']'] as const) {
        await sendKey(run, direction, ['meta'])
        expect((await takeFrameKeys(run)).sends).toEqual([`plugin-frame-shortcut:${direction}`])
        // the page goes back and the split stays as it was: the third session (outside it) does not replace a pane
        await expect(pageTab).not.toHaveAttribute('data-active', 'true')
        await expect(page.locator(`[data-session-id="${SESSION}"] .xterm`)).toBeVisible()
        await expect(page.locator(`[data-session-id="${SECOND}"] .xterm`)).toBeVisible()
        await expect(page.locator(`[data-session-id="${THIRD}"] .xterm`)).toBeHidden()
        await openTab()
        await focusFrame()
        await takeFrameKeys(run)
    }
    await sendKey(run, '`', ['meta'])
    const splitKey = await takeFrameKeys(run)
    expect(splitKey.keys.map((key) => key.prevented)).toEqual([false])
    expect(splitKey.sends).toEqual([])
    expect(run.pageErrors).toEqual([])
})
