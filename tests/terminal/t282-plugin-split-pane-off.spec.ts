import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { activateSession, closeApp, launchAppWithWorkspaces, LaunchResult, resizeMainWindow } from './helpers'
import { pluginsKeptAfterFailedRestart, pluginsWithPanel, type PluginStatus, type PluginsOverview } from '../../src/shared/plugins'
import { pluginPanesToClose, splitAfterRemoveAll, type DocPane } from '../../src/renderer/src/utils/docPanes'

/**
 * T282 — a plugin's split pane closes when its plugin can no longer show a panel, as its tab does (report 6e3257ff,
 * QA 12-03). Before, turning the global switch off left the pane with a page that could no longer load, and opening
 * the panel again after turning it back on made a second pane.
 *
 *  - unit (Electron-free): `pluginsWithPanel` (the rule tabs and panes share), `pluginPanesToClose`,
 *    `splitAfterRemoveAll` (several panes from one layout — not one by one from a stale one)
 *  - app: the global switch off (Plugins tab) → the pane closes, the Plugins tab stays in front with the switch focused;
 *    on again → one pane; the plugin's own switch (Settings) and Remove close it too; Restart does not
 *
 * Fails on the code before this change: the pane is still there after the switch. T282_SHOTS=<dir> saves captures.
 */

const FIXTURE = path.resolve(__dirname, '../fixtures/plugins/hello-todos')

function status(id: string, state: PluginStatus['state'], panel = true): PluginStatus {
    return {
        id,
        name: id,
        version: '1.0.0',
        description: '',
        source: { kind: 'folder', path: `/p/${id}` },
        enabled: state !== 'off',
        state,
        reason: null,
        panel: panel ? { title: id } : null,
        mentions: null,
        log: []
    } as unknown as PluginStatus
}

test.describe('T282 unit', () => {
    test('pluginsWithPanel: global switch on, a panel, running or ready', () => {
        const overview: PluginsOverview = {
            enabled: true,
            plugins: [status('run', 'running'), status('ready', 'ready'), status('off', 'off'), status('crashed', 'crashed'), status('broken', 'broken'), status('incompatible', 'incompatible'), status('nopanel', 'running', false)]
        }
        expect([...pluginsWithPanel(overview)].sort()).toEqual(['ready', 'run'])
        expect([...pluginsWithPanel({ ...overview, enabled: false })]).toEqual([])
        expect([...pluginsWithPanel({ enabled: true, plugins: [] })]).toEqual([])
    })

    test('pluginsKeptAfterFailedRestart: a held plugin stays only while broken or incompatible', () => {
        const overview: PluginsOverview = {
            enabled: true,
            plugins: [status('broken', 'broken'), status('incompatible', 'incompatible'), status('off', 'off'), status('crashed', 'crashed'), status('run', 'running'), status('free', 'broken')]
        }
        const held = new Set(['broken', 'incompatible', 'off', 'crashed', 'run', 'gone'])
        expect([...pluginsKeptAfterFailedRestart(overview, held)].sort()).toEqual(['broken', 'incompatible'])
        // not held (its Restart was not pressed in its pane) → closes as before
        expect(pluginsKeptAfterFailedRestart(overview, held).has('free')).toBe(false)
        // the global switch off closes even a held one
        expect([...pluginsKeptAfterFailedRestart({ ...overview, enabled: false }, held)]).toEqual([])
        expect([...pluginsKeptAfterFailedRestart(overview, new Set())]).toEqual([])
    })

    test('pluginPanesToClose: only plugin panes whose plugin cannot show', () => {
        const panes = new Map<string, DocPane>([
            ['doc:1', { path: '', source: false, plugin: { id: 'a', title: 'A' } }],
            ['doc:2', { path: '/r.html', source: false }],
            ['doc:3', { path: '', source: false, plugin: { id: 'b', title: 'B' } }],
            ['doc:4', { path: '', source: false, plugin: { id: 'a', title: 'A' } }]
        ])
        const ids = ['s1', 'doc:1', 'doc:2', 'doc:3', 'doc:4']
        expect(pluginPanesToClose(ids, panes, new Set(['a', 'b']))).toEqual([])
        expect(pluginPanesToClose(ids, panes, new Set(['b']))).toEqual(['doc:1', 'doc:4'])
        expect(pluginPanesToClose(ids, panes, new Set())).toEqual(['doc:1', 'doc:3', 'doc:4'])
        // a pane id the map has forgotten is not a plugin's
        expect(pluginPanesToClose(['doc:9'], panes, new Set())).toEqual([])
    })

    test('splitAfterRemoveAll: several panes from one layout', () => {
        // two plugin panes beside two sessions: both leave, the sessions stay as a split
        expect(splitAfterRemoveAll(['s1', 'doc:1', 's2', 'doc:2'], 3, ['doc:1', 'doc:2'], null)).toEqual({ kind: 'layout', sessionIds: ['s1', 's2'], activeIndex: 1 })
        // one session left: its single view
        expect(splitAfterRemoveAll(['s1', 'doc:1', 'doc:2'], 0, ['doc:1', 'doc:2'], null)).toEqual({ kind: 'single', sessionId: 's1' })
        // only plugin panes: back to the session they were put beside, or none
        expect(splitAfterRemoveAll(['doc:1', 'doc:2'], 1, ['doc:1', 'doc:2'], 's9')).toEqual({ kind: 'single', sessionId: 's9' })
        expect(splitAfterRemoveAll(['doc:1', 'doc:2'], 1, ['doc:1', 'doc:2'], null)).toEqual({ kind: 'none' })
        // a document pane is kept; an id not in the split is ignored
        expect(splitAfterRemoveAll(['s1', 'doc:1', 'doc:2'], 2, ['doc:2', 'doc:7'], null)).toEqual({ kind: 'layout', sessionIds: ['s1', 'doc:1'], activeIndex: 1 })
        expect(splitAfterRemoveAll(['s1', 's2'], 1, [], null)).toEqual({ kind: 'layout', sessionIds: ['s1', 's2'], activeIndex: 1 })
    })
})

let result: LaunchResult | null = null
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
})

async function shot(page: Page, name: string): Promise<void> {
    const dir = process.env.T282_SHOTS
    if (!dir) return
    fs.mkdirSync(dir, { recursive: true })
    await page.waitForTimeout(300)
    await page.screenshot({ path: path.join(dir, `${name}.png`) })
}

test('T282 a plugin split pane closes with its plugin: global switch, its own switch, Remove; on again → one pane', async () => {
    test.setTimeout(150_000)
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't282-')))
    const project = path.join(home, 'project')
    const plugin = path.join(home, 'plugin')
    fs.mkdirSync(project)
    fs.cpSync(FIXTURE, plugin, { recursive: true })
    const sessionId = '28200000-0000-4000-8000-000000000001'
    result = await launchAppWithWorkspaces([{ id: 'w-t282', name: 'T282 project', path: project, sessions: [{ id: sessionId, name: 'T282 shell' }] }], {
        config: { plugins: { enabled: true, list: [{ id: 'hello-todos', source: { kind: 'folder', path: plugin }, dir: plugin, enabled: true, installedAt: 1 }] } }
    })
    const { app, page } = result
    await resizeMainWindow(app, 1400, 900)
    const pane = page.locator('[data-plugin-pane="hello-todos"]')
    const todo = page.frameLocator('[data-plugin-pane="hello-todos"] [data-plugin-frame="hello-todos"]').locator('[data-todo="t1"]')
    const pluginsTab = page.locator('[data-page-tab="app:plugins"]')
    const pluginsPage = page.locator('[data-plugins-page]')
    const terminal = page.locator(`[data-session-id="${sessionId}"]`)

    const openPanel = async (): Promise<void> => {
        await page.getByTestId('plugins-header-button').click()
        await page.locator('[data-plugin-panel-open="hello-todos"]').click()
        await expect(pane).toHaveCount(1)
        await expect(todo).toHaveText('Write the release notes', { timeout: 10_000 })
    }
    const openPluginsTab = async (): Promise<void> => {
        await page.getByTestId('plugins-header-button').click()
        await page.locator('[data-plugins-manage]').click()
        await expect(pluginsTab).toHaveAttribute('data-active', 'true')
    }

    // ---- the global switch off in the Plugins tab: the pane closes, the tab stays in front ----------
    await activateSession(page, 'T282 shell')
    await expect(terminal).toBeVisible()
    await openPanel()
    await expect(page.locator('[data-doc-pane]')).toHaveCount(1)
    await expect(terminal, 'the session beside the pane').toBeVisible()
    await shot(page, 'pane-open')
    await openPluginsTab()
    const global = pluginsPage.getByTestId('plugins-global')
    await global.click()
    await expect(global).toHaveAttribute('aria-checked', 'false')
    await expect(pane, 'the pane closes with the global switch').toHaveCount(0, { timeout: 5_000 })
    await expect(pluginsTab, 'the Plugins tab stays in front').toHaveAttribute('data-active', 'true')
    await expect(global, 'the switch keeps the focus').toBeFocused()
    await shot(page, 'global-off')
    // back to the session: its single view, no split left
    await page.keyboard.press('Escape')
    await expect(pluginsTab).not.toHaveAttribute('data-active', 'true')
    await expect(page.locator('[data-doc-pane]')).toHaveCount(0)
    await expect(terminal).toBeVisible()

    // ---- on again: opening the panel makes one pane -------------------------------------------------
    await pluginsTab.click()
    await global.click()
    await expect(pluginsPage.locator('[data-plugin-row="hello-todos"]')).toHaveAttribute('data-state', 'running')
    await page.keyboard.press('Escape')
    await openPanel()
    await page.waitForTimeout(500)
    await expect(pane, 'one pane, not two').toHaveCount(1)
    await shot(page, 'reopened')

    // ---- Restart keeps the pane ----------------------------------------------------------------------
    await pane.getByTestId('plugin-pane-restart').click()
    await expect(pane.getByTestId('plugin-pane-restart')).not.toHaveAttribute('data-state', 'restarting', { timeout: 10_000 })
    await expect(todo).toHaveText('Write the release notes', { timeout: 10_000 })
    await expect(pane).toHaveCount(1)

    // ---- the pane's own Restart fails (a broken manifest): the pane stays and says why (fb-1201 r3) ----------
    const manifestFile = path.join(plugin, 'climanager-plugin.json')
    const manifest = fs.readFileSync(manifestFile, 'utf8')
    fs.writeFileSync(manifestFile, '{ not json')
    const restart = pane.getByTestId('plugin-pane-restart')
    await restart.click()
    await expect(restart).toHaveAttribute('data-state', 'failed', { timeout: 10_000 })
    await expect(restart).toHaveAttribute('title', /^Restart failed: /)
    await page.waitForTimeout(800)
    await expect(pane, 'a failed Restart keeps its pane').toHaveCount(1)
    await shot(page, 'restart-failed')

    // ---- the plugin's own switch in Settings — closes the pane, even the failed one ------------------
    await page.locator('button[title^="Settings"]').first().click()
    const modal = page.locator('.w-\\[800px\\]')
    await modal.getByTestId('settings-category-plugins').click()
    const row = modal.locator('[data-plugin-row="hello-todos"]')
    await row.getByTestId('plugin-toggle').click()
    await expect(row).toHaveAttribute('data-state', 'off')
    await expect(pane, 'the pane closes with its plugin').toHaveCount(0, { timeout: 5_000 })
    fs.writeFileSync(manifestFile, manifest)
    await row.getByTestId('plugin-toggle').click()
    await expect(row).toHaveAttribute('data-state', 'running')
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(modal).toHaveCount(0)

    // ---- the pane alone in the split (its session taken out), then off: the screen goes back to the session
    // underneath, yet the Plugins tab the person switched it off in stays in front ----------------------------
    await openPanel()
    await page.locator(`[data-pane-header="${sessionId}"] button[title="Remove from split"]`).first().click()
    await expect(page.locator('[data-doc-pane]')).toHaveCount(1)
    await expect(terminal).toBeHidden()
    await openPluginsTab()
    await global.click()
    await expect(global).toHaveAttribute('aria-checked', 'false')
    await expect(pane).toHaveCount(0, { timeout: 5_000 })
    await page.waitForTimeout(500)
    await expect(pluginsTab, 'the Plugins tab stays in front when the session comes back on screen').toHaveAttribute('data-active', 'true')
    // the session coming back may reach for the keyboard; the page tab keeps it (usePageTabFocus brings it to the page)
    expect(await page.evaluate(() => Boolean(document.activeElement?.closest('[data-plugins-page]'))), 'the keyboard stays in the Plugins tab').toBe(true)
    await page.keyboard.press('Escape')
    await expect(terminal, 'the session the pane was put beside').toBeVisible()
    await pluginsTab.click()
    await global.click()
    await expect(pluginsPage.locator('[data-plugin-row="hello-todos"]')).toHaveAttribute('data-state', 'running')
    await page.keyboard.press('Escape')

    // ---- Remove ---------------------------------------------------------------------------------------
    await openPanel()
    await openPluginsTab()
    const remove = pluginsPage.locator('[data-plugin-row="hello-todos"]').getByTestId('plugin-remove')
    await remove.click()
    await expect(remove).toHaveAttribute('data-state', 'confirm')
    await remove.click()
    await expect(pluginsPage.locator('[data-plugin-row="hello-todos"]')).toHaveCount(0)
    await expect(pane, 'the pane closes when the plugin is removed').toHaveCount(0, { timeout: 5_000 })
    await expect(pluginsTab).toHaveAttribute('data-active', 'true')
    // the folder stays
    expect(fs.existsSync(path.join(plugin, 'climanager-plugin.json'))).toBe(true)
})
