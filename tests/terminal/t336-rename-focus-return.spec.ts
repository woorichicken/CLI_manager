import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { chooseSidebarView, closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, resizeMainWindow, termText, waitForBufferText } from './helpers'

/**
 * T336 — 2436e3ba «⌘R(또는 Threads 줄 더블클릭)로 세션 이름을 바꾸고 Enter·Esc 하면 키보드 포커스가 body 로 빠져», in the app.
 *
 *  - ⌘R in the sidebar, Enter and Esc: the keyboard is the terminal's it came from — a command typed straight after
 *    runs in that shell. The session is the second one in the page (the report: only the first session — «Release prep» —
 *    got the keyboard back, because the old code focused the page's first terminal, most often a hidden one).
 *    Control: letters typed before ⌘R reach the shell.
 *  - the tab's own rename (double-click), Enter: the same (the same field, the same fix).
 *  - All sessions › Threads, a row's double-click, Enter and Esc: the thread's Chat box has the keyboard.
 * Judged by `document.activeElement` and the shell's own output (`echo T336-$((<n>+1))`).
 * On origin/main the keyboard is on the body after Enter (the sidebar's field focused the first, hidden, terminal).
 * T336_SHOTS=<folder> keeps `<T336_LABEL or after>-*.png` there before the checks.
 */

const LABEL = process.env.T336_LABEL ?? 'after'
const A = 's-t336-a'
const B = 's-t336-b'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const FIXTURES = path.join(__dirname, 'fixtures/transcripts')
const PARENT = 't336-parent'
const THREAD = 't336-thread'
const conv: Record<string, string> = { [PARENT]: '00000000-0000-4000-8000-0000000a0336', [THREAD]: '00000000-0000-4000-8000-0000000b0336' }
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

/** polls, then judges softly — a run on origin/main lists each way that loses the keyboard; a click carries on */
async function keyboardBackAt(page: Page, want: string, route: string): Promise<void> {
    let at = await keyboardAt(page)
    for (let tries = 0; at !== want && tries < 30; tries++) {
        await page.waitForTimeout(100)
        at = await keyboardAt(page)
    }
    expect.soft(at, `keyboard after ${route}`).toBe(want)
}

async function shot(page: Page, name: string): Promise<void> {
    const out = process.env.T336_SHOTS
    if (!out) return
    fs.mkdirSync(out, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(out, `${LABEL}-${name}.png`) })
}

let run = 0
async function typesIntoB(page: Page, route: string): Promise<void> {
    await keyboardBackAt(page, `terminal:${B}`, route)
    if ((await keyboardAt(page)) !== `terminal:${B}`) await page.locator(`[data-session-id="${B}"] .xterm-screen`).click()
    run += 1
    await page.keyboard.type(`echo T336-$((${run * 10}+1))`)
    await page.keyboard.press('Enter')
    await waitForBufferText(page, B, `T336-${run * 10 + 1}`, 10_000)
}

test('T336 2436e3ba: after a rename by ⌘R (Enter, Esc) or on the tab, the terminal the person typed in has the keyboard', async () => {
    test.setTimeout(150_000)
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t336-ws-'))
    dirs.push(ws)
    ctx = await launchAppWithWorkspaces([{ id: 'ws-t336', name: 'T336WS', path: ws, sessions: [{ id: A, name: 'T336 first' }, { id: B, name: 'T336 second' }] }],
        { settings: { showHomeWorkspace: false } })
    const { app, page } = ctx
    await resizeMainWindow(app, 1200, 800)
    // the first session's terminal mounts first in the page: then it is hidden behind the second
    await page.getByText('T336 first', { exact: true }).first().click()
    await page.getByText('T336 second', { exact: true }).first().click()
    await page.waitForFunction((id) => Boolean((window as unknown as { __termDebug?: { ids: () => string[] } }).__termDebug?.ids().includes(id)), B, { timeout: 30_000 })
    await page.locator(`[data-session-id="${B}"] .xterm-screen`).click()
    await expect.poll(() => keyboardAt(page)).toBe(`terminal:${B}`)
    // control: letters typed before the rename reach the shell
    await typesIntoB(page, 'the click (control)')

    // ⌘R, a name, Enter
    await press(app, 'R', ['meta'])
    const field = page.locator('input:focus')
    await expect(field).toHaveCount(1, { timeout: 3_000 })
    await field.fill('T336 second renamed')
    await field.press('Enter')
    await expect(page.getByText('T336 second renamed', { exact: true }).first()).toBeVisible({ timeout: 3_000 })
    await shot(page, '2436e3ba-enter')
    await typesIntoB(page, '⌘R then Enter')

    // ⌘R, Esc
    await press(app, 'R', ['meta'])
    await expect(page.locator('input:focus')).toHaveCount(1, { timeout: 3_000 })
    await page.keyboard.type('x')
    await page.keyboard.press('Escape')
    await expect(page.getByText('T336 second renamed', { exact: true }).first()).toBeVisible()
    await typesIntoB(page, '⌘R then Esc')

    // the tab's rename (double-click its name), Enter
    const tab = page.locator(`[data-session-tab="${B}"]`)
    await tab.dblclick()
    const tabField = page.locator('[data-session-tab-rename]')
    await expect(tabField).toBeFocused({ timeout: 3_000 })
    await tabField.fill('T336 tab renamed')
    await tabField.press('Enter')
    await expect(tab).toContainText('T336 tab renamed', { timeout: 3_000 })
    await typesIntoB(page, 'the tab rename then Enter')
    expect(await termText(page, A)).not.toContain('T336-')
})

test('T336 2436e3ba: a Threads row renamed by double-click (Enter, Esc) gives the keyboard to the thread\'s Chat box', async () => {
    test.setTimeout(180_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t336-'))
    dirs.push(home)
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const agent = (id: string) => {
        const transcript = path.join(claudeDir, 'projects', slug(project), `${conv[id]}.jsonl`)
        fs.mkdirSync(path.dirname(transcript), { recursive: true })
        fs.copyFileSync(path.join(FIXTURES, 'claude/tools.jsonl'), transcript)
        return { cliSessionId: conv[id], cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript} --work-ms 200` }
    }
    const replyTs = (fs.readFileSync(path.join(FIXTURES, 'claude/tools.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line)) as { type: string; timestamp: string }[])
        .find((record) => record.type === 'assistant')!.timestamp
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w-t336', name: 'T336 project', path: project, sessions: [
            { id: PARENT, name: 'T336 parent', ...agent(PARENT) },
            { id: THREAD, name: 'T336 parent · thread', ...agent(THREAD) }
        ] }],
        {
            settings: { showHomeWorkspace: false },
            config: { sessionRelations: [{ from: PARENT, to: THREAD, kind: 'opened', at: Date.now() - 1000, anchor: { turnTs: replyTs } }] },
            env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim') }
        }
    )
    const { app, page } = ctx
    await resizeMainWindow(app, 1200, 800)
    for (const id of [PARENT, THREAD]) await waitForBufferText(page, id, 'Claude Code (mock)', 30_000)
    await chooseSidebarView(page, 'list')
    await page.getByTestId('all-sessions-threads').click()
    const row = page.locator(`[data-testid="sidebar-thread-row"][data-child-id="${THREAD}"]`)
    await expect(row).toBeVisible({ timeout: 15_000 })

    for (const [key, name] of [['Enter', 'T336 thread renamed'], ['Escape', 'T336 thread renamed']] as const) {
        await row.dblclick()
        const field = page.getByTestId('sidebar-thread-rename')
        await expect(field).toBeFocused({ timeout: 5_000 })
        if (key === 'Enter') await field.fill(name)
        else await field.fill('dropped by Esc')
        await field.press(key)
        await expect(row).toContainText(name, { timeout: 5_000 })
        await keyboardBackAt(page, `chat:${THREAD}`, `the Threads rename then ${key}`)
        if (key === 'Enter') await shot(page, '2436e3ba-threads-enter')
    }
    await row.focus()
    await press(app, 'R', ['meta'])
    const field = page.getByTestId('sidebar-thread-rename')
    await expect(field).toBeFocused()
    await field.press('Escape')
    await keyboardBackAt(page, `chat:${THREAD}`, '⌘R on the Threads row then Esc')
})
