import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, resizeMainWindow, termText, waitForBufferText } from './helpers'

/**
 * T334 — Settings and the keyboard (fb-1205b 101a2274 · 4573feea), in the app.
 *
 *  - 101a2274 «⌘, 로 Settings 를 열어도 키보드 포커스가 뒤의 터미널·Chat 입력칸에 남는다»: from a terminal with the
 *    keyboard, ⌘, puts it in Settings' search box; what is typed lands there, never in the shell; a click on Settings'
 *    text keeps it inside; ⌘J does not open the memo behind; closing gives it back to that terminal (a command typed then
 *    runs in the shell).
 *  - 4573feea «Settings 창이 Esc 로 닫히지 않음»: Esc clears the search's words first, then closes; from a tab button it
 *    closes; an edit not saved is dropped (Esc = Cancel); a window inside (the template editor) closes first, and Esc
 *    while a shortcut is being recorded cancels the recording only.
 * Judged by `document.activeElement` and the shell's own output (`echo T334-$((40+2))` prints T334-42 only if the shell
 * ran it). Keys that open Settings go through main (`sendInputEvent`, as T54) — what a real press meets.
 * On origin/main the keyboard stays in the terminal (the typed letters reach the shell) and Esc leaves Settings open.
 * T334_SHOTS=<folder> keeps `<T334_LABEL or after>-*.png` there before the checks.
 */

const LABEL = process.env.T334_LABEL ?? 'after'
const S = 's-t334-shell'

let ctx: LaunchResult | null = null
const dirs: string[] = []
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

async function launch(): Promise<LaunchResult> {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t334-ws-'))
    dirs.push(ws)
    ctx = await launchAppWithWorkspaces([{ id: 'ws-t334', name: 'T334WS', path: ws, sessions: [{ id: S, name: 'T334 shell' }] }],
        { settings: { showHomeWorkspace: false } })
    await resizeMainWindow(ctx.app, 1200, 800)
    await ctx.page.getByText('T334 shell', { exact: true }).first().click()
    await ctx.page.waitForFunction((id) => Boolean((window as unknown as { __termDebug?: { ids: () => string[] } }).__termDebug?.ids().includes(id)), S, { timeout: 30_000 })
    await waitForBufferText(ctx.page, S, '%', 20_000).catch(() => undefined)
    return ctx
}

async function press(app: ElectronApplication, keyCode: string, modifiers: string[] = ['meta']): Promise<void> {
    await app.evaluate(({ BrowserWindow }, [code, mods]) => {
        const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().includes('index.html')) ?? BrowserWindow.getAllWindows()[0]
        win.webContents.sendInputEvent({ type: 'keyDown', keyCode: code as string, modifiers: mods as never })
        win.webContents.sendInputEvent({ type: 'keyUp', keyCode: code as string, modifiers: mods as never })
    }, [keyCode, modifiers] as const)
}

/** where the keyboard is: a session's terminal input, inside Settings, or the body */
async function keyboardAt(page: Page): Promise<string> {
    return page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null
        if (!el || el === document.body) return 'body'
        // Settings' window: the overlay its search box sits in (the same on origin/main, which has no marker of its own)
        const settings = document.querySelector('[data-testid="settings-search"]')?.closest('.fixed')
        if (settings?.contains(el)) return `settings:${el.getAttribute('data-testid') ?? el.tagName.toLowerCase()}`
        const session = el.closest('[data-session-id]')?.getAttribute('data-session-id')
        if (el.classList.contains('xterm-helper-textarea') && session) return `terminal:${session}`
        return `other:${el.tagName.toLowerCase()}`
    })
}

const settingsOpen = (page: Page) => page.getByTestId('settings-search')
const search = (page: Page) => page.getByTestId('settings-search')

async function focusTerminal(page: Page): Promise<void> {
    await page.locator(`[data-session-id="${S}"] .xterm-screen`).click()
    await expect.poll(() => keyboardAt(page)).toBe(`terminal:${S}`)
}

async function shot(page: Page, name: string): Promise<void> {
    const out = process.env.T334_SHOTS
    if (!out) return
    fs.mkdirSync(out, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(out, `${LABEL}-${name}.png`) })
}

test('T334 101a2274: Settings takes the keyboard from the terminal and gives it back on close', async () => {
    test.setTimeout(150_000)
    const { app, page } = await launch()
    await focusTerminal(page)
    await press(app, ',')
    await expect(settingsOpen(page)).toBeVisible({ timeout: 5_000 })
    await page.keyboard.type('qzx')
    await shot(page, '101a2274-typed')
    await expect.poll(() => keyboardAt(page), { timeout: 3_000 }).toBe('settings:settings-search')
    await expect(search(page)).toHaveValue('qzx')
    expect(await termText(page, S)).not.toContain('qzx')

    // a click on Settings' own text keeps the keyboard in Settings
    await page.locator('h2', { hasText: /^Settings$/ }).click()
    expect(await keyboardAt(page)).toMatch(/^settings:/)
    // ⌘J does not open the memo behind Settings (it would take the keyboard out of sight)
    await press(app, 'J')
    await page.waitForTimeout(400)
    await expect(page.locator('[data-session-memo-panel]')).toHaveCount(0)
    expect(await keyboardAt(page)).toMatch(/^settings:/)

    // close (Cancel): the keyboard is the terminal's again — a command typed now runs in the shell
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(settingsOpen(page)).toHaveCount(0)
    await expect.poll(() => keyboardAt(page), { timeout: 3_000 }).toBe(`terminal:${S}`)
    await page.keyboard.type('echo T334-$((40+2))')
    await page.keyboard.press('Enter')
    await waitForBufferText(page, S, 'T334-42', 10_000)
    expect(await termText(page, S)).not.toContain('qzx')
})

test('T334 4573feea: Esc clears the search, then closes; closes from a tab button and drops what was not saved', async () => {
    test.setTimeout(150_000)
    const { app, page } = await launch()
    await focusTerminal(page)
    await press(app, ',')
    await expect(settingsOpen(page)).toBeVisible({ timeout: 5_000 })
    await press(app, 'F')
    await page.keyboard.type('worktree')
    await expect(search(page)).toHaveValue('worktree')
    await page.keyboard.press('Escape')
    await expect(search(page)).toHaveValue('')
    await expect(settingsOpen(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await shot(page, '4573feea-esc2')
    await expect(settingsOpen(page)).toHaveCount(0, { timeout: 3_000 })
    await expect.poll(() => keyboardAt(page), { timeout: 3_000 }).toBe(`terminal:${S}`)

    // from a tab button
    await press(app, ',')
    await page.getByTestId('settings-category-sidebar').click()
    await page.keyboard.press('Escape')
    await expect(settingsOpen(page)).toHaveCount(0, { timeout: 3_000 })

    // an edit not saved is dropped
    await press(app, ',')
    await page.getByTestId('settings-category-chat').click()
    const enterSends = page.getByTestId('chat-setting-enter-sends')
    const before = await enterSends.getAttribute('aria-pressed')
    await enterSends.click()
    await expect(enterSends).not.toHaveAttribute('aria-pressed', before ?? '')
    await page.keyboard.press('Escape')
    await expect(settingsOpen(page)).toHaveCount(0, { timeout: 3_000 })
    await press(app, ',')
    await page.getByTestId('settings-category-chat').click()
    await expect(page.getByTestId('chat-setting-enter-sends')).toHaveAttribute('aria-pressed', before ?? '')

    // a window inside closes first: the template editor
    await page.getByTestId('settings-category-templates').click()
    await page.getByRole('button', { name: /Add Template/ }).click()
    await expect(page.getByTestId('template-edit-dialog')).toBeVisible()
    await shot(page, '4573feea-template')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('template-edit-dialog')).toHaveCount(0)
    await expect(settingsOpen(page)).toBeVisible()

    // Esc while a shortcut is recorded cancels the recording, Settings stays
    await page.getByTestId('settings-category-keyboard').click()
    await page.getByRole('button', { name: /^⌘\]$/ }).first().click()
    await expect(page.getByRole('button', { name: 'Press keys...' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('button', { name: 'Press keys...' })).toHaveCount(0)
    await expect(settingsOpen(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(settingsOpen(page)).toHaveCount(0, { timeout: 3_000 })
})

/** 101a2274's other path: the keyboard in a Chat's message box when ⌘, opens Settings. */
test('T334 101a2274: from a Chat box, what is typed in Settings stays out of the box, and the box has the keyboard back', async () => {
    test.setTimeout(150_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t334-'))
    dirs.push(home)
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const conv = '00000000-0000-4000-8000-0000000c3340'
    const transcript = path.join(claudeDir, 'projects', project.replace(/[^A-Za-z0-9]/g, '-'), `${conv}.jsonl`)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.writeFileSync(transcript, '')
    const C = 's-t334-chat'
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w-t334c', name: 'T334 chat', path: project, sessions: [
            { id: C, name: 'T334 agent', cliSessionId: conv, cliToolName: 'claude', cliCommand: `node ${path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')} --transcript ${transcript} --work-ms 200` }
        ] }],
        { settings: { showHomeWorkspace: false }, env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim') } }
    )
    const { app, page } = ctx
    await resizeMainWindow(app, 1200, 800)
    await waitForBufferText(page, C, 'Claude Code (mock)', 20_000)
    await page.getByText('T334 agent', { exact: true }).first().click()
    if ((await page.getByTestId('view-toggle').getAttribute('data-mode')) !== 'chat') await page.getByTestId('view-toggle-chat').click()
    const composer = page.locator(`[data-testid="chat-view"][data-session-id="${C}"] [data-testid="chat-composer"]`).first()
    await expect(composer).toBeVisible({ timeout: 15_000 })
    await composer.click()
    await press(app, ',')
    await expect(settingsOpen(page)).toBeVisible({ timeout: 5_000 })
    await page.keyboard.type('xy')
    await expect(search(page)).toHaveValue('xy')
    await expect(composer).toHaveValue('')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await expect(settingsOpen(page)).toHaveCount(0, { timeout: 3_000 })
    await expect(composer).toBeFocused({ timeout: 3_000 })

    // Review #303 (4): the Mine key from the box works (control) — not with AltGr held (off macOS AltGr+M types a
    // character), and not from the memo's text, where the key is the field's
    const mine = page.locator(`[data-testid="chat-view"][data-session-id="${C}"]`).first().getByTestId('chat-only-mine')
    await expect(mine).toHaveAttribute('aria-pressed', 'false')
    const keyM = (altGraph: boolean) => page.evaluate((altGr) => {
        const init = { key: 'µ', code: 'KeyM', metaKey: true, altKey: true, modifierAltGraph: altGr, bubbles: true, cancelable: true }
        ;(document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', init))
    }, altGraph)
    // soft, and set back: a run on the build before the review shows both the AltGr and the memo case
    const offAgain = async (): Promise<void> => {
        if ((await mine.getAttribute('aria-pressed')) === 'true') await mine.click()
        await expect(mine).toHaveAttribute('aria-pressed', 'false')
    }
    await keyM(true)
    await page.waitForTimeout(400)
    await expect.soft(mine, 'Mine after ⌥⌘M with AltGr').toHaveAttribute('aria-pressed', 'false')
    await offAgain()
    await keyM(false)
    await expect(mine).toHaveAttribute('aria-pressed', 'true', { timeout: 3_000 })
    await keyM(false)
    await expect(mine).toHaveAttribute('aria-pressed', 'false', { timeout: 3_000 })
    await press(app, 'J')
    const memoBox = page.locator('[data-session-memo-panel] textarea').first()
    await expect(memoBox).toBeFocused({ timeout: 3_000 })
    await press(app, 'M', ['meta', 'alt'])
    await page.waitForTimeout(400)
    await shot(page, 'review-mine-from-memo')
    await expect.soft(mine, 'Mine after ⌥⌘M in the memo').toHaveAttribute('aria-pressed', 'false')
})

/**
 * Review #303 (2): Esc in Settings › Remote hosts' add form closes the form only — Settings stays (with what else was
 * changed); the next Esc closes Settings. On the build before the review Settings closed with the form.
 */
test('T334 review: Esc in the remote host form closes the form, not Settings', async () => {
    test.setTimeout(120_000)
    const { app, page } = await launch()
    await focusTerminal(page)
    await press(app, ',')
    await expect(settingsOpen(page)).toBeVisible({ timeout: 5_000 })
    await page.getByTestId('settings-category-remote-hosts').click()
    await page.getByTestId('remote-host-add').click()
    const form = page.getByTestId('remote-host-form')
    await expect(form).toBeVisible()
    await page.getByTestId('remote-host-name').fill('T334 host')
    await page.keyboard.press('Escape')
    await page.waitForTimeout(300)
    await shot(page, 'review-remote-form-esc')
    await expect(form).toHaveCount(0)
    await expect(settingsOpen(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(settingsOpen(page)).toHaveCount(0, { timeout: 3_000 })
})
