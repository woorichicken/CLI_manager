import { test, expect, Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, waitForBufferText } from './helpers'

/**
 * T314 — 「이 상태에서 cmd + w 면 해당 세션만 삭제되면 될듯함」 (fb-1204b 63e93f3f).
 *
 * With a session panel open beside the Map or the Board, ⌘W ends the panel's session — asking first when something
 * runs in it, as the sidebar's Delete does (lead's call: on a page ⌘W used to only close the tab) — wherever the focus
 * is on the page (in the panel, or on a pill). Cancel leaves the session and its panel. The panel
 * closes with it and the page stays in front, its tab in the row. With no panel, ⌘W closes the page tab as before.
 * A panel session with sessions under it gets the end dialog (T313); End All ends them too, the Board still in front.
 * Fails on the code before this change: ⌘W closes the Map tab and the session stays.
 * `T314_SHOTS=<dir>` leaves `<T314_LABEL>-map-panel.png` (the panel ⌘W ends).
 */

const SHOTS = process.env.T314_SHOTS
const LABEL = process.env.T314_LABEL ?? 'after'

const HOME = 't314-home'
const LEAD = 't314-lead'
const KID = 't314-kid'
const SOLO = 't314-solo'
const BLEAD = 't314-blead'
const BKID = 't314-bkid'
const BUSY = 't314-busy'

let ctx: LaunchResult | null = null
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
})

const savedIds = (c: LaunchResult): string[] => {
    const config = JSON.parse(fs.readFileSync(path.join(c.userDataDir, 'config.json'), 'utf8')) as { workspaces: Array<{ sessions: Array<{ id: string }> }> }
    return config.workspaces.flatMap(w => w.sessions.map(s => s.id))
}
const boxCount = (c: LaunchResult): Promise<number> => c.app.evaluate(() => (globalThis as unknown as { __t314Boxes: number }).__t314Boxes)
const lastBox = (c: LaunchResult): Promise<{ title: string; buttons: string[] } | null> =>
    c.app.evaluate(() => (globalThis as unknown as { __t314Last: { title: string; buttons: string[] } | null }).__t314Last)
const answer = (c: LaunchResult, response: number): Promise<void> =>
    c.app.evaluate((_e, r) => { (globalThis as unknown as { __t314Answer: number }).__t314Answer = r }, response)
const settled = (page: Page, id: string) =>
    expect.poll(() => page.evaluate((sid) => window.api.hasRunningProcess(sid), id), { timeout: 30_000 }).toBe(false)
/** Main's native box replaced: counts what it was asked, keeps the last, answers `__t314Answer`. */
async function stubDialog(c: LaunchResult, response: number): Promise<void> {
    await c.app.evaluate(({ dialog }, r) => {
        const g = globalThis as unknown as { __t314Boxes: number; __t314Answer: number; __t314Last: unknown }
        g.__t314Boxes = 0
        g.__t314Answer = r
        g.__t314Last = null
        dialog.showMessageBox = (async (...args: unknown[]) => {
            const options = (args.length > 1 ? args[1] : args[0]) as Record<string, unknown>
            g.__t314Boxes += 1
            g.__t314Last = { title: options.title, buttons: options.buttons }
            return { response: g.__t314Answer, checkboxChecked: false }
        }) as unknown as typeof dialog.showMessageBox
    }, response)
}

const mapPage = (page: Page) => page.locator('[data-map-page]')
const boardPage = (page: Page) => page.locator('[data-board-page]')
const pill = (page: Page, id: string) => page.locator(`[data-map-page] [data-map-node="${id}"]`)
// a session with sessions under it heads a lane (or is the chief's row); a leaf is a card
const card = (page: Page, id: string) => page.locator(`[data-board-card="${id}"], [data-board-lane-head="${id}"], [data-board-chief="${id}"]`).first()
const peek = (page: Page, id?: string) => page.locator(id ? `[data-session-peek="${id}"]` : '[data-session-peek]')

async function openPage(page: Page, tab: 'map' | 'board'): Promise<void> {
    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator(`[data-view-tab="${tab}"]`).click()
}

test('T314 ⌘W with a session panel open ends that session; the page stays (fb-1204b 63e93f3f)', async () => {
    test.setTimeout(150_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t314-'))
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w-t314', name: 'T314', path: project, sessions: [
            { id: HOME, name: 'T314 home' },
            { id: LEAD, name: 'T314 lead' },
            { id: KID, name: 'T314 kid' },
            { id: SOLO, name: 'T314 solo' },
            { id: BLEAD, name: 'T314 board lead' },
            { id: BKID, name: 'T314 board kid' },
            { id: BUSY, name: 'T314 busy', initialCommand: 'sleep 600' }
        ] }],
        {
            settings: { showSessionStatus: false },
            config: { sessionRelations: [
                { from: LEAD, to: KID, kind: 'opened', at: 1 },
                { from: LEAD, to: SOLO, kind: 'opened', at: 2 },
                { from: BLEAD, to: BKID, kind: 'opened', at: 3 }
            ] },
            env: { CLIMANAGER_HOME: path.join(home, 'clim') }
        }
    )
    const c = ctx
    const { page } = c
    await stubDialog(c, 2)
    await page.locator(`[data-session-item="${HOME}"]`).first().click()
    // a shell still starting has a child process and would be asked about — the steps below are about idle shells
    for (const id of [KID, SOLO, BLEAD]) await settled(page, id)

    // --- Map: the panel's session ends, the Map stays in front ---
    await openPage(page, 'map')
    await expect(mapPage(page)).toHaveAttribute('data-active', 'true')
    await pill(page, KID).click()
    await expect(peek(page, KID)).toBeVisible()
    await expect(peek(page, KID)).toBeFocused()
    if (SHOTS) {
        fs.mkdirSync(SHOTS, { recursive: true })
        await page.waitForTimeout(300)
        await page.screenshot({ path: path.join(SHOTS, `${LABEL}-map-panel.png`) })
    }
    await page.keyboard.press('Meta+w')
    await expect.poll(() => savedIds(c)).not.toContain(KID)
    await expect(peek(page)).toHaveCount(0)
    await expect(pill(page, KID)).toHaveCount(0)
    await page.waitForTimeout(500)
    await expect(mapPage(page)).toHaveAttribute('data-active', 'true')
    await expect(page.locator('[data-page-tab="app:map"]')).toHaveCount(1)
    expect(savedIds(c)).toEqual(expect.arrayContaining([HOME, LEAD, SOLO, BLEAD, BKID]))
    expect(await boxCount(c)).toBe(0)

    // the focus on the map, not in the panel: still the panel's session
    await pill(page, SOLO).click()
    await expect(peek(page, SOLO)).toBeVisible()
    await pill(page, LEAD).focus()
    await expect(peek(page, SOLO)).toBeVisible()
    await page.keyboard.press('Meta+w')
    await expect.poll(() => savedIds(c)).not.toContain(SOLO)
    await expect(peek(page)).toHaveCount(0)
    await page.waitForTimeout(500)
    await expect(mapPage(page)).toHaveAttribute('data-active', 'true')
    expect(savedIds(c)).toContain(LEAD)

    // something running in the panel's session: asked first, as the sidebar's Delete asks (lead's call). Cancel leaves
    // the session and its panel; Terminate ends it.
    await expect.poll(() => page.evaluate((sid) => window.api.hasRunningProcess(sid), BUSY), { timeout: 30_000 }).toBe(true)
    await pill(page, BUSY).click()
    await expect(peek(page, BUSY)).toBeVisible()
    await answer(c, 0)
    await page.keyboard.press('Meta+w')
    await expect.poll(() => boxCount(c)).toBe(1)
    expect(await lastBox(c)).toEqual({ title: 'Terminate Session', buttons: ['Cancel', 'Terminate'] })
    await page.waitForTimeout(500)
    expect(savedIds(c)).toContain(BUSY)
    await expect(peek(page, BUSY)).toBeVisible()
    await expect(mapPage(page)).toHaveAttribute('data-active', 'true')
    await answer(c, 1)
    await page.keyboard.press('Meta+w')
    await expect.poll(() => boxCount(c)).toBe(2)
    await expect.poll(() => savedIds(c)).not.toContain(BUSY)
    await expect(peek(page)).toHaveCount(0)
    await page.waitForTimeout(500)
    await expect(mapPage(page)).toHaveAttribute('data-active', 'true')
    await answer(c, 2)

    // no panel: ⌘W closes the Map tab, as before — no session ends
    await page.keyboard.press('Meta+w')
    await expect(page.locator('[data-page-tab="app:map"]')).toHaveCount(0)
    await page.waitForTimeout(400)
    expect(savedIds(c)).toEqual(expect.arrayContaining([HOME, LEAD, BLEAD, BKID]))

    // --- Board: a panel session with one under it gets the end dialog; End All ends both, the Board stays ---
    await openPage(page, 'board')
    await expect(boardPage(page)).toHaveAttribute('data-active', 'true')
    await card(page, BLEAD).click()
    await expect(peek(page, BLEAD)).toBeVisible()
    await page.keyboard.press('Meta+w')
    await expect.poll(() => boxCount(c)).toBe(3)
    expect((await lastBox(c))!.buttons).toEqual(['Cancel', 'End This Only', 'End All 2'])
    await expect.poll(() => savedIds(c).filter(id => id === BLEAD || id === BKID)).toEqual([])
    await expect(peek(page)).toHaveCount(0)
    await expect(card(page, BKID)).toHaveCount(0)
    await page.waitForTimeout(500)
    await expect(boardPage(page)).toHaveAttribute('data-active', 'true')
    await expect(page.locator('[data-page-tab="app:board"]')).toHaveCount(1)
    expect(savedIds(c)).toEqual(expect.arrayContaining([HOME, LEAD]))

    // and with the panel gone, ⌘W closes the Board tab
    await page.keyboard.press('Meta+w')
    await expect(page.locator('[data-page-tab="app:board"]')).toHaveCount(0)
    expect(savedIds(c)).toEqual(expect.arrayContaining([HOME, LEAD]))
})

// The report's panel was a Claude Chat, the focus in its composer. ⌘W there ends that session too (no text lost
// elsewhere: the composer is the panel's own), and a held ⌘W's repeats do nothing more — they would go on to close the
// Map tab and then end the session under it.
test('T314 ⌘W in a Chat panel\'s composer ends that session; a held ⌘W does no more (fb-1204b 63e93f3f)', async () => {
    test.setTimeout(150_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t314c-'))
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const CLAUDE_ID = '00000000-0000-4000-8000-00000000f314'
    const transcript = path.join(claudeDir, 'projects', project.replace(/[^A-Za-z0-9]/g, '-'), `${CLAUDE_ID}.jsonl`)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.copyFileSync(path.join(__dirname, 'fixtures/transcripts/claude/tools.jsonl'), transcript)
    const AGENT = 't314-agent'
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w-t314c', name: 'T314 chat', path: project, sessions: [
            { id: HOME, name: 'T314 home' },
            { id: LEAD, name: 'T314 lead' },
            { id: AGENT, name: 'T314 agent', cliSessionId: CLAUDE_ID, cliToolName: 'claude', cliCommand: `node ${path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')} --transcript ${transcript}` }
        ] }],
        {
            settings: { showSessionStatus: false },
            config: { sessionRelations: [{ from: LEAD, to: AGENT, kind: 'opened', at: 1 }] },
            env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim') }
        }
    )
    const c = ctx
    const { page } = c
    // the agent runs in the panel's session: the press asks, Terminate (as the sidebar's Delete would)
    await stubDialog(c, 1)
    await waitForBufferText(page, AGENT, 'Claude Code (mock)', 20_000)
    await page.locator(`[data-session-item="${HOME}"]`).first().click()
    await openPage(page, 'map')
    await pill(page, AGENT).click()
    await expect(peek(page, AGENT).getByTestId('chat-view')).toBeVisible({ timeout: 15_000 })
    const composer = peek(page, AGENT).getByTestId('chat-composer')
    await composer.click()
    await expect(composer).toBeFocused()

    // a held ⌘W: the press ends the panel's session; the repeats that come after it, panel gone, must not close the
    // Map tab (and then end the session under it)
    await page.keyboard.down('Meta')
    await page.keyboard.down('w')
    await expect.poll(() => savedIds(c)).not.toContain(AGENT)
    await expect(peek(page)).toHaveCount(0)
    expect(await boxCount(c)).toBe(1)
    for (let i = 0; i < 4; i++) {
        await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', code: 'KeyW', metaKey: true, repeat: true, bubbles: true, cancelable: true })))
        await page.waitForTimeout(80)
    }
    await page.keyboard.up('w')
    await page.keyboard.up('Meta')
    await page.waitForTimeout(600)
    await expect(mapPage(page)).toHaveAttribute('data-active', 'true')
    await expect(page.locator('[data-page-tab="app:map"]')).toHaveCount(1)
    expect(savedIds(c)).toEqual(expect.arrayContaining([HOME, LEAD]))

    // no panel now: a held ⌘W closes the Map tab with its press; its repeats must not then end the session on screen
    // under it (PR #291 review 2 — the repeats used to read «no page in front» and close the session)
    await expect(page.locator(`[data-session-tab="${HOME}"]`)).toHaveCount(1)
    await page.keyboard.down('Meta')
    await page.keyboard.down('w')
    await expect(page.locator('[data-page-tab="app:map"]')).toHaveCount(0)
    for (let i = 0; i < 4; i++) {
        await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', code: 'KeyW', metaKey: true, repeat: true, bubbles: true, cancelable: true })))
        await page.waitForTimeout(80)
    }
    await page.keyboard.up('w')
    await page.keyboard.up('Meta')
    await page.waitForTimeout(600)
    expect(savedIds(c)).toEqual(expect.arrayContaining([HOME, LEAD]))
    // the session that was under the Map is on screen, still there
    await expect(page.locator(`[data-session-tab="${HOME}"]`)).toHaveAttribute('data-active', 'true')
})
