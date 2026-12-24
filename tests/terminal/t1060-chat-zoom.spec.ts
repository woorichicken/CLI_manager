import { test, expect, _electron as electron, type ElectronApplication, type Frame, type Locator, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { APP_ROOT, closeApp, launchAppWithWorkspaces, type LaunchResult, REPO_ROOT, resizeMainWindow, waitForBufferText } from './helpers'

/**
 * T1060 — ⌘+ / ⌘- / ⌘0 with the keyboard in a Chat zoom the Chat (302a5ede «GUI 에서도 확대 축소 되었으면»).
 *
 * Keys go through main's `before-input-event`, as a real press does. Judged by what is drawn: the size of the words,
 * the message box and the chips, the terminal's font and pty size, the paragraph at the top edge, where the menus are.
 * On the build before it (CLIMANAGER_TEST_APP_ROOT) the Chat stays and the terminal underneath changes.
 *
 * T1060_SHOTS=<folder> (+ T1060_LABEL) keeps captures for the review.
 */

const AGENT = 't1060-agent'
const OTHER = 't1060-other'
const THREAD = 't1060-thread'
const THREAD_2 = 't1060-thread-2'
const SHELL = 't1060-shell'
const conversation: Record<string, string> = {
    [AGENT]: '00000000-0000-4000-8000-000000a01060',
    [OTHER]: '00000000-0000-4000-8000-000000b01060',
    [THREAD]: '00000000-0000-4000-8000-000000c01060',
    [THREAD_2]: '00000000-0000-4000-8000-000000d01060'
}
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const LABEL = process.env.T1060_LABEL ?? 'after'
const slug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')

let result: LaunchResult | null = null
let relaunched: ElectronApplication | null = null
const dirs: string[] = []
test.afterEach(async () => {
    if (relaunched) await relaunched.close().catch(() => {})
    relaunched = null
    if (result) await closeApp(result)
    result = null
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

async function shot(page: Page, name: string): Promise<void> {
    const dir = process.env.T1060_SHOTS
    if (!dir) return
    fs.mkdirSync(dir, { recursive: true })
    await page.waitForTimeout(300)
    await page.screenshot({ path: path.join(dir, `${name}-${LABEL}.png`) })
}

const START = Date.now() - 3_600_000
const at = (row: number): string => new Date(START + row * 10_000).toISOString()

/** Questions and long answers whose paragraphs are numbered, a table and code in the last one. */
function writeTranscript(file: string, cwd: string, id: string, lastAnswer?: string): void {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const rows: unknown[] = []
    const add = (type: 'user' | 'assistant', text: string): void => {
        const content = type === 'user' ? text : [{ type: 'text', text }]
        rows.push({ type, uuid: `${id}-${rows.length}`, parentUuid: rows.length ? `${id}-${rows.length - 1}` : null, timestamp: at(rows.length), sessionId: id, cwd, message: { role: type, content, ...(type === 'assistant' ? { model: 'claude-opus-5-6', usage: { input_tokens: 42_000, output_tokens: 900 } } : {}) } })
    }
    let paragraph = 0
    const paragraphs = (count: number): string => Array.from({ length: count }, () => `¶${++paragraph} The guard checks the input before it is used, and the test covers the empty case as well as the long one, so nothing slips through when a value is missing.`).join('\n\n')
    for (let n = 1; n <= 5; n++) {
        add('user', `Question ${n}: add a guard to src/a${n}.ts and show me the change`)
        add('assistant', paragraphs(12))
    }
    add('user', 'Show me the numbers')
    add('assistant', [
        'Here is what changed. 확대해도 글이 칸 폭에 맞게 다시 접히고, 옆으로 넘치지 않아야 합니다.',
        '| File | Before | After | Note |\n|---|---|---|---|\n| src/a1.ts | 120 lines | 134 lines | the guard and its test |\n| src/a2.ts | 88 lines | 97 lines | the empty case |',
        '```ts\nexport function guard(value: string | undefined): string {\n    if (!value) throw new Error("a value is needed here, and the message says which one is missing")\n    return value.trim()\n}\n```',
        'Run `pnpm test` to see it pass.'
    ].join('\n\n'))
    if (lastAnswer) {
        add('user', 'Show me the report')
        add('assistant', lastAnswer)
    }
    fs.writeFileSync(file, rows.map((row) => JSON.stringify(row)).join('\n') + '\n')
}

let env: Record<string, string> = {}
async function launch(settings: Record<string, unknown> = {}, lastAnswer?: (home: string) => string): Promise<Page> {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1060-'))
    dirs.push(home)
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const agent = (session: string): { cliSessionId: string; cliToolName: string; cliCommand: string } => {
        const id = conversation[session]
        const transcript = path.join(claudeDir, 'projects', slug(project), `${id}.jsonl`)
        writeTranscript(transcript, project, id, lastAnswer?.(home))
        return { cliSessionId: id, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript} --work-ms 300` }
    }
    env = { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim') }
    result = await launchAppWithWorkspaces(
        [{ id: 'w-t1060', name: 'Zoom project', path: project, sessions: [
            { id: AGENT, name: 'Login fix', ...agent(AGENT) },
            { id: OTHER, name: 'Docs', ...agent(OTHER) },
            { id: THREAD, name: 'Login fix · thread', ...agent(THREAD) },
            { id: THREAD_2, name: 'Second look · thread', ...agent(THREAD_2) },
            { id: SHELL, name: 'Plain shell' }
        ] }],
        {
            settings: { previewSessionTabs: false, ...settings },
            // hung on the last answer, so its chip is at the end of the chat
            config: { sessionRelations: [THREAD, THREAD_2].map((to) => ({ from: AGENT, to, kind: 'opened', at: START + 11 * 10_000 - 1, anchor: { turnTs: at(11) } })) },
            env
        }
    )
    await resizeMainWindow(result.app, 1280, 800)
    await waitForBufferText(result.page, AGENT, 'Claude Code (mock)', 30_000)
    return result.page
}

const mainChat = (page: Page, id = AGENT): Locator => page.locator(`[data-testid="chat-view"][data-session-id="${id}"]:not([data-thread-embedded]):visible`)
const own = (chat: Locator): Locator => chat.locator(':scope > .chat-main')
const scroller = (chat: Locator): Locator => own(chat).getByTestId('chat-scroll')

async function showChat(page: Page, id = AGENT): Promise<Locator> {
    await page.locator(`[data-session-item="${id}"]`).first().click()
    if ((await page.getByTestId('view-toggle').first().getAttribute('data-mode')) !== 'chat') await page.getByTestId('view-toggle-chat').first().click()
    const chat = mainChat(page, id)
    await expect(chat.locator('table').first()).toBeAttached({ timeout: 15_000 })
    await expect(own(chat).getByTestId('chat-model-chip')).toBeVisible({ timeout: 15_000 })
    return chat
}

async function press(app: ElectronApplication, key: '=' | '-' | '0', times = 1): Promise<void> {
    for (let i = 0; i < times; i++) {
        await app.evaluate(({ BrowserWindow }, keyCode) => {
            const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().includes('index.html')) ?? BrowserWindow.getAllWindows()[0]
            win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers: ['meta'] })
            win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers: ['meta'] })
        }, key)
        await new Promise((resolve) => setTimeout(resolve, 120))
    }
}

/** Drawn heights of one line of each part — a line's height does not change when the words wrap anew. */
const drawn = (chat: Locator): Promise<Record<string, number>> =>
    own(chat).evaluate((main) => {
        const line = (selector: string): number => {
            const element = main.querySelector(selector)
            if (!element) throw new Error(`not drawn: ${selector}`)
            const range = document.createRange()
            const words = document.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode()
            if (!words) return element.getBoundingClientRect().height
            range.setStart(words, 0)
            range.setEnd(words, 1)
            return range.getBoundingClientRect().height
        }
        return {
            bubble: line('.chat-user-bubble'),
            answer: line('[data-role="assistant"] p'),
            table: line('[data-role="assistant"] td'),
            code: line('[data-role="assistant"] pre code'),
            box: main.querySelector('textarea')!.getBoundingClientRect().height,
            chip: main.querySelector('[data-testid="chat-model-chip"]')!.getBoundingClientRect().height
        }
    })

const terminal = (page: Page, id: string): Promise<{ font: number | null; size: string; resized: number }> =>
    page.evaluate(async (session) => {
        const debug = (window as unknown as { __termDebug: { fontSize: (id: string) => number | null } }).__termDebug
        const api = (window as unknown as { api: { feedbackTerminalContext: (id: string) => Promise<{ terminal?: { size?: { cols: number; rows: number }; events?: { kind: string }[] } | null }> } }).api
        const context = (await api.feedbackTerminalContext(session)).terminal
        return { font: debug.fontSize(session), size: `${context?.size?.cols}x${context?.size?.rows}`, resized: (context?.events ?? []).filter((e) => e.kind === 'resized').length }
    }, id)

/** The paragraph number across the conversation's top edge. */
const topParagraph = (chat: Locator): Promise<number> =>
    scroller(chat).evaluate((box) => {
        const top = box.getBoundingClientRect().top
        const first = Array.from(box.querySelectorAll('[data-role="assistant"] p')).find((p) => p.getBoundingClientRect().bottom > top + 1)
        return Number(/¶(\d+)/.exec(first?.textContent ?? '')?.[1] ?? NaN)
    })
const sidewaysOverflow = (chat: Locator): Promise<string[]> =>
    own(chat).evaluate((main) => {
        const out: string[] = []
        const box = main.querySelector('.chat-scroll')!
        if (box.scrollWidth > box.clientWidth + 1) out.push(`conversation ${box.scrollWidth} > ${box.clientWidth}`)
        const edge = main.getBoundingClientRect()
        for (const element of Array.from(main.querySelectorAll('.chat-user-bubble, [data-role="assistant"] p, .chat-composer-card, .chat-composer textarea'))) {
            const rect = element.getBoundingClientRect()
            if (rect.left < edge.left - 1 || rect.right > edge.right + 1) out.push(`${element.className || element.tagName} ${rect.left}–${rect.right} outside ${edge.left}–${edge.right}`)
        }
        return out
    })
const rect = async (locator: Locator): Promise<{ x: number; y: number; width: number; height: number }> => (await locator.boundingBox())!

test('T1060: ⌘+ in a Chat zooms the conversation, not the terminal; the line, the menus and the badge', async () => {
    test.setTimeout(120_000)
    const page = await launch()
    const { app } = result!
    const chat = await showChat(page)
    const box = own(chat).getByTestId('chat-composer')
    await box.click()
    await page.waitForTimeout(500)
    const before = await drawn(chat)
    const shellBefore = await terminal(page, AGENT)
    await shot(page, 'main-1280-100')

    await press(app, '=', 2)
    await page.waitForTimeout(500)
    const after = await drawn(chat)
    const shellAfter = await terminal(page, AGENT)
    fs.mkdirSync(path.join(REPO_ROOT, 'tests/terminal/results', LABEL), { recursive: true })
    fs.writeFileSync(path.join(REPO_ROOT, 'tests/terminal/results', LABEL, 't1060-two-presses.json'), JSON.stringify({ before, after, shellBefore, shellAfter }, null, 2))
    await shot(page, 'main-1280-125')
    if (process.env.T1060_BEFORE) {
        await press(app, '=')
        await shot(page, 'main-1280-150')
    }
    for (const part of Object.keys(before)) expect.soft(after[part] / before[part], `${part} drawn at 125%`).toBeCloseTo(1.25, 1)
    expect.soft(shellAfter, 'the terminal underneath keeps its font and its pty size').toEqual(shellBefore)
    if (process.env.T1060_BEFORE) return

    // lines wrap again at every level, nothing runs out sideways
    const badge = own(chat).getByTestId('chat-zoom-badge')
    await expect(badge).toHaveText('125%')
    await box.fill('두 줄로 접히는 긴 글을 입력칸에 써 두고 확대해도 글자와 칸이 어긋나지 않는지 봅니다. '.repeat(4))
    const boxFits = (): Promise<boolean> => box.evaluate((element: HTMLTextAreaElement) => element.scrollHeight <= element.clientHeight + 1 || getComputedStyle(element).overflowY === 'auto')
    for (const level of ['150%', '175%', '200%', '250%', '300%']) {
        await press(app, '=')
        await expect(badge).toHaveText(level)
        expect(await sidewaysOverflow(chat), level).toEqual([])
        expect(await boxFits(), `${level}: the message box grew with its words`).toBe(true)
        if (level === '150%') await shot(page, 'main-1280-150')
    }
    await press(app, '=')
    await expect(badge, 'the end holds').toHaveText('300%')
    await press(app, '0')
    await expect(badge).toHaveCount(0)
    await box.fill('')

    // the paragraph being read stays at the top edge
    await scroller(chat).evaluate((element) => { element.scrollTop = element.scrollHeight * 0.45 })
    await page.waitForTimeout(150)
    const reading = await topParagraph(chat)
    expect(reading).toBeGreaterThan(5)
    for (const [key, times] of [['=', 1], ['=', 2], ['-', 4], ['0', 1]] as const) {
        await press(app, key, times)
        await page.waitForTimeout(150)
        expect(Math.abs((await topParagraph(chat)) - reading), `after ${times}× ⌘${key}`).toBeLessThanOrEqual(1)
    }
    await scroller(chat).evaluate((element) => { element.scrollTop = element.scrollHeight })
    await page.waitForTimeout(150)
    await press(app, '=', 3)
    expect(await scroller(chat).evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight), 'at the end it stays at the end').toBeLessThan(3)

    // 150%: the menus open over what opened them, inside the window
    const chip = own(chat).getByTestId('chat-model-chip')
    await chip.click()
    const menu = own(chat).getByTestId('chat-model-menu')
    await expect(menu).toBeVisible()
    await shot(page, 'main-1280-150-model')
    const [chipAt, menuAt] = [await rect(chip), await rect(menu)]
    expect(Math.abs(menuAt.y + menuAt.height + 6 * 1.5 - chipAt.y), 'the menu sits right over its chip').toBeLessThanOrEqual(2)
    expect(Math.abs(menuAt.x + menuAt.width - (chipAt.x + chipAt.width)), 'and ends where the chip ends').toBeLessThanOrEqual(2)
    expect(menuAt.y).toBeGreaterThanOrEqual(0)
    await page.keyboard.press('Escape')
    for (const [typed, name] of [['/', 'slash'], ['@', 'mention']] as const) {
        await box.fill('')
        await box.pressSequentially(typed)
        const list = own(chat).getByTestId('chat-complete')
        await expect(list, typed).toBeVisible({ timeout: 10_000 })
        await shot(page, `main-1280-150-${name}`)
        const [listAt, composerAt] = [await rect(list), await rect(own(chat).locator('.chat-composer'))]
        expect(Math.abs(listAt.y + listAt.height + 4 * 1.5 - composerAt.y), `${typed}: right over the message box`).toBeLessThanOrEqual(2)
        expect(listAt.y).toBeGreaterThanOrEqual(0)
        expect(Math.abs(listAt.width - composerAt.width)).toBeLessThanOrEqual(2)
        await page.keyboard.press('Escape')
    }
    await box.fill('')
    const find = page.locator(`[data-chat-find-open="${AGENT}"]:visible`)
    const memo = page.locator(`[data-session-memo-toggle="${AGENT}"]:visible`)
    for (const zoomed of ['150%', '50%']) {
        if (zoomed === '50%') await press(app, '-', 9)
        await expect(badge).toHaveText(zoomed)
        const [findAt, memoAt] = [await rect(find), await rect(memo)]
        expect(Math.abs(findAt.y - memoAt.y), `${zoomed}: on the memo's row`).toBeLessThanOrEqual(1)
        expect(Math.abs(findAt.width - 28)).toBeLessThanOrEqual(1)
        expect(Math.abs(memoAt.x - (findAt.x + findAt.width) - 4), `${zoomed}: just left of it`).toBeLessThanOrEqual(1)
        // no words under the buttons' row
        const clear = await own(chat).evaluate((main) => {
            const column = main.querySelector('.chat-scroll > .chat-column')!.getBoundingClientRect()
            return { right: column.right, top: main.querySelector('.chat-scroll')!.getBoundingClientRect().top }
        })
        expect(clear.top >= findAt.y + findAt.height - 1 || clear.right <= findAt.x, `${zoomed}: ${JSON.stringify({ clear, findAt })}`).toBe(true)
        expect(await sidewaysOverflow(chat), zoomed).toEqual([])
    }
    await press(app, '0')
    await press(app, '=', 3)
    await find.click()
    await page.keyboard.type('¶30 ')
    const bar = own(chat).getByTestId('chat-find')
    await expect(bar).toContainText('1 / 1')
    await shot(page, 'main-1280-150-find')
    const barAt = await rect(bar)
    expect(barAt.x + barAt.width).toBeLessThanOrEqual((await rect(find)).x)
    const found = await scroller(chat).evaluate((element) => {
        const p = Array.from(element.querySelectorAll('p')).find((node) => node.textContent?.startsWith('¶30 '))!.getBoundingClientRect()
        const view = element.getBoundingClientRect()
        return p.top >= view.top && p.top < view.bottom
    })
    expect(found, 'the match is scrolled into view').toBe(true)
    await page.keyboard.press('Escape')

    // zoomed in another chat meanwhile: back here, the same paragraph
    const left = await topParagraph(chat)
    await own(await showChat(page, OTHER)).getByTestId('chat-composer').click()
    await press(app, '-', 2)
    await showChat(page)
    await expect.poll(async () => Math.abs((await topParagraph(chat)) - left)).toBeLessThanOrEqual(1)
    await own(chat).getByTestId('chat-composer').click()

    // the badge takes it back, and the keyboard stays in the chat
    await badge.click()
    await expect(badge).toHaveCount(0)
    await expect(box).toBeFocused()
    expect(await drawn(chat)).toEqual(before)
    await press(app, '=')
    await expect(badge).toHaveText('110%')

    // a terminal with the keyboard: its font, as before
    await page.locator(`[data-session-item="${SHELL}"]`).first().click()
    await expect(page.locator('.xterm.focus')).toBeVisible()
    const font = (await terminal(page, SHELL)).font!
    await press(app, '=')
    await expect.poll(async () => (await terminal(page, SHELL)).font).toBe(font + 1)
    expect(await page.evaluate(() => localStorage.getItem('chat-zoom'))).toBe('1.1')
})

test('T1060: one zoom for the split panes, a thread card and the Map\'s panel; the Map keeps its own; a restart keeps it', async () => {
    test.setTimeout(120_000)
    const page = await launch()
    const { app, userDataDir } = result!
    const steps = 2
    let chat = await showChat(page)

    await own(chat).getByTestId('chat-composer').click()
    await press(app, '=', steps)

    // a thread card: both chats zoomed once, its header and the memo's buttons as they were
    const threads = own(chat).getByTestId('chat-thread-chip')
    await threads.click()
    const list = chat.getByTestId('chat-thread-list')
    await expect(list).toBeVisible()
    await shot(page, 'thread-list-1280-125')
    if (!process.env.T1060_BEFORE) {
        const [listAt, threadsAt, chatAt] = [await rect(list), await rect(threads), await rect(chat)]
        expect(Math.abs(listAt.x - threadsAt.x), 'the list starts where its chip starts').toBeLessThanOrEqual(2)
        const gap = listAt.y > threadsAt.y ? listAt.y - (threadsAt.y + threadsAt.height) : threadsAt.y - (listAt.y + listAt.height)
        // its height is measured without its 1px borders
        expect(Math.abs(gap - 6 * 1.25), 'and sits right beside it').toBeLessThanOrEqual(3)
        expect(listAt.width).toBeCloseTo(340 * 1.25, 0)
        expect(listAt.y).toBeGreaterThanOrEqual(chatAt.y)
        expect(listAt.y + listAt.height).toBeLessThanOrEqual(chatAt.y + chatAt.height)
    }
    await list.locator('.chat-thread-session').first().click()
    const card = page.getByTestId('chat-thread-panel')
    await expect(card.getByTestId('chat-composer')).toBeVisible({ timeout: 15_000 })
    await shot(page, 'thread-1280-125')
    if (!process.env.T1060_BEFORE) {
        const inCard = card.getByTestId('chat-view')
        await expect(own(inCard).getByTestId('chat-zoom-badge')).toHaveText('125%')
        const height = (locator: Locator): Promise<number> => locator.evaluate((element) => element.getBoundingClientRect().height)
        expect(await height(own(inCard).getByTestId('chat-model-chip'))).toBeCloseTo(await height(own(chat).getByTestId('chat-model-chip')), 0)
        expect(await sidewaysOverflow(inCard)).toEqual([])
        const [findAt, memoAt] = [await rect(page.locator(`[data-chat-find-open="${AGENT}"]:visible`)), await rect(page.locator(`[data-session-memo-toggle="${AGENT}"]:visible`))]
        expect(Math.abs(memoAt.x - (findAt.x + findAt.width) - 4)).toBeLessThanOrEqual(1)
        expect(Math.abs(memoAt.width - 28)).toBeLessThanOrEqual(1)
    }
    await card.getByTestId('chat-thread-panel-close').click()

    // side by side: a press in one pane zooms both
    await showChat(page, OTHER)
    await page.locator(`[data-session-tab="${AGENT}"]`).first().click({ button: 'right' })
    await page.locator('[data-tab-menu-item="side-by-side"]').click()
    chat = mainChat(page)
    await expect(own(chat).getByTestId('chat-composer')).toBeVisible({ timeout: 15_000 })
    await own(chat).getByTestId('chat-composer').click()
    await shot(page, 'split-1280-125')
    await press(app, '=')
    if (!process.env.T1060_BEFORE) {
        for (const id of [AGENT, OTHER]) {
            await expect(own(mainChat(page, id)).getByTestId('chat-zoom-badge')).toHaveText('150%')
            expect(await sidewaysOverflow(mainChat(page, id)), id).toEqual([])
        }
    }

    for (const width of [900, 1280]) {
        await resizeMainWindow(app, width, 800)
        await page.waitForTimeout(300)
        await shot(page, `split-${width}-150`)
    }

    // the Map's side panel: the keyboard in its Chat zooms the chats, on a pill it zooms the Map
    await page.locator(`[data-session-item="${SHELL}"]`).first().click()
    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="map"]').click()
    const pill = page.locator(`[data-map-page] [data-map-node="${AGENT}"]`)
    await pill.click()
    const peek = page.locator(`[data-session-peek="${AGENT}"]`).getByTestId('chat-view')
    await expect(peek.locator('table').first()).toBeAttached({ timeout: 15_000 })
    await own(peek).getByTestId('chat-composer').click()
    const mapZoom = (): Promise<string | null> => page.locator('[data-map-zoom]').first().getAttribute('data-map-zoom')
    const mapBefore = await mapZoom()
    await press(app, '-')
    await shot(page, 'map-1280-125')
    if (process.env.T1060_BEFORE) return
    const peekBadge = own(peek).getByTestId('chat-zoom-badge')
    await expect(peekBadge).toHaveText('125%')
    expect(await mapZoom()).toBe(mapBefore)
    expect(await sidewaysOverflow(peek)).toEqual([])
    const chip = own(peek).getByTestId('chat-model-chip')
    await chip.scrollIntoViewIfNeeded()
    await chip.click()
    const menuAt = await rect(own(peek).getByTestId('chat-model-menu'))
    const panelAt = await rect(own(peek))
    expect(menuAt.x).toBeGreaterThanOrEqual(panelAt.x - 1)
    expect(menuAt.x + menuAt.width).toBeLessThanOrEqual(panelAt.x + panelAt.width + 1)
    await page.keyboard.press('Escape')
    await page.locator(`[data-map-page] [data-map-node="${SHELL}"]`).focus()
    await press(app, '=')
    await expect.poll(mapZoom).not.toBe(mapBefore)
    await expect(peekBadge).toHaveText('125%')

    await app.close()
    relaunched = await electron.launch({
        args: [path.join(APP_ROOT, 'out/main/index.js')],
        env: { ...process.env, CLIMANGER_TEST_USERDATA: userDataDir, CLIMANGER_TERM_DEBUG: '1', CLIMANGER_TEST_HEADLESS: '1', ...env } as Record<string, string>
    })
    result = null
    dirs.push(userDataDir)
    const again = await relaunched.firstWindow()
    await again.waitForFunction(() => Boolean((window as unknown as { __termDebug?: { ids: () => string[] } }).__termDebug?.ids().length), undefined, { timeout: 30_000 })
    await waitForBufferText(again, AGENT, 'Claude Code (mock)', 30_000)
    await expect(own(await showChat(again)).getByTestId('chat-zoom-badge')).toHaveText('125%')
})

const REPORT = `<!doctype html><html><head><meta charset="utf-8"><title>Report</title><style>
body{margin:0;font:15px/1.6 -apple-system,sans-serif;color:#1f2937;background:#fff}h1{margin:0;padding:18px 24px;font-size:22px;background:#2563eb;color:#fff}
p{margin:12px 24px}.row{display:flex;gap:12px;margin:0 24px}button{width:90px;height:32px}</style></head>
<body><h1>Weekly report</h1><p>The numbers for this week, and what is left to decide.</p>
<div class="row"><button id="a">First</button><button id="b">Second</button><button id="c">Third</button></div>
${'<p>One more line of the report, long enough to wrap when the page is narrow, so its width shows.</p>'.repeat(30)}
<script>window.hits=[];document.addEventListener('click',function(e){window.hits.push(e.target.id||e.target.tagName)})</script></body></html>`

test('T1060: a document in an answer at 125% and 150%', async () => {
    test.setTimeout(120_000)
    const page = await launch({ showDocumentsInChat: true }, (home) => {
        const file = path.join(fs.realpathSync(home), 'report.html')
        fs.writeFileSync(file, REPORT)
        return `The report is ready.\n\n\`${file}\``
    })
    const { app } = result!
    const chat = await showChat(page)
    const main = own(chat)
    const box = main.getByTestId('chat-composer')
    const badge = main.getByTestId('chat-zoom-badge')
    const doc = main.getByTestId('chat-doc')
    await expect(doc).toHaveAttribute('data-up', 'true', { timeout: 15_000 })
    const drawnReport = (): Frame | undefined => page.frames().find((candidate) => candidate.url().endsWith('/report.html'))
    await expect.poll(() => drawnReport() !== undefined, { timeout: 15_000 }).toBe(true)
    const frame = drawnReport()!
    const report: unknown[] = []

    for (const [level, times] of [['100%', 0], ['125%', 2], ['150%', 1]] as const) {
        await box.click()
        await press(app, '=', times)
        if (times) await expect(badge).toHaveText(level)
        const zoom = parseInt(level, 10) / 100

        await doc.getByTestId('chat-doc-toggle').click()
        await expect(doc).toHaveAttribute('data-state', 'expanded')
        await page.waitForTimeout(400)
        const [whole, seen, card, drawnFrame] = [await rect(doc), await rect(scroller(chat)), await rect(doc.locator('.chat-doc-body')), await rect(doc.locator('iframe'))]
        const inside = await frame.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight, ratio: window.devicePixelRatio, sideways: document.documentElement.scrollWidth > window.innerWidth }))
        report.push({ level, whole, seen, drawnFrame, inside })
        fs.writeFileSync(path.join(REPO_ROOT, 'tests/terminal/results', LABEL, 't1060-document.json'), JSON.stringify(report, null, 2))
        await shot(page, `document-1280-${parseInt(level, 10)}`)
        expect.soft(whole.y, `${level}: its Fold line is on screen`).toBeGreaterThanOrEqual(seen.y - 1)
        expect.soft(whole.y + whole.height, `${level}: and its end`).toBeLessThanOrEqual(seen.y + seen.height + 1)
        expect.soft(Math.abs(drawnFrame.width - card.width), `${level}: the page fills the card`).toBeLessThanOrEqual(3)
        expect.soft(Math.abs(drawnFrame.height - card.height)).toBeLessThanOrEqual(3)
        expect.soft(drawnFrame.width / inside.width, `${level}: the page is drawn at the chat's zoom`).toBeCloseTo(zoom, 1)
        expect.soft(inside.sideways, `${level}: its lines wrap in the card`).toBe(false)
        // a real press at where each button is drawn
        await frame.evaluate(() => { (window as unknown as { hits: string[] }).hits.length = 0 })
        for (const id of ['a', 'b', 'c']) {
            const at = await frame.evaluate((name) => { const r = document.getElementById(name)!.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } }, id)
            const scale = drawnFrame.width / inside.width
            await page.mouse.click(drawnFrame.x + at.x * scale, drawnFrame.y + at.y * scale)
        }
        await page.waitForTimeout(200)
        expect.soft(await frame.evaluate(() => (window as unknown as { hits: string[] }).hits), `${level}: a press lands on what is drawn there`).toEqual(['a', 'b', 'c'])
        await doc.getByTestId('chat-doc-toggle').click()
        await expect(doc).toHaveAttribute('data-state', 'folded')
    }

})

test('T1060: the question card at 125% and 150%', async () => {
    test.setTimeout(120_000)
    const page = await launch()
    const { app } = result!
    const chat = await showChat(page)
    const main = own(chat)
    const box = main.getByTestId('chat-composer')
    const badge = main.getByTestId('chat-zoom-badge')
    const card = main.getByTestId('chat-prompt-card')
    const cut = (): Promise<string[]> => card.evaluate((element) => {
        const edge = element.getBoundingClientRect()
        const out: string[] = []
        const chat = element.closest('.chat-main')!
        const [whole, talk, message] = [chat, chat.querySelector('.chat-scroll')!, chat.querySelector('.chat-composer')!].map((part) => part.getBoundingClientRect())
        if (edge.bottom > message.top || message.bottom > whole.bottom) out.push(`card to ${edge.bottom}, message box ${message.top}–${message.bottom}, chat to ${whole.bottom}`)
        if (talk.height < 75) out.push(`${talk.height}px of the conversation left`)
        for (const part of Array.from(element.querySelectorAll<HTMLElement>('.chat-prompt-question, .chat-prompt-option, .chat-prompt-custom, .chat-prompt-body'))) {
            const r = part.getBoundingClientRect()
            if (r.left < edge.left - 1 || r.right > edge.right + 1 || part.scrollWidth > part.clientWidth + 1) out.push(`${part.className} ${r.left}–${r.right} in ${edge.left}–${edge.right}`)
        }
        return out
    })
    const pressable = async (target: Locator): Promise<boolean> => {
        await target.scrollIntoViewIfNeeded()
        const at = await rect(target)
        return target.evaluate((element, [x, y]) => element.contains(document.elementFromPoint(x, y)), [at.x + at.width / 2, at.y + at.height / 2] as const)
    }
    const ask = async (question: string): Promise<void> => {
        await box.fill(question)
        await box.press('Enter')
        await expect(card).toBeVisible({ timeout: 10_000 })
        await page.waitForTimeout(400)
    }
    for (const [level, times] of [['125%', 2], ['150%', 1]] as const) {
        await box.click()
        await press(app, '=', times)
        await expect(badge).toHaveText(level)
        await ask('QUESTION')
        await shot(page, `question-1280-${parseInt(level, 10)}`)
        expect(await cut(), level).toEqual([])
        const options = card.getByTestId('chat-prompt-option')
        for (let i = 0; i < await options.count(); i++) expect(await pressable(options.nth(i)), `${level}: option ${i + 1}`).toBe(true)
        const picked = await rect(options.nth(1))
        await page.mouse.click(picked.x + picked.width / 2, picked.y + picked.height / 2)
        await waitForBufferText(page, AGENT, 'CHOSE: 파랑', 10_000)
        await expect(card).toHaveCount(0, { timeout: 10_000 })

        await ask('QUESTION')
        const field = card.getByTestId('chat-prompt-custom-input')
        expect(await pressable(field), `${level}: the typed answer`).toBe(true)
        await field.click()
        await page.keyboard.type(`초록 ${level}`)
        await card.getByTestId('chat-prompt-custom-send').click()
        await waitForBufferText(page, AGENT, `CHOSE: custom 초록 ${level}`, 10_000)
        await expect(card).toHaveCount(0, { timeout: 10_000 })
    }

    // four tabs, taller than the room: the card scrolls
    await resizeMainWindow(app, 900, 700)
    await ask('FORM4')
    await shot(page, 'question-form4-900-150')
    expect(await cut()).toEqual([])
    const options = card.getByTestId('chat-prompt-option')
    for (let i = 0; i < await options.count(); i++) expect(await pressable(options.nth(i)), `form option ${i + 1}`).toBe(true)
})

test('T1060 captures for the review: the main chat at 100, 125 and 150%, 1280 and 900 wide', async () => {
    test.skip(!process.env.T1060_SHOTS, 'only for the review page (T1060_SHOTS)')
    const page = await launch()
    const chat = await showChat(page)
    for (const width of [1280, 900]) {
        await resizeMainWindow(result!.app, width, 800)
        await own(chat).getByTestId('chat-composer').click()
        await press(result!.app, '0')
        await scroller(chat).evaluate((element) => { element.scrollTop = element.scrollHeight })
        for (const [level, times] of [[100, 0], [125, 2], [150, 1]] as const) {
            await press(result!.app, '=', times)
            await shot(page, `review-${width}-${level}`)
        }
    }
})
