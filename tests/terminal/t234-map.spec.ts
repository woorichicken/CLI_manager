import { test, expect, Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, writeToTerminal, resizeMainWindow, termText, waitForBufferText, LaunchResult, REPO_ROOT, openMapAround } from './helpers'

/**
 * T234 — the Map tab (agent visualisation ④, mocks B · B', decision 0017) and the Related dialog moved into it.
 *
 * Seeded like T231 (a chief, leads, workers, a helper, loose sessions; mock agents for the states), Settings › Sidebar
 * 「Show Session Status」 OFF — the Map gets its colours from the poller main runs for its open tab.
 *
 * View ▾ › Map → All sessions: one pill per sidebar session, layers left to right, «Not in a tree» · hover → the card ·
 * click → the session (tab behind) · double-click → NOT the session: Around it on the Map · ⌥ click → side by side ·
 * header Related / ⌘⇧L → Around that session, List · List ↔ Map share the filter · Esc → back to the session tab, and a
 * Map tab left behind does not take Esc from the terminal · pill names stay inside their pills at 1280 and 900 · closing
 * the main window stops the poller the tab started (old code kept it running).
 *
 * Fails on the code before this change: View ▾ has no `[data-view-tab="map"]` and the header button opens a dialog.
 * `T234_SHOTS=<dir>` leaves captures (`<T234_LABEL>-<name>-<width>.png`); `T234_BEFORE=1` only captures the Related
 * dialog and the header on the build before this change.
 */

const SHOTS = process.env.T234_SHOTS
const LABEL = process.env.T234_LABEL ?? 'after'
const BEFORE_ONLY = process.env.T234_BEFORE === '1'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/agent-mock.cjs')
const AGENT = `node ${MOCK} --box --work-ms 2500`

const CHIEF = 'm-chief'
const L1 = 'm-lead-1'
const L2 = 'm-lead-2'
const L3 = 'm-lead-3'
const ASK = 'm-w13'
const W11 = 'm-w11'
const W31 = 'm-w31'
const HELPER = 'm-w31a'
const SHELL = 'm-x1'

const SESSIONS: Array<[string, string, string?]> = [
    [CHIEF, '총괄'],
    [L1, 'fb-1201 팀장'],
    [W11, 'fb-1201 · 69b80649 Chat 찾기와 아주 긴 이름의 세션'],
    ['m-w12', 'fb-1201 · 1b25118b Restart'],
    [ASK, 'fb-1201 · 16b8be39 단축키 검색', AGENT],
    [L2, 'standup-1201 팀장'],
    ['m-w21', 'talk-agent-viz'],
    ['m-w22', 'standup · 메모 정리'],
    [L3, 'night-1201 팀장'],
    [W31, 'night · e2e T224'],
    [HELPER, 'night · T224 보조'],
    ['m-w32', 'night · 폰 Tree 폴링 측정'],
    [SHELL, 'scratch shell'],
    ['m-x2', 'cardnews dev 서버']
]

let ctx: LaunchResult | null = null

test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
})

async function launch(): Promise<LaunchResult> {
    return launchAppWithWorkspaces(
        [{
            id: 'w-t234',
            name: 'T234 map',
            path: fs.mkdtempSync(path.join(os.tmpdir(), 't234-map-')),
            sessions: SESSIONS.map(([id, name, initialCommand]) => ({ id, name, ...(initialCommand ? { initialCommand } : {}) }))
        }],
        {
            settings: { showHomeWorkspace: false, showSessionStatus: false },
            config: {
                sessionRelations: [
                    ...[L1, L2, L3].map((to, i) => ({ from: CHIEF, to, kind: 'opened', at: 1 + i })),
                    ...[W11, 'm-w12', ASK].map((to, i) => ({ from: L1, to, kind: 'opened', at: 10 + i })),
                    ...['m-w21', 'm-w22'].map((to, i) => ({ from: L2, to, kind: 'opened', at: 20 + i })),
                    ...[W31, 'm-w32'].map((to, i) => ({ from: L3, to, kind: 'opened', at: 30 + i })),
                    { from: W31, to: HELPER, kind: 'opened', at: 40 },
                    // added by hand across the trees: violet dashes
                    { from: 'm-w32', to: 'm-w21', kind: 'manual', at: 41 }
                ]
            }
        }
    )
}

const ticks = (c: LaunchResult) => c.app.evaluate(() => ((globalThis as { __sessionScreenStatusTicks?: unknown[] }).__sessionScreenStatusTicks ?? []).length)
const mapPage = (page: Page) => page.locator('[data-map-page]')
const node = (page: Page, id: string) => page.locator(`[data-map-page] [data-map-node="${id}"]`)
const mapTab = (page: Page) => page.locator('[data-page-tab="app:map"]')
const visibleTerminal = (page: Page) => page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>('[data-session-id]'))
        .filter(el => getComputedStyle(el).visibility !== 'hidden' && el.offsetWidth > 0)
        .map(el => el.getAttribute('data-session-id')))

async function shot(c: LaunchResult, name: string, width: number): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await c.page.waitForTimeout(400)
    await c.page.screenshot({ path: path.join(SHOTS, `${LABEL}-${name}-${width}.png`) })
}

async function openMapFromMenu(page: Page): Promise<void> {
    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="map"]').click()
}

async function showSession(page: Page, id: string): Promise<void> {
    await page.locator(`[data-session-item="${id}"]`).first().click()
    await expect.poll(() => visibleTerminal(page)).toContain(id)
}

/** Each pill inside the canvas, its name inside the pill. */
async function pillsFit(page: Page): Promise<string[]> {
    return page.evaluate(() => {
        const bad: string[] = []
        const canvas = document.querySelector('[data-map-page][data-active="true"] [data-map-canvas]')!.getBoundingClientRect()
        for (const pill of Array.from(document.querySelectorAll<HTMLElement>('[data-map-page][data-active="true"] [data-map-node]'))) {
            const box = pill.getBoundingClientRect()
            const name = pill.querySelector<HTMLElement>('[data-map-node-name]')!.getBoundingClientRect()
            if (box.right > canvas.right + 0.5 || box.left < canvas.left - 0.5) bad.push(`${pill.dataset.mapNode} outside the canvas`)
            if (name.right > box.right + 0.5) bad.push(`${pill.dataset.mapNode} name spills out`)
        }
        return bad
    })
}

test('T234 View ▾ › Map: every session in layers, the card, click / double-click / ⌥ click, the poller', async () => {
    ctx = await launch()
    const { page, app } = ctx
    await resizeMainWindow(app, 1280, 800)
    await showSession(page, SHELL)

    if (BEFORE_ONLY) {
        // the build before this change: the header button and the Related dialog
        await shot(ctx, 'session', 1280)
        await openMapAround(page, SHELL)
        await page.locator('[data-related-modal]').waitFor()
        await shot(ctx, 'related-dialog', 1280)
        await page.keyboard.press('Escape')
        await showSession(page, L1)
        await openMapAround(page, L1)
        await page.locator('[data-related-modal]').waitFor()
        await shot(ctx, 'related-dialog-lead', 1280)
        await resizeMainWindow(app, 900, 800)
        await shot(ctx, 'related-dialog-lead', 900)
        return
    }

    const before = await ticks(ctx)
    await openMapFromMenu(page)
    await expect(mapTab(page)).toHaveAttribute('data-active', 'true')
    await expect(mapPage(page)).toHaveAttribute('data-active', 'true')
    await expect(page.locator('[data-map-scope]')).toHaveAttribute('data-map-scope', 'all')
    // one pill per sidebar session (no Home workspace), the loose ones under their label
    await expect(page.locator('[data-map-page] [data-map-node]')).toHaveCount(SESSIONS.length)
    await expect(page.locator('[data-map-total]')).toContainText(`${SESSIONS.length} sessions`)
    await expect(page.locator('[data-map-loose-label]')).toBeVisible()
    // layers: chief → lead → worker → helper, left to right
    const xs = await Promise.all([CHIEF, L3, W31, HELPER].map(async id => (await node(page, id).boundingBox())!.x))
    expect(xs).toEqual([...xs].sort((a, b) => a - b))
    expect(new Set(xs).size).toBe(4)
    // the hand-added pair is drawn violet and dashed
    await expect(page.locator('[data-map-edge="m-w32>m-w21"]')).toHaveAttribute('data-map-edge-kind', 'hand')
    await expect(page.locator(`[data-map-edge="${L1}>${ASK}"]`)).toHaveAttribute('data-map-edge-kind', 'opened')
    // the poller runs for the tab, with the sidebar's dots off; a question shows on its pill
    await expect.poll(() => ticks(ctx!), { timeout: 10_000 }).toBeGreaterThan(before)
    await expect.poll(() => termText(page, ASK), { timeout: 20_000 }).toContain('❯')
    await writeToTerminal(page, ASK, 'ASK\r')
    await expect(node(page, ASK)).toHaveAttribute('data-map-state', 'waiting', { timeout: 15_000 })
    await expect(page.locator('[data-session-status]')).toHaveCount(0)
    expect(await pillsFit(page)).toEqual([])
    await shot(ctx, 'map-all', 1280)

    // hover → the card: state, question, who opened it, what the presses do
    await node(page, ASK).hover()
    const card = page.locator('[data-map-card]')
    await expect(card).toBeVisible()
    await expect(card.locator('[data-map-card-path]')).toHaveText('fb-1201 팀장 › 총괄')
    await expect(card.locator('[data-map-card-line]')).not.toHaveText('')
    await expect(card.locator('[data-map-card-hints]')).toContainText('Double-click')
    await shot(ctx, 'map-card', 1280)

    // double-click: the first click must not leave for the session — the map centres on it instead
    await node(page, L3).dblclick()
    await expect(page.locator('[data-map-scope]')).toHaveAttribute('data-map-scope', 'around')
    await expect(page.locator('[data-map-view]')).toHaveAttribute('data-map-view', 'map')
    await expect(page.locator('[data-map-around-name]')).toHaveText('night-1201 팀장')
    await page.waitForTimeout(600)
    await expect(mapPage(page)).toHaveAttribute('data-active', 'true')
    expect(await visibleTerminal(page)).toEqual([SHELL])
    await expect(node(page, L3)).toHaveAttribute('data-map-center', 'true')
    // around: the chief above, the other leads beside, the workers below, the helper counted
    await expect(page.locator(`[data-map-below-more="${W31}"]`)).toHaveText('+1 below')
    await expect(page.locator('[data-map-page] [data-map-node]')).toHaveCount(1 + 1 + 2 + 2)
    await shot(ctx, 'map-around', 1280)

    // click: opens the session beside the map (after the double-click wait — fb-1203 b943c54c); «Go to session» goes
    // there and the tab goes behind
    await node(page, W31).click()
    await expect(page.locator(`[data-session-peek="${W31}"]`)).toBeVisible()
    await expect(mapPage(page)).toHaveAttribute('data-active', 'true')
    await page.locator(`[data-session-peek="${W31}"] [data-testid="chat-thread-open-session"]`).click()
    await expect(mapPage(page)).not.toHaveAttribute('data-active', 'true')
    await expect.poll(() => visibleTerminal(page)).toEqual([W31])

    // ⌥ click: beside the session on screen
    await mapTab(page).click()
    await node(page, L3).click({ modifiers: ['Alt'] })
    await expect.poll(() => page.locator('[data-terminal-slot]').evaluateAll(els => els.map(el => el.getAttribute('data-terminal-slot')))).toEqual([W31, L3])
})

test('T234 header Related and ⌘⇧L: Around that session as a List; List and Map share the filter; Esc and the picker', async () => {
    ctx = await launch()
    const { page, app } = ctx
    await resizeMainWindow(app, 1280, 800)
    if (BEFORE_ONLY) return
    await showSession(page, L1)

    await openMapAround(page, L1)
    await expect(mapTab(page)).toHaveAttribute('data-active', 'true')
    const list = page.locator(`[data-related-list="${L1}"]`)
    await expect(list).toBeVisible()
    await expect(page.locator('[data-map-view]')).toHaveAttribute('data-map-view', 'list')
    await expect(list.locator('[data-related-tree="down"] [data-related-row]')).toHaveCount(3)
    await expect(list.locator('[data-related-tree="up"] [data-related-row]')).toHaveCount(1)
    await expect(list.locator('[data-related-tree="side"] [data-related-row]')).toHaveCount(2)
    await shot(ctx, 'around-list', 1280)

    // the filter in the top row: Below in the list, then the Map shows only below
    await page.locator('[data-map-page] [data-related-filter-option="below"]').click()
    await expect(list.locator('[data-related-row]')).toHaveCount(3)
    await page.locator('[data-map-view-option="map"]').click()
    await expect(page.locator('[data-map-page] [data-map-node]')).toHaveCount(4)
    await page.locator('[data-map-page] [data-related-filter-option="all"]').click()
    await expect(page.locator('[data-map-page] [data-map-node]')).toHaveCount(1 + 1 + 2 + 3)
    expect(await pillsFit(page)).toEqual([])
    await page.locator('[data-map-view-option="list"]').click()

    // Esc: the name filter's words first, then back to the session tab (the Map stays in the row)
    await list.locator('[data-related-name-filter]').fill('restart')
    await expect(list.locator('[data-related-row]')).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(list.locator('[data-related-row]')).toHaveCount(6)
    await page.keyboard.press('Escape')
    await expect(mapPage(page)).not.toHaveAttribute('data-active', 'true')
    await expect(mapTab(page)).toHaveCount(1)
    await expect(list).toBeHidden()

    // ⌘⇧L: Around the session on screen; again: back to the session
    await page.keyboard.press('Meta+Shift+L')
    await expect(mapPage(page)).toHaveAttribute('data-active', 'true')
    await expect(page.locator(`[data-related-list="${L1}"]`)).toBeVisible()
    await page.keyboard.press('Meta+Shift+L')
    await expect(mapPage(page)).not.toHaveAttribute('data-active', 'true')
    expect(await visibleTerminal(page)).toEqual([L1])

    // from All sessions, Around ▾ picks another session for the middle
    await openMapFromMenu(page)
    await expect(page.locator('[data-map-scope]')).toHaveAttribute('data-map-scope', 'all')
    await page.locator('[data-map-scope-around]').click()
    await expect(page.locator('[data-map-around-name]')).toHaveText('fb-1201 팀장')
    await page.locator('[data-map-scope-around]').click()
    await page.locator('[data-map-around-picker] input').fill('standup-1201')
    await page.locator('[data-map-around-option="m-lead-2"]').click()
    await expect(page.locator(`[data-related-list="${L2}"]`)).toBeVisible()

    await resizeMainWindow(app, 900, 800)
    await shot(ctx, 'around-list', 900)
    await page.locator('[data-map-view-option="map"]').click()
    expect(await pillsFit(page)).toEqual([])
    await shot(ctx, 'around-map', 900)
    await page.locator('[data-map-scope-all]').click()
    expect(await pillsFit(page)).toEqual([])
    await shot(ctx, 'map-all', 900)
})

test('T234 a Map tab behind leaves Esc to the terminal; closing the main window stops the poller it started', async () => {
    ctx = await launch()
    const { page } = ctx
    if (BEFORE_ONLY) return
    await showSession(page, SHELL)
    await openMapFromMenu(page)
    await expect(mapPage(page)).toHaveAttribute('data-active', 'true')
    await page.keyboard.press('Escape')
    await expect(mapPage(page)).not.toHaveAttribute('data-active', 'true')

    // the session in front again: Esc reaches its shell (cat -v prints ^[)
    await writeToTerminal(page, SHELL, 'stty -icanon -echo; echo T234READY; cat -v\r')
    await expect.poll(() => termText(page, SHELL), { timeout: 10_000 }).toContain('T234READY')
    await page.locator(`[data-session-id="${SHELL}"] .xterm-helper-textarea`).focus()
    await page.keyboard.press('Escape')
    await page.keyboard.type('Z')
    await expect.poll(() => termText(page, SHELL), { timeout: 5_000 }).toContain('^[Z')

    // the tab keeps the poller running; the main window closes → it stops
    await expect.poll(() => ticks(ctx!), { timeout: 10_000 }).toBeGreaterThan(0)
    await ctx.app.evaluate(({ BrowserWindow }) => {
        const main = BrowserWindow.getAllWindows().find(win => !win.webContents.getURL().includes('mode='))
        main?.close()
    })
    // the page is gone with its window: wait in the test process
    await new Promise(resolve => setTimeout(resolve, 1500))
    const settled = await ticks(ctx)
    await new Promise(resolve => setTimeout(resolve, 3000))
    expect(await ticks(ctx), 'no status ticks after the main window closed').toBe(settled)
})

test('T234 a Map tab in front keeps the Chat keys from the Chat it covers (⌘F · ⌘⇧M · ⌘⇧I)', async () => {
    // Review of #239: the Chat keys reached the session under the tab. ⌘⇧M switched it to Terminal out of sight;
    // ⌘F had been held back by App alone. Both must leave the covered Chat as it is.
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 't234-chat-'))
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const convId = '00000000-0000-4000-8000-0000000c0234'
    const file = path.join(claudeDir, 'projects', project.replace(/[^A-Za-z0-9]/g, '-'), `${convId}.jsonl`)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const at = (n: number): string => new Date(Date.UTC(2026, 11, 1, 1, 0, n)).toISOString()
    fs.writeFileSync(file, [
        { type: 'user', uuid: '00000000-0000-4000-8000-000000000001', timestamp: at(0), message: { role: 'user', content: 'Where is the needle?' } },
        { type: 'assistant', uuid: '00000000-0000-4000-8000-000000000002', timestamp: at(1), message: { role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: 'The needle is in the hay.' }] } }
    ].map(e => JSON.stringify(e)).join('\n') + '\n')
    const CHAT = 't234-chat'
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w-t234c', name: 'T234 chat', path: project, sessions: [
            { id: CHAT, name: 'T234 Chat', cliSessionId: convId, cliToolName: 'claude', cliCommand: `node ${path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')} --transcript ${file} --work-ms 300` }
        ] }],
        { settings: { showHomeWorkspace: false }, env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim') } }
    )
    const { page } = ctx
    await resizeMainWindow(ctx.app, 1280, 800)
    await waitForBufferText(page, CHAT, 'Claude Code (mock)', 20_000)
    await page.getByText('T234 Chat', { exact: true }).first().click()
    await page.getByTestId('view-toggle-chat').click()
    const chat = page.locator(`[data-testid="chat-view"][data-session-id="${CHAT}"]`)
    await expect(chat.locator('[data-testid="chat-turn"][data-role="assistant"]').last()).toContainText('The needle is in the hay.', { timeout: 15_000 })

    await openMapFromMenu(page)
    await expect(mapPage(page)).toHaveAttribute('data-active', 'true')
    await page.keyboard.press('Meta+f')
    await page.keyboard.press('Meta+Shift+M')
    await page.keyboard.press('Meta+Shift+I')
    await page.waitForTimeout(400)
    await expect(page.getByTestId('chat-find')).toHaveCount(0)
    await expect(mapPage(page)).toHaveAttribute('data-active', 'true')
    expect(await page.evaluate(() => Boolean(document.activeElement?.closest('[data-map-page]')))).toBe(true)

    // Back to the session: its Chat is as it was, and the keys reach it again
    await page.keyboard.press('Escape')
    await expect(mapPage(page)).not.toHaveAttribute('data-active', 'true')
    await expect(page.getByTestId('view-toggle').first()).toHaveAttribute('data-mode', 'chat')
    await expect(chat).toBeVisible()
    await page.keyboard.press('Meta+f')
    await expect(page.getByTestId('chat-find')).toBeVisible()
})

test('T234 perf (opt-in MAP_PERF=1): 80 sessions drawn', async () => {
    test.skip(process.env.MAP_PERF !== '1' || BEFORE_ONLY, 'opt-in')
    const sessions = [{ id: 'p-chief', name: 'chief' }]
    const relations: Array<{ from: string; to: string; kind: string; at: number }> = []
    let at = 1
    for (let l = 0; l < 6; l++) {
        sessions.push({ id: `p-l${l}`, name: `lead ${l}` })
        relations.push({ from: 'p-chief', to: `p-l${l}`, kind: 'opened', at: at++ })
        for (let w = 0; w < 11; w++) {
            sessions.push({ id: `p-l${l}w${w}`, name: `lead ${l} · worker ${w} with a longer name` })
            relations.push({ from: `p-l${l}`, to: `p-l${l}w${w}`, kind: 'opened', at: at++ })
        }
    }
    while (sessions.length < 80) sessions.push({ id: `p-x${sessions.length}`, name: `loose ${sessions.length}` })
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w-perf', name: 'perf', path: fs.mkdtempSync(path.join(os.tmpdir(), 't234-perf-')), sessions }],
        { settings: { showHomeWorkspace: false, showSessionStatus: false }, config: { sessionRelations: relations } }
    )
    const { page, app } = ctx
    await resizeMainWindow(app, 1280, 800)
    await page.locator('[data-session-item="p-chief"]').first().click()
    const runs: number[] = []
    for (let i = 0; i < 5; i++) {
        const ms = await page.evaluate(async () => {
            const start = performance.now()
            window.dispatchEvent(new CustomEvent('climanager:open-app-page-tab', { detail: { id: 'app:map', title: 'Map' } }))
            await new Promise<void>(resolve => {
                const check = (): void => {
                    if (document.querySelectorAll('[data-map-page][data-active="true"] [data-map-node]').length >= 80) resolve()
                    else requestAnimationFrame(check)
                }
                check()
            })
            await new Promise(resolve => requestAnimationFrame(() => resolve(null)))
            return performance.now() - start
        })
        runs.push(ms)
        await page.locator('[data-page-tab-close="app:map"]').click()
        await expect(mapPage(page)).toHaveCount(0)
    }
    runs.sort((a, b) => a - b)
    const result = { sessions: 80, runsMs: runs.map(ms => Math.round(ms)), medianMs: Math.round(runs[2]) }
    const dir = path.join(REPO_ROOT, 'tests/terminal/results', process.env.METRICS_LABEL ?? 'local')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 't234-map-perf.json'), JSON.stringify(result, null, 2))
    console.log('[T234 perf]', JSON.stringify(result))
    await expect(page.locator('[data-session-item="p-chief"]').first()).toBeVisible()
})
