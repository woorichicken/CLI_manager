import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, resizeMainWindow } from './helpers'

/**
 * T338 — Settings › Chat's switches have names; Theme's Light cannot be picked (fb-1205b e3e6d682 · c684259e), in the app.
 *
 *  - e3e6d682 «Settings > Chat 토글 8개에 접근성 이름이 없어»: every button in the Chat tab has an accessible name (Chromium's
 *    own accessibility tree, as the report read it) — none is a bare switch; each switch is named after its row.
 *  - c684259e «Theme 를 Light 로 저장해도 앱 화면이 하나도 밝아지지 않는다» (team lead: do not apply the light rules, make
 *    Light unpickable): the Light option is there, off, saying it is not ready; a stored «light» shows as Dark and is left
 *    as stored (Save writes it back unchanged).
 * On origin/main seven switches have no name and Light can be picked (and shows as picked when stored).
 * T338_SHOTS=<folder> keeps `<T338_LABEL or after>-*.png` there before the checks.
 */

const LABEL = process.env.T338_LABEL ?? 'after'

let ctx: LaunchResult | null = null
const dirs: string[] = []
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

async function openSettings(app: ElectronApplication, page: Page): Promise<void> {
    await app.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().includes('index.html')) ?? BrowserWindow.getAllWindows()[0]
        win.webContents.sendInputEvent({ type: 'keyDown', keyCode: ',', modifiers: ['meta'] })
        win.webContents.sendInputEvent({ type: 'keyUp', keyCode: ',', modifiers: ['meta'] })
    })
    await expect(page.getByTestId('settings-search')).toBeVisible({ timeout: 5_000 })
}

async function shot(page: Page, name: string): Promise<void> {
    const out = process.env.T338_SHOTS
    if (!out) return
    fs.mkdirSync(out, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(out, `${LABEL}-${name}.png`) })
}

async function launch(): Promise<LaunchResult> {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t338-ws-'))
    dirs.push(ws)
    ctx = await launchAppWithWorkspaces([{ id: 'ws-t338', name: 'T338WS', path: ws, sessions: [{ id: 's-t338', name: 'T338 shell' }] }],
        { settings: { showHomeWorkspace: false, theme: 'light' } })
    await resizeMainWindow(ctx.app, 1200, 800)
    return ctx
}

test('T338 e3e6d682: every button in Settings › Chat has an accessible name; each switch says its row', async () => {
    test.setTimeout(120_000)
    const { app, page } = await launch()
    await openSettings(app, page)
    await page.getByTestId('settings-category-chat').click()
    await expect(page.getByTestId('chat-view-settings')).toBeVisible()
    await shot(page, 'e3e6d682-chat')

    // the accessibility tree Chromium builds — the names a screen reader reads
    const cdp = await page.context().newCDPSession(page)
    const { nodes } = await cdp.send('Accessibility.getFullAXTree') as { nodes: { role?: { value?: string }; name?: { value?: string }; backendDOMNodeId?: number; ignored?: boolean }[] }
    const panelButtons = await page.getByTestId('chat-view-settings').locator('button').evaluateAll((buttons) => buttons.map((b) => b.getAttribute('data-testid') ?? b.textContent ?? ''))
    expect(panelButtons.length).toBeGreaterThan(0)
    // every button node in the tree with no name: none may sit in the Chat tab
    const unnamed: string[] = []
    for (const node of nodes) {
        if (node.ignored || node.role?.value !== 'button' || (node.name?.value ?? '').trim() || !node.backendDOMNodeId) continue
        const { object } = await cdp.send('DOM.resolveNode', { backendNodeId: node.backendDOMNodeId }) as { object: { objectId?: string } }
        if (!object.objectId) continue
        const { result } = await cdp.send('Runtime.callFunctionOn', {
            objectId: object.objectId,
            functionDeclaration: 'function () { return this.closest("[data-testid=chat-view-settings]") ? (this.getAttribute("data-testid") || "button") : "" }',
            returnByValue: true
        }) as { result: { value: string } }
        if (result.value) unnamed.push(result.value)
    }
    expect(unnamed).toEqual([])

    // the switches by the names on screen
    for (const [name, testId] of [
        ['Enter sends', 'chat-setting-enter-sends'],
        ['Collapse work', 'chat-setting-fold-work'],
        ['Keep my last message on top', 'chat-setting-pin-last'],
        ['Open files in the app', 'chat-setting-open-in-app'],
        ['Quick replies', 'chat-setting-quick-replies'],
        ['Keep dictation log', 'chat-setting-dictation-log'],
        ['Also keep audio', 'chat-setting-dictation-audio'],
    ]) {
        await expect(page.getByRole('button', { name, exact: true })).toHaveAttribute('data-testid', testId)
    }
})

test('T338 c684259e: Light cannot be picked; a stored light shows as Dark and is kept as stored', async () => {
    test.setTimeout(120_000)
    const { app, page, userDataDir } = await launch()
    await openSettings(app, page)
    const theme = page.locator('select').filter({ has: page.locator('option[value="light"]') }).first()
    await expect(theme).toBeVisible()
    await shot(page, 'c684259e-theme')
    await expect(theme).toHaveValue('dark')
    const light = theme.locator('option[value="light"]')
    await expect(light).toBeDisabled()
    await expect(light).toHaveText(/not ready/i)
    // Save leaves the stored value alone
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page.getByTestId('settings-search')).toHaveCount(0, { timeout: 5_000 })
    const stored = JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8')) as { settings?: { theme?: string } }
    expect(stored.settings?.theme).toBe('light')
})
