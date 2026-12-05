import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { chooseSidebarView, closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, resizeMainWindow, termText, waitForBufferText } from './helpers'

/**
 * T335 — 86fd5a37 «앱 탭(Map·Loop·System Monitor)에서 세션으로 돌아오면 키보드 포커스가 body 에 남아», in the app.
 *
 * From a terminal with the keyboard: the Map (⌘⇧L) sent back by Esc, by ⌘⇧L again and by ⌘W; the Loop and System
 * Monitor tabs (header buttons) sent back by Esc; the sidebar's search (⌘⇧S) closed by Esc (the report's comment) — each
 * time the keyboard is the terminal's again: a command typed straight after runs in the shell. And from a Chat's
 * message box: the Map's Esc gives it back to that box.
 * Judged by `document.activeElement` and the shell's own output (`echo T335-$((<n>+1))`). On origin/main the keyboard
 * is on the body after each way back (the checks are soft, so a run there lists all six) and the letters go nowhere.
 * The Chat case already holds on origin/main (the Chat view takes its box back when shown) — it stays as a guard.
 * T335_SHOTS=<folder> keeps `<T335_LABEL or after>-*.png` there before the checks.
 */

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const LABEL = process.env.T335_LABEL ?? 'after'
const S = 's-t335-shell'
const C = 's-t335-chat'
const CONV = '00000000-0000-4000-8000-0000000c3350'
const slug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')

let ctx: LaunchResult | null = null
const dirs: string[] = []
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

async function press(app: ElectronApplication, keyCode: string, modifiers: string[]): Promise<void> {
    await app.evaluate(({ BrowserWindow }, [code, mods]) => {
        const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().includes('index.html')) ?? BrowserWindow.getAllWindows()[0]
        win.webContents.sendInputEvent({ type: 'keyDown', keyCode: code as string, modifiers: mods as never })
        win.webContents.sendInputEvent({ type: 'keyUp', keyCode: code as string, modifiers: mods as never })
    }, [keyCode, modifiers] as const)
}

async function keyboardAt(page: Page): Promise<string> {
    return page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null
        if (!el || el === document.body) return 'body'
        const session = el.closest('[data-session-id]')?.getAttribute('data-session-id')
        if (el.classList.contains('xterm-helper-textarea') && session) return `terminal:${session}`
        if (el.getAttribute('data-testid') === 'chat-composer' && session) return `chat:${session}`
        return `other:${el.tagName.toLowerCase()}:${el.getAttribute('data-testid') ?? ''}`
    })
}

const pageInFront = (page: Page) => page.locator('[data-page-tab][data-active="true"]')

async function shot(page: Page, name: string): Promise<void> {
    const out = process.env.T335_SHOTS
    if (!out) return
    fs.mkdirSync(out, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(out, `${LABEL}-${name}.png`) })
}

let run = 0
/** the keyboard is the shell's: a command typed now runs there */
async function typesIntoShell(page: Page, route: string): Promise<void> {
    // soft, and a click to carry on: a run on origin/main lists every way back that loses the keyboard, not only the first
    let at = await keyboardAt(page)
    for (let tries = 0; at !== `terminal:${S}` && tries < 30; tries++) {
        await page.waitForTimeout(100)
        at = await keyboardAt(page)
    }
    expect.soft(at, `keyboard after ${route}`).toBe(`terminal:${S}`)
    if ((await keyboardAt(page)) !== `terminal:${S}`) await page.locator(`[data-session-id="${S}"] .xterm-screen`).click()
    run += 1
    await page.keyboard.type(`echo T335-$((${run * 10}+1))`)
    await page.keyboard.press('Enter')
    await waitForBufferText(page, S, `T335-${run * 10 + 1}`, 10_000)
}

test('T335 86fd5a37: back from the Map, Loop, System Monitor and the sidebar search, the terminal has the keyboard', async () => {
    test.setTimeout(180_000)
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t335-ws-'))
    dirs.push(ws)
    ctx = await launchAppWithWorkspaces([{ id: 'ws-t335', name: 'T335WS', path: ws, sessions: [{ id: S, name: 'T335 shell' }] }],
        { settings: { showHomeWorkspace: false }, env: { CLIMANAGER_HOME: path.join(ws, '.clim') } })
    const { app, page } = ctx
    await resizeMainWindow(app, 1200, 800)
    await page.getByText('T335 shell', { exact: true }).first().click()
    await page.waitForFunction((id) => Boolean((window as unknown as { __termDebug?: { ids: () => string[] } }).__termDebug?.ids().includes(id)), S, { timeout: 30_000 })
    await page.locator(`[data-session-id="${S}"] .xterm-screen`).click()
    await expect.poll(() => keyboardAt(page)).toBe(`terminal:${S}`)

    // Map: Esc
    await press(app, 'L', ['meta', 'shift'])
    await expect(pageInFront(page)).toHaveAttribute('data-page-tab', 'app:map', { timeout: 5_000 })
    await page.keyboard.press('Escape')
    await expect(pageInFront(page)).toHaveCount(0, { timeout: 3_000 })
    await shot(page, '86fd5a37-map-esc')
    await typesIntoShell(page, 'the Map Esc')

    // Map: ⌘⇧L again
    await press(app, 'L', ['meta', 'shift'])
    await expect(pageInFront(page)).toHaveAttribute('data-page-tab', 'app:map', { timeout: 5_000 })
    await press(app, 'L', ['meta', 'shift'])
    await expect(pageInFront(page)).toHaveCount(0, { timeout: 3_000 })
    await typesIntoShell(page, 'Map shortcut again')

    // Map: ⌘W closes the tab
    await press(app, 'L', ['meta', 'shift'])
    await expect(pageInFront(page)).toHaveAttribute('data-page-tab', 'app:map', { timeout: 5_000 })
    await press(app, 'W', ['meta'])
    await expect(page.locator('[data-page-tab="app:map"]')).toHaveCount(0, { timeout: 3_000 })
    await typesIntoShell(page, 'Map closed by its shortcut')

    // Loop and System Monitor, opened by their header buttons, sent back by Esc
    for (const [button, tab] of [['[data-loop-button]', 'app:loop'], ['[title="System Monitor"]', 'app:monitor']] as const) {
        await page.locator(button).first().click()
        await expect(pageInFront(page)).toHaveAttribute('data-page-tab', tab, { timeout: 5_000 })
        // the page has the keyboard while it is in front (where Esc is the page's)
        await page.locator('[data-page-tab][data-active="true"]').waitFor()
        await page.keyboard.press('Escape')
        await expect(pageInFront(page)).toHaveCount(0, { timeout: 3_000 })
        await typesIntoShell(page, `${tab} Esc`)
    }

    // the sidebar's search: ⌘⇧S, Esc
    await press(app, 'S', ['meta', 'shift'])
    await expect(page.getByTestId('sidebar-search-input')).toBeFocused({ timeout: 3_000 })
    await page.keyboard.type('zqsearch')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('sidebar-search-input')).toHaveCount(0, { timeout: 3_000 })
    await typesIntoShell(page, 'the sidebar search Esc')
    expect(await termText(page, S)).not.toContain('zqsearch')
})

test('T335 86fd5a37: back from the Map, a Chat\'s message box has the keyboard again', async () => {
    test.setTimeout(180_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t335-'))
    dirs.push(home)
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const transcript = path.join(claudeDir, 'projects', slug(project), `${CONV}.jsonl`)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.writeFileSync(transcript, '')
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w-t335', name: 'T335 project', path: project, sessions: [
            { id: C, name: 'T335 chat', cliSessionId: CONV, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript} --work-ms 200` }
        ] }],
        { settings: { showHomeWorkspace: false }, env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim') } }
    )
    const { app, page } = ctx
    await resizeMainWindow(app, 1200, 800)
    await waitForBufferText(page, C, 'Claude Code (mock)', 20_000)
    await page.getByText('T335 chat', { exact: true }).first().click()
    if ((await page.getByTestId('view-toggle').getAttribute('data-mode')) !== 'chat') await page.getByTestId('view-toggle-chat').click()
    const composer = page.locator(`[data-testid="chat-view"][data-session-id="${C}"] [data-testid="chat-composer"]`).first()
    await expect(composer).toBeVisible({ timeout: 15_000 })
    await composer.click()
    await expect.poll(() => keyboardAt(page)).toBe(`chat:${C}`)

    await press(app, 'L', ['meta', 'shift'])
    await expect(pageInFront(page)).toHaveAttribute('data-page-tab', 'app:map', { timeout: 5_000 })
    await page.keyboard.press('Escape')
    await expect(pageInFront(page)).toHaveCount(0, { timeout: 3_000 })
    await expect.poll(() => keyboardAt(page), { timeout: 3_000 }).toBe(`chat:${C}`)
    await page.keyboard.type('back in the box')
    await expect(composer).toHaveValue('back in the box')
})

/**
 * Found by the team lead (fb-1205b, no report id): at 640 with the sidebar open and no session chosen, a page tab (Loop)
 * in front — the main header's «Select a workspace to get started» wrapped to three lines and ran over the tab row's
 * «Loop». It stays one line now, cut short, above the tab row. On origin/main it is three lines high.
 */
test('T335 team lead: at 640 the header\'s «Select a workspace» stays one line above the tab row', async () => {
    test.setTimeout(120_000)
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t335-hint-'))
    dirs.push(ws)
    ctx = await launchAppWithWorkspaces([{ id: 'ws-t335h', name: 'T335 hint', path: ws, sessions: [{ id: 's-t335-h', name: 'T335 idle' }] }],
        { settings: { showHomeWorkspace: false }, env: { CLIMANAGER_HOME: path.join(ws, '.clim') } })
    const { app, page } = ctx
    await resizeMainWindow(app, 640, 800)
    const hint = page.locator('span', { hasText: /^Select a workspace to get started$/ }).first()
    await expect(hint).toBeVisible({ timeout: 15_000 })
    await page.locator('[data-loop-button]').first().click()
    await expect(pageInFront(page)).toHaveAttribute('data-page-tab', 'app:loop', { timeout: 5_000 })
    await shot(page, 'lead-640-loop')
    const box = await hint.boundingBox()
    const lineHeight = await hint.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight) || parseFloat(getComputedStyle(el).fontSize) * 1.5)
    expect(box!.height).toBeLessThanOrEqual(lineHeight + 1)
    const tabRow = await page.locator('[data-page-tab="app:loop"]').boundingBox()
    expect(box!.y + box!.height).toBeLessThanOrEqual(tabRow!.y + 0.5)
})

/**
 * Review of the fix (no report): giving the keyboard back must not type into a session nobody gave it to.
 *  - the sidebar search closed while the Map is in front: the terminal under the Map does not get it;
 *  - the Control API shows another session while the Map is in front (the Map goes back): that session's terminal
 *    does not get the keyboard (App keeps an API-shown session's terminal unfocused on purpose).
 */
test('T335 review: no keyboard for a session under a page, nor for one the Control API brought forward', async () => {
    test.setTimeout(150_000)
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t335-api-'))
    dirs.push(ws)
    const home = path.join(ws, '.clim')
    const OTHER = 's-t335-other'
    ctx = await launchAppWithWorkspaces([{ id: 'ws-t335a', name: 'T335 api', path: ws, sessions: [{ id: S, name: 'T335 shell' }, { id: OTHER, name: 'T335 other' }] }],
        { settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 } }, env: { CLIMANAGER_HOME: home } })
    const { app, page } = ctx
    await resizeMainWindow(app, 1200, 800)
    await page.getByText('T335 shell', { exact: true }).first().click()
    await page.waitForFunction((ids) => ids.every((id) => (window as unknown as { __termDebug?: { ids: () => string[] } }).__termDebug?.ids().includes(id)), [S, OTHER], { timeout: 30_000 })
    await page.locator(`[data-session-id="${S}"] .xterm-screen`).click()
    await expect.poll(() => keyboardAt(page)).toBe(`terminal:${S}`)

    // the sidebar search over the Map, closed by Esc: the terminal under the Map stays without the keyboard
    await press(app, 'L', ['meta', 'shift'])
    await expect(pageInFront(page)).toHaveAttribute('data-page-tab', 'app:map', { timeout: 5_000 })
    await press(app, 'S', ['meta', 'shift'])
    await expect(page.getByTestId('sidebar-search-input')).toBeFocused({ timeout: 3_000 })
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('sidebar-search-input')).toHaveCount(0)
    await page.waitForTimeout(800)
    expect(await keyboardAt(page)).not.toMatch(/^terminal:/)
    await expect(pageInFront(page)).toHaveAttribute('data-page-tab', 'app:map')

    // the Control API shows the other session while the Map is in front
    const discovery = JSON.parse(fs.readFileSync(path.join(home, 'control-api.json'), 'utf8')) as { url: string; token: string }
    const res = await fetch(`${discovery.url}/v1/sessions/${OTHER}/focus`, { method: 'POST', headers: { Authorization: `Bearer ${discovery.token}`, 'X-Client-Name': 't335' } })
    expect(res.status).toBe(200)
    await expect(pageInFront(page)).toHaveCount(0, { timeout: 5_000 })
    await page.waitForTimeout(1_500)
    expect(await keyboardAt(page)).not.toBe(`terminal:${OTHER}`)
})

/**
 * Review #303 (3), scene A: a Chat box on a page — the Board's session pane (ChatView inPanel) — is not where the
 * keyboard goes back to. The person types in the terminal, opens the Board, clicks into a session pane's box, closes the
 * Board: the terminal has the keyboard. On the build before the review the pane's box was the record, gone with the
 * Board, and the keyboard stayed on the body.
 */
test('T335 review: a Board session pane\'s box is not where the keyboard goes back to', async () => {
    test.setTimeout(180_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t335-peek-'))
    dirs.push(home)
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const transcript = path.join(claudeDir, 'projects', slug(project), `${CONV}.jsonl`)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.writeFileSync(transcript, '')
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w-t335p', name: 'T335 peek', path: project, sessions: [
            { id: S, name: 'T335 shell' },
            { id: C, name: 'T335 chat', cliSessionId: CONV, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript} --work-ms 200` }
        ] }],
        { settings: { showHomeWorkspace: false }, env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim') } }
    )
    const { app, page } = ctx
    await resizeMainWindow(app, 1280, 800)
    await waitForBufferText(page, C, 'Claude Code (mock)', 20_000)
    await page.getByText('T335 shell', { exact: true }).first().click()
    await page.locator(`[data-session-id="${S}"] .xterm-screen`).click()
    await expect.poll(() => keyboardAt(page)).toBe(`terminal:${S}`)

    await press(app, '4', ['meta'])
    await expect(pageInFront(page)).toHaveAttribute('data-page-tab', 'app:board', { timeout: 5_000 })
    await page.locator(`[data-board-card="${C}"]`).click()
    const paneBox = page.locator(`[data-session-peek="${C}"] [data-testid="chat-composer"]`).first()
    await expect(paneBox).toBeVisible({ timeout: 10_000 })
    await paneBox.click()
    await expect(paneBox).toBeFocused()
    await page.locator('[data-page-tab-close="app:board"]').click()
    await expect(page.locator('[data-page-tab="app:board"]')).toHaveCount(0, { timeout: 3_000 })
    await shot(page, 'review-board-pane-closed')
    await typesIntoShell(page, 'the Board closed after its session pane had the keyboard')
})

/**
 * Review #303 (3), scene B: split view — after a rename the keyboard goes to the pane the person made active (its tab),
 * not the one typed in before; and a dialog that opened meanwhile keeps it (no terminal behind it gets it). On the build
 * before the review the keyboard went to the pane typed in last, and to the terminal behind the dialog.
 */
test('T335 review: split view gives it to the active pane; a dialog opened meanwhile keeps it', async () => {
    test.setTimeout(180_000)
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t335-split-'))
    dirs.push(ws)
    const S2 = 's-t335-second'
    ctx = await launchAppWithWorkspaces([{ id: 'ws-t335s', name: 'T335 split', path: ws, sessions: [{ id: S, name: 'T335 shell' }, { id: S2, name: 'T335 second' }] }],
        { settings: { showHomeWorkspace: false }, env: { CLIMANAGER_HOME: path.join(ws, '.clim') } })
    const { app, page } = ctx
    await resizeMainWindow(app, 1280, 800)
    await page.waitForFunction((ids) => ids.every((id) => (window as unknown as { __termDebug?: { ids: () => string[] } }).__termDebug?.ids().includes(id)), [S, S2], { timeout: 30_000 })
    await chooseSidebarView(page, 'list')
    for (const id of [S, S2]) {
        await page.locator(`[data-testid="sidebar-all-sessions"] [data-session-item="${id}"]`).hover()
        await page.locator(`[data-session-select="${id}"]`).click()
    }
    await page.getByTestId('session-selection-split').click()
    await expect(page.locator(`[data-pane-header="${S2}"]`)).toBeVisible({ timeout: 10_000 })
    await page.keyboard.press('Escape')

    // typed in the first pane, then the second made active by its tab
    await page.locator(`[data-session-id="${S}"] .xterm-screen`).click()
    await expect.poll(() => keyboardAt(page)).toBe(`terminal:${S}`)
    await page.locator(`[data-session-tab="${S2}"]`).click()
    await expect(page.locator(`[data-pane-header="${S2}"]`)).toHaveClass(/bg-blue-500\/10/, { timeout: 3_000 })
    await press(app, 'R', ['meta'])
    const field = page.locator('input:focus')
    await expect(field).toHaveCount(1, { timeout: 3_000 })
    await field.fill('T335 second renamed')
    await page.keyboard.press('Enter')
    let at = await keyboardAt(page)
    for (let tries = 0; at !== `terminal:${S2}` && tries < 30; tries++) {
        await page.waitForTimeout(100)
        at = await keyboardAt(page)
    }
    await shot(page, 'review-split-active-pane')
    expect.soft(at, 'keyboard after a rename in split view').toBe(`terminal:${S2}`)

    // a dialog opens while the keyboard is on its way back: it keeps it
    await press(app, 'S', ['meta', 'shift'])
    await expect(page.getByTestId('sidebar-search-input')).toBeFocused({ timeout: 3_000 })
    await page.evaluate(() => {
        const dialog = document.createElement('div')
        dialog.setAttribute('aria-modal', 'true')
        dialog.setAttribute('data-t335-dialog', '')
        document.body.appendChild(dialog)
    })
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('sidebar-search-input')).toHaveCount(0)
    await page.waitForTimeout(1_200)
    expect.soft(await keyboardAt(page), 'keyboard with a dialog open').not.toMatch(/^terminal:/)
})

/**
 * Review #303 follow-up: the split view's «active pane first» is the person's pick only — the Control API's `focus` on
 * the other pane (the Map going back for it) makes that pane active, and it still gets no keyboard nobody gave it.
 */
test('T335 review: in split view a pane the Control API made active gets no keyboard', async () => {
    test.setTimeout(150_000)
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t335-apisplit-'))
    dirs.push(ws)
    const home = path.join(ws, '.clim')
    const B = 's-t335-api-b'
    ctx = await launchAppWithWorkspaces([{ id: 'ws-t335as', name: 'T335 api split', path: ws, sessions: [{ id: S, name: 'T335 shell' }, { id: B, name: 'T335 api b' }] }],
        { settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 } }, env: { CLIMANAGER_HOME: home } })
    const { app, page } = ctx
    await resizeMainWindow(app, 1280, 800)
    await page.waitForFunction((ids) => ids.every((id) => (window as unknown as { __termDebug?: { ids: () => string[] } }).__termDebug?.ids().includes(id)), [S, B], { timeout: 30_000 })
    await chooseSidebarView(page, 'list')
    for (const id of [S, B]) {
        await page.locator(`[data-testid="sidebar-all-sessions"] [data-session-item="${id}"]`).hover()
        await page.locator(`[data-session-select="${id}"]`).click()
    }
    await page.getByTestId('session-selection-split').click()
    await expect(page.locator(`[data-pane-header="${B}"]`)).toBeVisible({ timeout: 10_000 })
    await page.locator(`[data-session-id="${S}"] .xterm-screen`).click()
    await expect.poll(() => keyboardAt(page)).toBe(`terminal:${S}`)

    await press(app, 'L', ['meta', 'shift'])
    await expect(pageInFront(page)).toHaveAttribute('data-page-tab', 'app:map', { timeout: 5_000 })
    const discovery = JSON.parse(fs.readFileSync(path.join(home, 'control-api.json'), 'utf8')) as { url: string; token: string }
    const res = await fetch(`${discovery.url}/v1/sessions/${B}/focus`, { method: 'POST', headers: { Authorization: `Bearer ${discovery.token}`, 'X-Client-Name': 't335' } })
    expect(res.status).toBe(200)
    await expect(pageInFront(page)).toHaveCount(0, { timeout: 5_000 })
    await expect(page.locator(`[data-pane-header="${B}"]`)).toHaveClass(/bg-blue-500\/10/, { timeout: 3_000 })
    await page.waitForTimeout(1_500)
    await shot(page, 'review-api-split')
    expect(await keyboardAt(page)).not.toBe(`terminal:${B}`)
})
