import { test, expect, Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, resizeMainWindow, waitForBufferText } from './helpers'

/**
 * T275 — fb-1203 b943c54c 「누르면 쓰레드처럼 사이드바로 나오는게 좋지 않을까」: a Map pill click opens that session
 * beside the map, in the same panel as the Board's (T274).
 *
 * The click keeps the double-click wait (MAP_CLICK_DELAY_MS): a double-click still centres the map and opens no panel.
 * Esc closes the panel first, the next Esc goes back to the session tab. Enter on a pill goes to the session. Around ›
 * List draws no panel. Fails on the code before this change: a click leaves for the session.
 * `T275_SHOTS=<dir>` leaves `<T275_LABEL>-map-panel.png` at 1280; `T275_BEFORE=1` (on the build before) takes only that.
 */

const SHOTS = process.env.T275_SHOTS
const LABEL = process.env.T275_LABEL ?? 'after'
const BEFORE_ONLY = process.env.T275_BEFORE === '1'

const HOME = 't275-home'
const LEAD = 't275-lead'
const AGENT = 't275-agent'
const KID = 't275-kid'
const CLAUDE_ID = '00000000-0000-4000-8000-00000000f275'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const FIXTURES = path.join(__dirname, 'fixtures/transcripts')
const claudeProjectSlug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')

let ctx: LaunchResult | null = null
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
})

const mapPage = (page: Page) => page.locator('[data-map-page]')
const pill = (page: Page, id: string) => page.locator(`[data-map-page] [data-map-node="${id}"]`)
const mapTab = (page: Page) => page.locator('[data-page-tab="app:map"]')
const peek = (page: Page, id?: string) => page.locator(id ? `[data-session-peek="${id}"]` : '[data-session-peek]')

test('T275 a Map pill opens its session beside the map (fb-1203 b943c54c)', async () => {
    test.setTimeout(150_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t275-'))
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const transcript = path.join(claudeDir, 'projects', claudeProjectSlug(project), `${CLAUDE_ID}.jsonl`)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.copyFileSync(path.join(FIXTURES, 'claude/tools.jsonl'), transcript)
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w-t275', name: 'T275 map', path: project, sessions: [
            { id: HOME, name: 'T275 home' },
            { id: LEAD, name: 'T275 lead' },
            { id: AGENT, name: 'T275 agent', cliSessionId: CLAUDE_ID, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript}` },
            { id: KID, name: 'T275 kid' }
        ] }],
        {
            settings: { showSessionStatus: false },
            config: { sessionRelations: [{ from: LEAD, to: AGENT, kind: 'opened', at: 1 }, { from: LEAD, to: KID, kind: 'opened', at: 2 }] },
            env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim') }
        }
    )
    const { app, page } = ctx
    await resizeMainWindow(app, 1280, 800)
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(1280)
    await waitForBufferText(page, AGENT, 'Claude Code (mock)', 20_000)
    await page.locator(`[data-session-item="${HOME}"]`).first().click()

    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="map"]').click()
    await expect(mapPage(page)).toHaveAttribute('data-active', 'true')
    await expect(pill(page, AGENT)).toBeVisible({ timeout: 15_000 })

    await pill(page, AGENT).click()
    if (BEFORE_ONLY) {
        await page.waitForTimeout(900)
        if (SHOTS) {
            fs.mkdirSync(SHOTS, { recursive: true })
            await page.screenshot({ path: path.join(SHOTS, `${LABEL}-map-panel.png`) })
        }
        return
    }

    // the panel beside the map, after the click's wait; the Map stays in front
    await expect(peek(page, AGENT)).toBeVisible()
    await page.waitForTimeout(500)
    await expect(mapPage(page)).toHaveAttribute('data-active', 'true')
    await expect(peek(page, AGENT).getByTestId('chat-view')).toBeVisible({ timeout: 15_000 })
    const box = await peek(page, AGENT).boundingBox()
    expect(box!.x).toBeGreaterThan(640)
    expect(box!.x + box!.width).toBeLessThanOrEqual(1280)
    if (SHOTS) {
        fs.mkdirSync(SHOTS, { recursive: true })
        await page.waitForTimeout(400)
        await page.screenshot({ path: path.join(SHOTS, `${LABEL}-map-panel.png`) })
    }

    // Esc with the focus in the panel: the panel first, the Map stays, the focus back on the pill; the next Esc goes
    // back to the session tab
    await expect(peek(page, AGENT)).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(peek(page)).toHaveCount(0)
    await expect(mapPage(page)).toHaveAttribute('data-active', 'true')
    await expect(pill(page, AGENT)).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(mapPage(page)).not.toHaveAttribute('data-active', 'true')

    // a double-click still centres the map — and opens no panel
    await mapTab(page).click()
    await expect(mapPage(page)).toHaveAttribute('data-active', 'true')
    await pill(page, LEAD).dblclick()
    await expect(page.locator('[data-map-scope]')).toHaveAttribute('data-map-scope', 'around')
    await page.waitForTimeout(700)
    await expect(peek(page)).toHaveCount(0)
    await expect(mapPage(page)).toHaveAttribute('data-active', 'true')

    // a click in Around opens the panel; switching to List closes it
    await pill(page, KID).click()
    await expect(peek(page, KID)).toBeVisible()
    await expect(page.locator(`[data-session-peek-tail="${KID}"]`)).toBeVisible()
    await page.locator('[data-map-view-option="list"]').click()
    await expect(peek(page)).toHaveCount(0)
    await page.locator('[data-map-view-option="map"]').click()
    await expect(peek(page)).toHaveCount(0)

    // zoomed in (125%, #261): a pill click still opens the panel — the click lands on the scaled pill
    await page.locator('[data-map-zoom-in]').click()
    await page.locator('[data-map-zoom-in]').click()
    await expect(page.locator('[data-map-canvas]')).toHaveAttribute('data-map-zoom', '1.25')
    await pill(page, KID).click()
    await expect(peek(page, KID)).toBeVisible()
    await expect(mapPage(page)).toHaveAttribute('data-active', 'true')
    await expect(page.locator('[data-map-canvas]')).toHaveAttribute('data-map-zoom', '1.25')

    // «Go to session» from the panel
    await pill(page, AGENT).click()
    await peek(page, AGENT).getByTestId('chat-thread-open-session').click()
    await expect(mapPage(page)).not.toHaveAttribute('data-active', 'true')
    await expect(page.locator(`[data-session-tab="${AGENT}"]`)).toHaveAttribute('data-active', 'true')

    // Enter on a pill goes straight there
    await mapTab(page).click()
    await expect(peek(page)).toHaveCount(0)
    await pill(page, KID).focus()
    await page.keyboard.press('Enter')
    await expect(mapPage(page)).not.toHaveAttribute('data-active', 'true')
    await expect(page.locator(`[data-session-tab="${KID}"]`)).toHaveAttribute('data-active', 'true')
})
