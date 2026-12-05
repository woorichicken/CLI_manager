import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, resizeMainWindow, waitForBufferText } from './helpers'

/**
 * T333 — the chat chips' and the header ‹ ›'s keys (fb-1205b 653d44b2 · d91de9f3), in the app.
 *
 *  - 653d44b2 «mine agent 둘다 단축키 필요함»: ⌥⌘M presses the Chat's Mine chip, ⌥⌘G its Agents chip — from the message
 *    box, as a click; again turns it back. Both chips' tooltips name their key. In Terminal view the keys do nothing.
 *  - d91de9f3 «이것도, 단축키가 있는지 궁금함» (the header's ‹): ⌥⌘[ goes back to the session shown before, ⌥⌘] forward
 *    again — from the terminal; the ‹ › tooltips name the keys.
 * Keys go through main (`sendInputEvent`, as T54). Judged in the DOM (the chips' aria-pressed, the lead's bubble, the
 * session whose terminal is on screen) and localStorage (Agents is one choice for every chat — `chat-hide-agents-all`).
 * On origin/main the keys do nothing and the tooltips name no key.
 * T333_SHOTS=<folder> keeps `<T333_LABEL or after>-*.png` there before the checks.
 */

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const LABEL = process.env.T333_LABEL ?? 'after'
const slug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')
const CONV = '00000000-0000-4000-8000-0000000c3330'
const A = 't333-agent'
const LEAD = 't333-lead'
const SHELL = 't333-shell'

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

async function shot(page: Page, name: string): Promise<void> {
    const out = process.env.T333_SHOTS
    if (!out) return
    fs.mkdirSync(out, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(out, `${LABEL}-${name}.png`) })
}

/** the sessions whose terminal or Chat is on screen */
async function shown(page: Page): Promise<string[]> {
    return page.evaluate((ids) => ids.filter((id) => {
        const el = document.querySelector<HTMLElement>(`[data-session-id="${id}"]`)
        return Boolean(el && el.checkVisibility({ visibilityProperty: true }) && el.getBoundingClientRect().width > 0)
    }), [A, LEAD, SHELL])
}

test('T333 653d44b2 · d91de9f3: ⌥⌘M · ⌥⌘G press Mine · Agents; ⌥⌘[ · ⌥⌘] step the header\'s ‹ ›; the tooltips name the keys', async () => {
    test.setTimeout(240_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t333-'))
    dirs.push(home)
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const transcript = path.join(claudeDir, 'projects', slug(project), `${CONV}.jsonl`)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.writeFileSync(transcript, '')
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w-t333', name: 'T333 project', path: project, sessions: [
            { id: A, name: 'T333 agent', cliSessionId: CONV, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript} --work-ms 200` },
            { id: LEAD, name: 'T333 lead' },
            { id: SHELL, name: 'T333 shell' }
        ] }],
        { settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 } }, env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim') } }
    )
    const { app, page } = ctx
    await resizeMainWindow(app, 1200, 800)
    await waitForBufferText(page, A, 'Claude Code (mock)', 20_000)

    // another session writes into the agent's chat, so the Agents chip shows
    const discovery = JSON.parse(fs.readFileSync(path.join(home, 'clim', 'control-api.json'), 'utf8')) as { url: string; token: string }
    const res = await fetch(`${discovery.url}/v1/sessions/${A}/input`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't333', 'X-Caller-Session': LEAD },
        body: JSON.stringify({ text: '[Lead] status please' })
    })
    expect(res.status).toBe(200)
    await waitForBufferText(page, A, 'Echo: [Lead] status please', 15_000)

    // the agent in Chat, the keyboard in its message box
    await page.getByText('T333 agent', { exact: true }).first().click()
    if ((await page.getByTestId('view-toggle').getAttribute('data-mode')) !== 'chat') await page.getByTestId('view-toggle-chat').click()
    const chat = page.locator(`[data-testid="chat-view"][data-session-id="${A}"]`).first()
    const composer = chat.getByTestId('chat-composer')
    await expect(composer).toBeVisible({ timeout: 15_000 })
    const mine = chat.getByTestId('chat-only-mine')
    const agents = chat.getByTestId('chat-hide-agents')
    await expect(agents).toBeVisible({ timeout: 15_000 })
    await composer.click()
    await shot(page, '653d44b2-chips')

    // the tooltips name the keys
    await expect(mine).toHaveAttribute('title', /\(⌘⌥M\)/)
    await expect(agents).toHaveAttribute('title', /\(⌘⌥G\)/)

    // ⌥⌘M: only mine — the lead's bubble goes, my own (none here) would stay; again: the whole chat
    const leadBubble = chat.locator('[data-testid="chat-turn"][data-role="user"]').filter({ hasText: '[Lead] status please' })
    await expect(mine).toHaveAttribute('aria-pressed', 'false')
    await press(app, 'M', ['meta', 'alt'])
    await expect(mine).toHaveAttribute('aria-pressed', 'true', { timeout: 3_000 })
    await expect(leadBubble).toHaveCount(0)
    await press(app, 'M', ['meta', 'alt'])
    await expect(mine).toHaveAttribute('aria-pressed', 'false', { timeout: 3_000 })
    await expect(leadBubble).toHaveCount(1)
    // typing in the box afterwards still types (the key took nothing from it)
    await expect(composer).toBeFocused()

    // ⌥⌘G: Agents hidden, for every chat; again: shown
    await press(app, 'G', ['meta', 'alt'])
    await expect(agents).toHaveAttribute('aria-pressed', 'true', { timeout: 3_000 })
    await expect(leadBubble).toHaveCount(0)
    expect(await page.evaluate(() => localStorage.getItem('chat-hide-agents-all'))).toBe('true')
    await press(app, 'G', ['meta', 'alt'])
    await expect(agents).toHaveAttribute('aria-pressed', 'false', { timeout: 3_000 })
    await expect(leadBubble).toHaveCount(1)

    // Terminal view: no chip on screen, the keys do nothing
    await page.getByTestId('view-toggle-terminal').click()
    await press(app, 'M', ['meta', 'alt'])
    await press(app, 'G', ['meta', 'alt'])
    await page.waitForTimeout(400)
    expect(await page.evaluate(() => localStorage.getItem('chat-hide-agents-all'))).toBe('false')
    await page.getByTestId('view-toggle-chat').click()
    await expect(mine).toHaveAttribute('aria-pressed', 'false')

    // the header's ‹ ›: agent → lead → shell shown, then ⌥⌘[ ⌥⌘[ back, ⌥⌘] forward
    await page.getByText('T333 lead', { exact: true }).first().click()
    await page.getByText('T333 shell', { exact: true }).first().click()
    await expect.poll(() => shown(page)).toEqual([SHELL])
    await expect(page.locator('[data-session-back]')).toHaveAttribute('title', /\(⌘⌥\[\)/)
    await expect(page.locator('[data-session-forward]')).toHaveAttribute('title', /\(⌘⌥\]\)/)
    await page.locator(`[data-session-id="${SHELL}"] .xterm-screen`).click()
    await press(app, '[', ['meta', 'alt'])
    await expect.poll(() => shown(page), { timeout: 3_000 }).toEqual([LEAD])
    await press(app, '[', ['meta', 'alt'])
    await expect.poll(() => shown(page), { timeout: 3_000 }).toEqual([A])
    await press(app, ']', ['meta', 'alt'])
    await expect.poll(() => shown(page), { timeout: 3_000 }).toEqual([LEAD])
    await shot(page, 'd91de9f3-back')
})
