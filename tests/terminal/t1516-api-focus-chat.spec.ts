import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { chooseSidebarView, closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, resizeMainWindow } from './helpers'

/**
 * T1516 — a session on Chat that the Control API shows does not get the keyboard, as a terminal does not (T16, T335):
 * from a terminal, another Chat, a memo, and a page over that very session. A person who opens it gets it, also later
 * and also when it is on screen already. T1516_SHOTS=<folder> keeps `<T1516_LABEL or after>-*.png`.
 */

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const SHELL = 's-t1516-shell'
const A = 's-t1516-chat-a'
const B = 's-t1516-chat-b'
const slug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')

let ctx: LaunchResult | null = null
let home = ''
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    if (home) fs.rmSync(home, { recursive: true, force: true })
    home = ''
})

/** The app with a shell and two agent sessions on Chat; `show` asks the Control API for a session. */
async function launch(): Promise<{ page: Page; show: (id: string) => Promise<void> }> {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1516-'))
    const project = path.join(home, 'project')
    const claudeDir = path.join(home, 'claude')
    const folder = path.join(claudeDir, 'projects', slug(project))
    for (const dir of [project, folder]) fs.mkdirSync(dir, { recursive: true })
    const agent = (id: string, name: string, n: number) => {
        const conversation = `00000000-0000-4000-8000-00000015160${n}`
        const transcript = path.join(folder, `${conversation}.jsonl`)
        fs.writeFileSync(transcript, '')
        return { id, name, memo: `memo of ${name}`, cliSessionId: conversation, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript} --work-ms 200` }
    }
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w-t1516', name: 'T1516', path: project, sessions: [{ id: SHELL, name: 'plain shell' }, agent(A, 'agent a', 1), agent(B, 'agent b', 2)] }],
        { settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 } }, env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim') } }
    )
    const { app, page } = ctx
    await resizeMainWindow(app, 1200, 800)
    await chooseSidebarView(page, 'list')
    const discoveryFile = path.join(home, 'clim', 'control-api.json')
    await expect.poll(() => fs.existsSync(discoveryFile), { timeout: 15_000 }).toBe(true)
    const api = JSON.parse(fs.readFileSync(discoveryFile, 'utf8')) as { url: string; token: string }
    for (const id of [A, B]) {
        await row(page, id).click()
        if ((await page.getByTestId('view-toggle').getAttribute('data-mode')) !== 'chat') await page.getByTestId('view-toggle-chat').click()
        await expect(page.locator(`[data-session-id="${id}"]`).getByTestId('chat-composer')).toBeVisible({ timeout: 20_000 })
    }
    return {
        page,
        show: async (id) => {
            const res = await fetch(`${api.url}/v1/sessions/${id}/focus`, { method: 'POST', headers: { Authorization: `Bearer ${api.token}`, 'X-Client-Name': 't1516' } })
            expect(res.status).toBe(200)
            await expect(page.locator('[data-page-tab][data-active="true"]')).toHaveCount(0)
            if (id !== SHELL) await expect(page.locator(`[data-session-id="${id}"]`).getByTestId('chat-composer')).toBeVisible({ timeout: 10_000 })
        }
    }
}

const row = (page: Page, id: string) => page.locator(`[data-session-item="${id}"]`).first()
const keyboardAt = (page: Page): Promise<string> => page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null
    if (!el || el === document.body) return 'body'
    const session = el.closest('[data-session-id]')?.getAttribute('data-session-id')
    if (session && el.classList.contains('xterm-helper-textarea')) return `terminal:${session}`
    if (session && el.getAttribute('data-testid') === 'chat-composer') return `chat:${session}`
    return `other:${el.tagName.toLowerCase()}`
})
const wordsIn = (page: Page, id: string): Promise<string> => page.locator(`[data-session-id="${id}"]`).getByTestId('chat-composer').inputValue()

/** Shown by the API while the person types: the words that follow are not in that Chat. Soft, so one run says it of every place. */
async function shownWhileTyping(page: Page, show: (id: string) => Promise<void>, id: string, from: string): Promise<void> {
    await page.keyboard.type('half a ')
    await show(id)
    await page.waitForTimeout(800)
    const at = await keyboardAt(page)
    await page.keyboard.type('sentence')
    if (process.env.T1516_SHOTS) {
        fs.mkdirSync(process.env.T1516_SHOTS, { recursive: true })
        await page.screenshot({ path: path.join(process.env.T1516_SHOTS, `${process.env.T1516_LABEL ?? 'after'}-${from.replace(/ /g, '-')}.png`) })
    }
    expect.soft(at, `keyboard, shown while typing in ${from}`).not.toBe(`chat:${id}`)
    expect.soft(await wordsIn(page, id), `the message box, shown while typing in ${from}`).not.toContain('sentence')
    await page.locator(`[data-session-id="${id}"]`).getByTestId('chat-composer').fill('')
}

test('T1516 shown by the Control API: what is being typed elsewhere does not go into that Chat', async () => {
    test.setTimeout(150_000)
    const { page, show } = await launch()

    await row(page, SHELL).click()
    await expect.poll(() => keyboardAt(page)).toBe(`terminal:${SHELL}`)
    await shownWhileTyping(page, show, A, 'a terminal')

    await row(page, B).click()
    await expect.poll(() => keyboardAt(page)).toBe(`chat:${B}`)
    await shownWhileTyping(page, show, A, 'another Chat')

    const memo = async (): Promise<void> => {
        await ctx!.app.evaluate(({ BrowserWindow }) => {
            const contents = BrowserWindow.getAllWindows()[0].webContents
            for (const type of ['keyDown', 'keyUp'] as const) contents.sendInputEvent({ type, keyCode: '6', modifiers: ['meta'] })
        })
        const card = page.locator(`[data-memo-card="${B}"]`)
        await card.hover()
        await card.getByRole('button', { name: 'Edit memo' }).click()
        await expect(card.locator('[data-memo-box]')).toBeFocused()
    }
    await row(page, SHELL).click()
    await memo()
    await shownWhileTyping(page, show, A, 'a memo')

    // the page covers the very session that is shown, whose Chat had the keyboard before the page
    await row(page, B).click()
    await row(page, A).click()
    await expect.poll(() => keyboardAt(page)).toBe(`chat:${A}`)
    await memo()
    await shownWhileTyping(page, show, A, 'a memo over that Chat')

    // …and the same page over a terminal
    await row(page, SHELL).click()
    await expect.poll(() => keyboardAt(page)).toBe(`terminal:${SHELL}`)
    await memo()
    await show(SHELL)
    await page.waitForTimeout(800)
    expect.soft(await keyboardAt(page), 'keyboard, a terminal shown while typing in a memo over it').not.toBe(`terminal:${SHELL}`)
    expect(ctx!.pageErrors).toEqual([])
})

test('T1516 a person who opens it gets the keyboard, also after the Control API showed it', async () => {
    test.setTimeout(150_000)
    const { page, show } = await launch()
    await row(page, SHELL).click()
    await expect.poll(() => keyboardAt(page)).toBe(`terminal:${SHELL}`)
    await show(A)
    await page.waitForTimeout(800)

    await row(page, A).click()
    await expect.poll(() => keyboardAt(page), { message: 'its row, while it is on screen' }).toBe(`chat:${A}`)

    await row(page, SHELL).click()
    await expect.poll(() => keyboardAt(page)).toBe(`terminal:${SHELL}`)
    await show(A)
    await page.waitForTimeout(800)
    await row(page, SHELL).click()
    await expect.poll(() => keyboardAt(page)).toBe(`terminal:${SHELL}`)
    await row(page, A).click()
    await expect.poll(() => keyboardAt(page), { message: 'its row, later' }).toBe(`chat:${A}`)

    // asked for while it is on screen already: nothing was shown, so nothing is kept from the next opening
    await show(A)
    await row(page, SHELL).click()
    await expect.poll(() => keyboardAt(page)).toBe(`terminal:${SHELL}`)
    await row(page, A).click()
    await expect.poll(() => keyboardAt(page), { message: 'its row, after a request that changed nothing' }).toBe(`chat:${A}`)
    expect(ctx!.pageErrors).toEqual([])
})
