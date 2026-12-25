import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { chooseSidebarView, closeApp, fakeAgentShell, launchAppWithWorkspaces, LaunchResult, openLoopTab, REPO_ROOT, resizeMainWindow, setMainWindowSeen, termText, writeToTerminal } from './helpers'

/**
 * T1516 — a session on Chat that the Control API shows does not get the keyboard, as a terminal does not (T16, T335):
 * from a terminal, another Chat, a memo, and a page over that very session. A person who opens it gets it, also later
 * and also when it is on screen already: by its row, by its alert, by Open session in the Loop tab. T1516_SHOTS=<folder> keeps `<T1516_LABEL or after>-*.png`.
 */

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
/** Asks for an approval that blocks itself: main raises an alert for it while nobody looks. */
const APPROVAL = `node ${path.join(REPO_ROOT, 'tests/terminal/fixtures/timed-approval-mock.cjs')}`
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
async function launch(options: { approvals?: true; slowShell?: true; config?: (project: string) => Record<string, unknown> } = {}): Promise<{ page: Page; show: (id: string) => Promise<void>; project: string; api: { url: string; headers: Record<string, string> } }> {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1516-'))
    const project = path.join(home, 'project')
    const claudeDir = path.join(home, 'claude')
    const folder = path.join(claudeDir, 'projects', slug(project))
    for (const dir of [project, folder]) fs.mkdirSync(dir, { recursive: true })
    const agent = (id: string, name: string, n: number) => {
        const conversation = `00000000-0000-4000-8000-00000015160${n}`
        const transcript = path.join(folder, `${conversation}.jsonl`)
        fs.writeFileSync(transcript, '')
        if (options.approvals) return { id, name, memo: `memo of ${name}`, cliToolName: 'claude', initialCommand: APPROVAL }
        return { id, name, memo: `memo of ${name}`, cliSessionId: conversation, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript} --work-ms 200` }
    }
    const { env, bin } = fakeAgentShell(home)
    fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nexec node ${MOCK} --transcript ${path.join(folder, 'new.jsonl')} --work-ms 200\n`, { mode: 0o755 })
    if (options.slowShell) fs.appendFileSync(path.join(env.ZDOTDIR, '.zshrc'), 'sleep 4\n')
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w-t1516', name: 'T1516', path: project, sessions: [{ id: SHELL, name: 'plain shell' }, agent(A, 'agent a', 1), agent(B, 'agent b', 2)] }],
        { settings: { showHomeWorkspace: false, newSessionView: 'chat', controlApi: { enabled: true, port: 0 } }, config: options.config?.(project), env: { ...env, CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim') } }
    )
    const { app, page } = ctx
    await resizeMainWindow(app, 1200, 800)
    await chooseSidebarView(page, 'list')
    const discoveryFile = path.join(home, 'clim', 'control-api.json')
    await expect.poll(() => fs.existsSync(discoveryFile), { timeout: 15_000 }).toBe(true)
    const { url, token } = JSON.parse(fs.readFileSync(discoveryFile, 'utf8')) as { url: string; token: string }
    const headers = { Authorization: `Bearer ${token}`, 'X-Client-Name': 't1516', 'Content-Type': 'application/json' }
    for (const id of [A, B]) {
        await row(page, id).click()
        if ((await page.getByTestId('view-toggle').getAttribute('data-mode')) !== 'chat') await page.getByTestId('view-toggle-chat').click()
        await expect(page.locator(`[data-session-id="${id}"]`).getByTestId('chat-composer')).toBeVisible({ timeout: 20_000 })
    }
    return {
        page,
        project,
        api: { url, headers },
        show: async (id) => {
            const res = await fetch(`${url}/v1/sessions/${id}/focus`, { method: 'POST', headers })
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

const press = (keyCode: string, ...modifiers: Array<'meta' | 'shift'>): Promise<void> => ctx!.app.evaluate(({ BrowserWindow }, [key, held]) => {
    const contents = BrowserWindow.getAllWindows()[0].webContents
    for (const type of ['keyDown', 'keyUp'] as const) contents.sendInputEvent({ type, keyCode: key, modifiers: held })
}, [keyCode, modifiers] as const)

const tab = (page: Page, id: string) => page.locator(`[data-session-tab="${id}"]`)

/** The Memos tab, with that session's card being written on. */
async function openMemo(page: Page, id: string): Promise<void> {
    await press('6', 'meta')
    const card = page.locator(`[data-memo-card="${id}"]`)
    await card.hover()
    await card.getByRole('button', { name: 'Edit memo' }).click()
    await expect(card.locator('[data-memo-box]')).toBeFocused()
}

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

    await row(page, SHELL).click()
    await openMemo(page, B)
    await shownWhileTyping(page, show, A, 'a memo')

    // the page covers the very session that is shown, whose Chat had the keyboard before the page
    await row(page, B).click()
    await row(page, A).click()
    await expect.poll(() => keyboardAt(page)).toBe(`chat:${A}`)
    await openMemo(page, B)
    await shownWhileTyping(page, show, A, 'a memo over that Chat')

    // …and the same page over a terminal
    await row(page, SHELL).click()
    await expect.poll(() => keyboardAt(page)).toBe(`terminal:${SHELL}`)
    await openMemo(page, B)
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

test('T1516 an alert the person pressed brings the keyboard to its session: a Chat, a terminal, a split pane', async () => {
    test.setTimeout(150_000)
    const { page, show } = await launch({ approvals: true })
    const { app } = ctx!
    await setMainWindowSeen(ctx!, true)
    await row(page, SHELL).click()
    await expect.poll(() => keyboardAt(page)).toBe(`terminal:${SHELL}`)
    const raised = (): Promise<string[]> => app.evaluate(() => [...new Set((globalThis as unknown as { __approvalAlerts: Array<{ sessionId: string }> }).__approvalAlerts.map((alert) => alert.sessionId))].sort())
    await expect.poll(raised, { timeout: 30_000 }).toEqual([A, B])
    const pressAlert = (id: string): Promise<void> => app.evaluate((_electron, sessionId) =>
        (globalThis as unknown as { __approvalAlerts: Array<{ sessionId: string; click(): void }> }).__approvalAlerts.find((alert) => alert.sessionId === sessionId)!.click(), id)

    await pressAlert(A)
    await expect.poll(() => keyboardAt(page), { message: 'a Chat, from a terminal' }).toBe(`chat:${A}`)
    await page.keyboard.type('wait')
    expect(await wordsIn(page, A)).toBe('wait')
    await page.locator(`[data-session-id="${A}"]`).getByTestId('chat-composer').fill('')

    // on screen already, under a page
    await openMemo(page, B)
    await pressAlert(A)
    await expect.poll(() => keyboardAt(page), { message: 'a Chat under a page' }).toBe(`chat:${A}`)

    // the other pane of a split, while the first has the keyboard
    for (const name of ['agent a', 'agent b']) await page.getByLabel(`Select ${name}`).click({ force: true })
    await page.getByTestId('session-selection-split').click()
    await page.locator(`[data-session-id="${A}"]`).getByTestId('chat-composer').click()
    await expect.poll(() => keyboardAt(page)).toBe(`chat:${A}`)
    await pressAlert(B)
    await expect.poll(() => keyboardAt(page), { message: 'the other pane of a split' }).toBe(`chat:${B}`)
    await show(A)
    await page.waitForTimeout(800)
    expect(await keyboardAt(page), 'the API asking for a pane moves no keyboard').toBe(`chat:${B}`)
    expect(ctx!.pageErrors).toEqual([])
})

const run = (id: string, minutesAgo: number, sessionId: string) => {
    const at = Date.now() - minutesAgo * 60_000
    return { id, cronId: 'job', plannedAt: at, at, trigger: 'manual', status: 'started', missedCount: 0, sessionId }
}
const autocron = (runs: unknown[]) => (project: string): Record<string, unknown> => {
    const made = Date.now() - 3600_000
    return {
        autocrons: [{ id: 'job', name: 'T1516 job', enabled: true, schedule: '0 8 * * 0', mode: 'new', template: 'chat', cwd: project, prompt: 'p', missed: { policy: 'once', withinMinutes: 360 }, createdAt: made, updatedAt: made, createdBy: 'app' }],
        autocronRuns: runs.map((entry) => ({ ...(entry as object), ...('conversation' in (entry as object) ? { conversation: { agent: 'claude', id: '00000000-0000-4000-8000-000000015169', cwd: project, name: 'resumed run' } } : {}) })),
        autocronCheckedAt: { job: Date.now() }
    }
}
/** «Open session» or «Resume» on that run of the job, in the Loop tab. */
async function pressRun(page: Page, index: number): Promise<void> {
    await openLoopTab(page)
    await page.getByTestId('loop-tab-autocron').click()
    await page.getByTestId('autocron-open-session').nth(index).click()
    await expect(page.locator('[data-page-tab][data-active="true"]')).toHaveCount(0, { timeout: 15_000 })
}

test('T1516 Open session and Resume in the Loop tab bring the keyboard to that session', async () => {
    test.setTimeout(150_000)
    const { page } = await launch({ config: autocron([run('run-chat', 2, A), run('run-shell', 5, SHELL), { ...run('run-closed', 9, 's-t1516-gone'), closedAt: Date.now() - 60_000, conversation: true }]) })
    await row(page, B).click()
    await pressRun(page, 0)
    await expect.poll(() => keyboardAt(page), { message: 'a Chat' }).toBe(`chat:${A}`)
    await pressRun(page, 0)
    await expect.poll(() => keyboardAt(page), { message: 'a Chat under the Loop tab already' }).toBe(`chat:${A}`)
    await pressRun(page, 1)
    await expect.poll(() => keyboardAt(page), { message: 'a terminal' }).toBe(`terminal:${SHELL}`)
    await pressRun(page, 1)
    await expect.poll(() => keyboardAt(page), { message: 'a terminal under the Loop tab already' }).toBe(`terminal:${SHELL}`)
    await pressRun(page, 2)
    await expect(page.locator('[data-session-item]', { hasText: 'resumed run' }).first()).toBeVisible({ timeout: 20_000 })
    const resumed = await page.locator('[data-session-item]', { hasText: 'resumed run' }).first().getAttribute('data-session-item')
    await expect.poll(() => keyboardAt(page), { message: 'a run opened again', timeout: 20_000 }).toMatch(new RegExp(`^(chat|terminal):${resumed}$`))
    expect(ctx!.pageErrors).toEqual([])
})

test('T1516 a Chat that comes over the terminal the person is typing in takes that keyboard along', async () => {
    test.setTimeout(150_000)
    const { page, project, api } = await launch({ slowShell: true })
    await row(page, SHELL).click()
    const opening = fetch(`${api.url}/v1/sessions`, { method: 'POST', headers: api.headers, body: JSON.stringify({ path: project, command: 'claude', name: 'opened by the api', focus: true }) })
    const opened = page.locator('[data-session-item]', { hasText: 'opened by the api' }).first()
    await expect(opened).toBeVisible({ timeout: 10_000 })
    const id = await opened.getAttribute('data-session-item')
    const box = page.locator(`[data-session-id="${id}"]`)
    await box.locator('.xterm-screen').click({ timeout: 10_000 })
    expect(await keyboardAt(page), 'the Chat is not there yet').toBe(`terminal:${id}`)
    await expect(box.getByTestId('chat-composer')).toBeVisible({ timeout: 30_000 })
    await expect.poll(() => keyboardAt(page), { timeout: 3_000 }).toBe(`chat:${id}`)
    expect((await opening).ok).toBe(true)
    expect(ctx!.pageErrors).toEqual([])
})

test('T1516 with its Chat over it, a terminal gets nothing that is typed', async () => {
    test.setTimeout(150_000)
    const { page } = await launch({ config: autocron([run('run-chat', 2, A)]) })
    const chat = page.locator(`[data-session-id="${A}"]`)
    const toggle = async (view: 'chat' | 'terminal'): Promise<void> => {
        await page.getByTestId(`view-toggle-${view}`).click()
        await expect(page.getByTestId('view-toggle')).toHaveAttribute('data-mode', view)
        // a Chat looks once for a keyboard nobody has, 150 ms after it appears: a person's next click comes later
        await page.waitForTimeout(400)
    }
    const typeInTerminal = async (): Promise<void> => {
        await toggle('terminal')
        await chat.locator('.xterm-screen').first().click()
        await expect.poll(() => keyboardAt(page)).toBe(`terminal:${A}`)
    }
    await row(page, A).click()

    // its header's Chat button, then its own tab
    await typeInTerminal()
    await toggle('chat')
    await tab(page, A).click()
    await expect.poll(() => keyboardAt(page), { message: 'its tab' }).toBe(`chat:${A}`)
    await page.keyboard.type('hello')
    expect(await wordsIn(page, A)).toBe('hello')
    expect(await termText(page, A)).not.toContain('hello')
    await chat.getByTestId('chat-composer').fill('')

    // …and a rename given up with Esc
    await typeInTerminal()
    await toggle('chat')
    await press('R', 'meta')
    await expect.poll(() => keyboardAt(page)).toBe('other:input')
    await page.keyboard.press('Escape')
    await expect.poll(() => keyboardAt(page), { message: 'a rename given up' }).toBe(`chat:${A}`)

    // the shortcut between the two views: the keyboard goes along, both ways
    await press('M', 'meta', 'shift')
    await expect.poll(() => keyboardAt(page), { message: 'Chat to Terminal' }).toBe(`terminal:${A}`)
    await press('M', 'meta', 'shift')
    await expect.poll(() => keyboardAt(page), { message: 'Terminal to Chat' }).toBe(`chat:${A}`)

    // its shell has ended: its Chat has no box, and nobody gets the keyboard
    await typeInTerminal()
    await page.keyboard.press('Control+c')
    await expect.poll(async () => {
        await writeToTerminal(page, A, 'exit\r')
        return page.evaluate((id) => window.api.peekSessions([id]).then((list) => list[0]?.state), A)
    }, { timeout: 20_000, intervals: [1_000] }).toBe('exited')
    await toggle('chat')
    await expect(chat.getByTestId('chat-exited')).toBeVisible({ timeout: 10_000 })
    await tab(page, A).click()
    await page.waitForTimeout(1_300)
    expect.soft(await keyboardAt(page), 'the tab of an ended session').not.toBe(`terminal:${A}`)

    await row(page, SHELL).click()
    await expect.poll(() => keyboardAt(page)).toBe(`terminal:${SHELL}`)
    await pressRun(page, 0)
    await expect(chat.getByTestId('chat-exited')).toBeVisible()
    await page.waitForTimeout(1_300)
    expect.soft(await keyboardAt(page), 'Open session on an ended session').not.toBe(`terminal:${A}`)

    // the next pane of a split is that one: what is typed does not stay with the pane just left
    for (const name of ['agent a', 'agent b']) await page.getByLabel(`Select ${name}`).click({ force: true })
    await page.getByTestId('session-selection-split').click()
    await page.locator(`[data-session-id="${B}"]`).getByTestId('chat-composer').click()
    await expect.poll(() => keyboardAt(page)).toBe(`chat:${B}`)
    await press('`', 'meta')
    await page.waitForTimeout(300)
    expect.soft(await keyboardAt(page), 'the other pane, whose session ended').toBe('body')
    expect(ctx!.pageErrors).toEqual([])
})

test('T1516 a memo or the checklists closed give the keyboard back to what is on screen: the Chat, or the terminal', async () => {
    test.setTimeout(150_000)
    const { page, api } = await launch()
    expect((await fetch(`${api.url}/v1/checklists`, { method: 'POST', headers: api.headers, body: JSON.stringify({ title: 'T1516 list', items: ['one'] }) })).status).toBe(201)
    const chat = page.locator(`[data-session-id="${A}"]`)
    const memo = chat.locator(`[data-session-memo-panel="${A}"] textarea`)
    const typedIntoChat = async (words: string, from: string): Promise<void> => {
        await page.waitForTimeout(400)
        const at = await keyboardAt(page)
        await page.keyboard.type(words)
        expect.soft(at, from).toBe(`chat:${A}`)
        expect.soft(await wordsIn(page, A), `the message box, ${from}`).toBe(words)
        await page.waitForTimeout(300)
        expect.soft(await termText(page, A), `the terminal under it, ${from}`).not.toContain(words)
        await chat.getByTestId('chat-composer').fill('')
    }
    const openedMemo = async (): Promise<void> => {
        await press('J', 'meta')
        await expect(memo).toBeFocused()
    }
    await row(page, A).click()
    await expect.poll(() => keyboardAt(page)).toBe(`chat:${A}`)
    await expect.poll(() => termText(page, A), { timeout: 20_000 }).toContain('Claude Code (mock)')
    // past the Chat's one look for the keyboard, 150 ms after it appears
    await page.waitForTimeout(400)
    await openedMemo()
    await press('J', 'meta')
    await typedIntoChat('memo-key', 'a memo closed by its key')
    await chat.getByTestId('chat-composer').click()
    await openedMemo()
    await page.keyboard.press('Escape')
    await typedIntoChat('memo-esc', 'a memo closed with Esc')

    const checklists = page.getByTestId('checklist-panel')
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    expect(await keyboardAt(page)).toBe('body')
    await press('J', 'meta', 'shift')
    await expect(checklists).toBeVisible()
    await page.getByRole('button', { name: 'Close checklists' }).click()
    await typedIntoChat('list-nobody', 'the checklists, when nobody had the keyboard')

    // on Terminal: back to the terminal, as before
    await press('M', 'meta', 'shift')
    await expect.poll(() => keyboardAt(page)).toBe(`terminal:${A}`)
    await openedMemo()
    await press('J', 'meta')
    await expect.poll(() => keyboardAt(page), { message: 'a memo closed over a terminal' }).toBe(`terminal:${A}`)
    await openedMemo()
    await page.keyboard.press('Escape')
    await expect.poll(() => keyboardAt(page), { message: 'a memo closed over a terminal with Esc' }).toBe(`terminal:${A}`)
    await press('J', 'meta', 'shift')
    await expect(checklists).toBeVisible()
    await page.getByRole('button', { name: 'Close checklists' }).click()
    await expect.poll(() => keyboardAt(page), { message: 'the checklists closed over a terminal' }).toBe(`terminal:${A}`)

    // the Chat came over that terminal while the checklists were open
    await press('J', 'meta', 'shift')
    await expect(checklists).toBeVisible()
    await page.getByRole('button', { name: 'Close checklists' }).focus()
    await press('M', 'meta', 'shift')
    await expect(page.getByTestId('view-toggle')).toHaveAttribute('data-mode', 'chat')
    await page.waitForTimeout(400)
    await page.getByRole('button', { name: 'Close checklists' }).click()
    await typedIntoChat('list-view', 'the checklists, when the view changed under them')
    expect(ctx!.pageErrors).toEqual([])
})
