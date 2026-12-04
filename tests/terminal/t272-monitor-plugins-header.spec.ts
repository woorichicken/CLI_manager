import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow, waitForBufferText, type LaunchResult, REPO_ROOT } from './helpers'

/**
 * T272 — fb-1203, three small header reports in one app run.
 *
 * b5891d5d «이것도 탭으로»: the header's System Monitor button opens an app tab (`app:monitor`, the popover is gone),
 * the same meters and the status command's queues; again in front → it goes back. The status command still runs only
 * when the page comes to the front or on Refresh: never on a timer, never while the tab is behind.
 *
 * 49215849 «탭으로 열기도» (pin: Settings › Plugins › the Browse heading): «Open in a tab» moves Settings › Plugins to
 * an app tab and closes Settings; with an unsaved edit elsewhere in Settings, Settings stays open (the edit is not
 * dropped) and the tab opens behind. The plugin menu's «Manage plugins…» opens the same tab. Browse starts closed.
 *
 * 0027b93a «양 옆 높이가 맞았으면» (pin: the checklist chip): every control in the main header's right row is the
 * chip's height (28px) and on its middle line — the Terminal | Chat toggle, the plugin's letter button, the plugin
 * menu, the parent-session button and the icon buttons. The heights are written to `results/<label>/t272-header.json`.
 *
 * Fails on the code before this change: the button opens a popover, Settings has no «Open in a tab», and the toggle
 * (23px), the plugin letter (20px) and the icon buttons (32px) differ from the chip (28px).
 * FB1203_SHOTS=<dir> + FB1203_LABEL save the header crop, the monitor tab and the plugins tab.
 */

const SHOTS = process.env.FB1203_SHOTS
const LABEL = process.env.FB1203_LABEL ?? 'after'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const PLUGIN_FIXTURE = path.join(REPO_ROOT, 'tests/fixtures/plugins/hello-todos')
const STATUS_FIXTURES = path.join(REPO_ROOT, 'tests', 'terminal', 'fixtures', 'status-command')
const CLAUDE_ID = '00000000-0000-4000-8000-0000000c2720'
const PARENT = 't272-parent'
const CLAUDE = 't272-claude'

let ctx: LaunchResult | null = null
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
})

async function shot(page: Page, name: string, clip?: { x: number; y: number; width: number; height: number }): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(300)
    await page.screenshot({ path: path.join(SHOTS, `${LABEL}-${name}-1280.png`), ...(clip ? { clip } : {}) })
}

const runs = (log: string): number => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).length : 0)

test('T272 System Monitor tab · Plugins tab · header controls at the chip height', async () => {
    test.setTimeout(240_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t272-'))
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const pluginDir = path.join(home, 'plugins', 'hello-todos')
    fs.cpSync(PLUGIN_FIXTURE, pluginDir, { recursive: true })
    const claudeDir = path.join(home, 'claude')
    const transcript = path.join(claudeDir, 'projects', 'x', `${CLAUDE_ID}.jsonl`)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.writeFileSync(transcript, '')
    const runLog = path.join(home, 'status-runs.log')
    const now = Date.now()
    ctx = await launchAppWithWorkspaces(
        [{
            id: 'w-t272',
            name: 'T272 project',
            path: project,
            sessions: [
                { id: PARENT, name: 'T272 lead' },
                { id: CLAUDE, name: 'T272 Claude', cliSessionId: CLAUDE_ID, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript}` }
            ]
        }],
        {
            settings: {
                showHomeWorkspace: false,
                statusCommand: `STATUS_FIXTURE_LOG="${runLog}" "${process.execPath}" "${path.join(STATUS_FIXTURES, 'report.cjs')}"`
            },
            env: { CLAUDE_CONFIG_DIR: claudeDir },
            config: {
                sessionRelations: [{ from: PARENT, to: CLAUDE, kind: 'opened', at: 1 }],
                checklists: [{
                    id: 'c-t272', title: 'T272 release', workspaceId: 'w-t272', createdAt: now, updatedAt: now, client: 'app',
                    items: [{ id: 'i1', text: 'one', createdAt: now, doneAt: now }, { id: 'i2', text: 'two', createdAt: now }]
                }],
                plugins: { enabled: true, list: [{ id: 'hello-todos', source: { kind: 'folder' }, dir: pluginDir, enabled: true, installedAt: now }] }
            }
        }
    )
    const { page, app } = ctx
    await resizeMainWindow(app, 1280, 800)
    await waitForBufferText(page, CLAUDE, 'Claude Code (mock)', 20_000)
    await page.getByText('T272 Claude', { exact: true }).first().click()

    // ---- 0027b93a: the header row
    const chip = page.getByTestId('checklist-chip')
    await expect(chip).toBeVisible({ timeout: 15_000 })
    await expect(page.getByTestId('view-toggle')).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('[data-plugin-header-button="hello-todos"]')).toBeVisible({ timeout: 20_000 })
    const parts: Record<string, string> = {
        chip: '[data-testid="checklist-chip"]',
        viewToggle: '[data-testid="view-toggle"]',
        pluginLetter: '[data-plugin-header-button="hello-todos"] > span',
        pluginMenu: '[data-testid="plugins-header-button"]',
        related: '[data-related-button]',
        parentSession: '[data-parent-session]',
        searchFiles: 'button[title^="Search Files"]',
        sourceControl: 'button[title="Source Control"]',
        reviewDiff: 'button[title="Review Diff"]',
        loop: 'button[title="Open Loop Dashboard"]',
        systemMonitor: 'button[title="System Monitor"]',
        settings: 'button[title^="Settings"]'
    }
    const boxes = await page.evaluate((selectors) => {
        const out: Record<string, { height: number; middle: number } | null> = {}
        for (const [name, selector] of Object.entries(selectors)) {
            const el = document.querySelector<HTMLElement>(selector)
            const box = el?.getBoundingClientRect()
            out[name] = box && box.height > 0 ? { height: Math.round(box.height * 10) / 10, middle: Math.round((box.top + box.height / 2) * 10) / 10 } : null
        }
        return out
    }, parts)
    const results = path.join(REPO_ROOT, 'tests', 'terminal', 'results', LABEL)
    fs.mkdirSync(results, { recursive: true })
    fs.writeFileSync(path.join(results, 't272-header.json'), JSON.stringify(boxes, null, 2))
    await shot(page, 'header', { x: 380, y: 0, width: 900, height: 60 })
    const chipBox = boxes.chip!
    expect(chipBox.height).toBe(28)
    // soft: the rest of the run still captures the old build's popover for the review page
    for (const [name, box] of Object.entries(boxes)) {
        expect.soft(box, `${name} is in the header`).not.toBeNull()
        expect.soft(box?.height, `${name} height`).toBe(chipBox.height)
        expect.soft(Math.abs((box?.middle ?? 0) - chipBox.middle), `${name} middle line`).toBeLessThanOrEqual(1)
    }

    // ---- b5891d5d: System Monitor as a tab
    expect(runs(runLog), 'nothing ran before anyone looked').toBe(0)
    await page.locator('button[title="System Monitor"]').click()
    await expect(page.getByText('Uptime', { exact: true })).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('[data-status-source="heavy"]')).toBeVisible({ timeout: 15_000 })
    await shot(page, 'monitor-tab')
    const monitorTab = page.locator('[data-page-tab="app:monitor"]')
    await expect(monitorTab).toHaveAttribute('data-active', 'true')
    const monitor = page.locator('[data-system-monitor-page]')
    await expect(monitor.getByText('Uptime', { exact: true })).toBeVisible()
    await expect(page.locator('div.fixed', { hasText: 'Uptime' }), 'no popover any more').toHaveCount(0)
    expect(runs(runLog)).toBe(1)
    // a page for reading (#261 review): the meters and the queues side by side, wider than the popover was
    await expect(page.locator('[data-system-monitor-panel]')).toHaveAttribute('data-columns', '2')
    const meters = (await page.locator('[data-system-monitor-meters]').boundingBox())!
    const queues = (await page.locator('[data-system-monitor-queues]').boundingBox())!
    expect(meters.width).toBeGreaterThan(380)
    expect(queues.x).toBeGreaterThanOrEqual(meters.x + meters.width)
    // Esc goes back to the session tab, the tab stays in the row
    await page.keyboard.press('Escape')
    await expect(monitorTab).not.toHaveAttribute('data-active', 'true')
    await expect(monitorTab).toHaveCount(1)
    expect(runs(runLog)).toBe(1)
    // a 900 window with the sidebar open (#261 review N1): the page decides, not the window — one column, cards ≥ 380
    await resizeMainWindow(app, 900, 800)
    await page.locator('button[title="System Monitor"]').click()
    await expect(monitorTab).toHaveAttribute('data-active', 'true')
    // N2: it comes to the front in the layout it keeps — known before the command answers
    await expect(page.locator('[data-system-monitor-panel]')).toHaveAttribute('data-ready', 'true')
    await expect.poll(() => runs(runLog), { timeout: 10_000 }).toBe(2)
    await expect(page.locator('[data-status-source="heavy"]')).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('[data-system-monitor-panel]')).toHaveAttribute('data-columns', '1')
    await expect(monitor.getByText('Uptime', { exact: true })).toBeVisible({ timeout: 15_000 })
    const narrowMeters = (await page.locator('[data-system-monitor-meters]').boundingBox())!
    const narrowQueues = (await page.locator('[data-system-monitor-queues]').boundingBox())!
    expect(narrowMeters.width).toBeGreaterThanOrEqual(380)
    expect(narrowQueues.width).toBeGreaterThanOrEqual(380)
    expect(narrowQueues.y, 'the queues go under the meters').toBeGreaterThanOrEqual(narrowMeters.y + narrowMeters.height)
    const pageBox = (await monitor.boundingBox())!
    expect(narrowQueues.x + narrowQueues.width).toBeLessThanOrEqual(pageBox.x + pageBox.width)
    await shot(page, 'monitor-tab-900')
    await resizeMainWindow(app, 1280, 800)
    await expect(page.locator('[data-system-monitor-panel]')).toHaveAttribute('data-columns', '2')
    // behind the sessions: nothing runs
    await page.locator(`[data-session-tab="${CLAUDE}"]`).click()
    await expect(monitorTab).not.toHaveAttribute('data-active', 'true')
    await page.waitForTimeout(2500)
    expect(runs(runLog)).toBe(2)
    // the button again: to the front, read once more; again: back to the session
    await page.locator('button[title="System Monitor"]').click()
    await expect(monitorTab).toHaveAttribute('data-active', 'true')
    await expect.poll(() => runs(runLog), { timeout: 10_000 }).toBe(3)
    await page.locator('[data-system-monitor-page] button[title="Refresh"]').click()
    await expect.poll(() => runs(runLog), { timeout: 10_000 }).toBe(4)
    await page.waitForTimeout(2500)
    expect(runs(runLog), 'no timer').toBe(4)
    await page.locator('button[title="System Monitor"]').click()
    await expect(monitorTab).not.toHaveAttribute('data-active', 'true')
    await page.locator('[data-page-tab-close="app:monitor"]').click({ force: true })
    await expect(monitorTab).toHaveCount(0)

    // ---- 49215849: Settings › Plugins › Open in a tab
    await page.locator('button[title^="Settings"]').first().click()
    await page.getByTestId('settings-category-plugins').click()
    await page.getByTestId('plugins-open-tab').click()
    const pluginsTab = page.locator('[data-page-tab="app:plugins"]')
    await expect(pluginsTab).toHaveAttribute('data-active', 'true')
    await expect(page.getByTestId('settings-category-plugins'), 'Settings closed').toHaveCount(0)
    const pluginsPage = page.locator('[data-plugins-page]')
    await expect(pluginsPage.locator('[data-plugin-row="hello-todos"]')).toBeVisible()
    await expect(pluginsPage.getByTestId('plugin-browse')).toHaveAttribute('data-open', 'false')
    await expect(pluginsPage.getByTestId('plugins-open-tab'), 'no «Open in a tab» inside the tab').toHaveCount(0)
    await shot(page, 'plugins-tab')
    // Esc in a field with words clears them first; the next Esc leaves (#261 review N3)
    const spec = pluginsPage.getByTestId('plugin-github-spec')
    await spec.fill('owner/repo')
    await page.keyboard.press('Escape')
    await expect(spec).toHaveValue('')
    await expect(pluginsTab).toHaveAttribute('data-active', 'true')
    await expect(spec).toBeFocused()
    // Esc: back to the session tab
    await page.keyboard.press('Escape')
    await expect(pluginsTab).not.toHaveAttribute('data-active', 'true')
    await expect(pluginsTab).toHaveCount(1)
    await page.locator('[data-page-tab-close="app:plugins"]').click()
    await expect(pluginsTab).toHaveCount(0)

    // an unsaved edit elsewhere in Settings: Settings stays, the tab opens behind
    await page.locator('button[title^="Settings"]').first().click()
    await page.getByTestId('settings-category-sidebar').click()
    const header = page.getByTestId('settings-header-buttons')
    await header.scrollIntoViewIfNeeded()
    await header.locator('[data-header-button="loop"]').click()
    await page.getByTestId('settings-category-plugins').click()
    await page.getByTestId('plugins-open-tab').click()
    await expect(page.getByTestId('plugins-open-tab-note')).toContainText('Save or Cancel')
    await expect(page.getByTestId('settings-category-plugins')).toBeVisible()
    await expect(pluginsTab).toHaveCount(1)
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(page.getByTestId('settings-category-plugins')).toHaveCount(0)
    await expect(page.locator('button[title="Open Loop Dashboard"]'), 'the cancelled edit did not land').toBeVisible()
    await page.locator('[data-page-tab-close="app:plugins"]').click({ force: true })

    // the plugin menu: Manage plugins…
    await page.getByTestId('plugins-header-button').click()
    await page.locator('[data-plugins-manage]').click()
    await expect(pluginsTab).toHaveAttribute('data-active', 'true')
})
