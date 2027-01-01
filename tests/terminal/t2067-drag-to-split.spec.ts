import { test, expect, type Locator, type Page } from '@playwright/test'
import fs from 'fs'
import http from 'http'
import os from 'os'
import path from 'path'
import { controlApi } from './fixtures/control-api'
import { writeBot } from './fixtures/bot-homes'
import { chooseSidebarView, closeApp, launchAppWithWorkspaces, resizeMainWindow, termText, waitForBufferText, writeToTerminal, type LaunchResult, REPO_ROOT } from './helpers'

/**
 * T2067 — a tab (or a sidebar row) dragged over the session area opens split view where the mark shows it will land.
 * Every drag of a session is the real mouse; the browser makes the HTML5 drag events itself. A file or text from another
 * app is put in as drag events (CDP `Input.dispatchDragEvent`).
 * T2067_SHOTS=<dir> + T2067_LABEL keep screenshots.
 */

const SHOTS = process.env.T2067_SHOTS
const LABEL = process.env.T2067_LABEL ?? 'after'
const SESSIONS = [
    { id: 's-a', name: 'Alpha' }, { id: 's-b', name: 'Bravo' }, { id: 's-c', name: 'Charlie' },
    { id: 's-d', name: 'Delta' }, { id: 's-e', name: 'Echo' }
]

let ctx: LaunchResult | null = null
const cleanups: Array<() => void> = []
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    for (const cleanup of cleanups.splice(0)) cleanup()
})

function tempDir(): string {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't2067-')))
    // a shell that is just ending may still write its history here
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))
    return dir
}

/** Nothing of this Mac on the screenshots: no shell prompt with its name, no bots, no ports. */
function ownPlace(): Record<string, string> {
    const dir = tempDir()
    fs.writeFileSync(path.join(dir, '.zshrc'), "PROMPT='$ '\n")
    return { ZDOTDIR: dir, CLIMANAGER_HOME: path.join(dir, 'clim') }
}

const tab = (page: Page, id: string): Locator => page.locator(`[data-session-tab="${id}"]`)
const row = (page: Page, id: string): Locator => page.locator(`[data-session-item="${id}"]`).first()
const mark = (page: Page): Locator => page.locator('[data-split-drop-mark]')
const panes = (page: Page): Promise<string[]> => page.locator('[data-pane-header]').evaluateAll((els) => els.map((el) => el.getAttribute('data-pane-header') ?? ''))
const tabOrder = (page: Page): Promise<string[]> => page.locator('[data-session-tab]').evaluateAll((els) => els.map((el) => el.getAttribute('data-session-tab') ?? ''))
async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(250)
    await page.screenshot({ path: path.join(SHOTS, `${name}-${LABEL}.png`) })
}

/** The session area: what the panes fill. */
async function area(page: Page): Promise<{ x: number; y: number; width: number; height: number }> {
    return page.evaluate(() => {
        const box = document.querySelector('[data-session-pane]')!.parentElement!.parentElement!.getBoundingClientRect()
        return { x: box.x, y: box.y, width: box.width, height: box.height }
    })
}

/** Presses `from` and moves over the area at these fractions of it, still holding. */
async function dragOver(page: Page, from: Locator, x: number, y: number): Promise<void> {
    // still first: the tab row changes its height when a split opens or closes, and a press on its old edge starts no drag
    await from.hover()
    let seen = ''
    await expect.poll(async () => {
        const last = seen
        seen = JSON.stringify(await from.boundingBox())
        return seen === last
    }, { intervals: [200] }).toBe(true)
    const start = (await from.boundingBox())!
    const box = await area(page)
    // on the name: a sidebar row's reorder grip is left of it
    const x0 = start.x + Math.min(70, start.width / 2)
    await repeatDragover(page)
    await page.mouse.move(x0, start.y + start.height / 2)
    await page.mouse.down()
    await page.mouse.move(x0 + 10, start.y + start.height / 2, { steps: 4 })
    await page.mouse.move(box.x + box.width * x, box.y + box.height * y, { steps: 10 })
    await page.mouse.move(box.x + box.width * x + 1, box.y + box.height * y, { steps: 2 })
}

/**
 * A drag held still goes on sending dragover, about every 50 ms (a real mouse on macOS, Electron 39); Playwright's sends one
 * for a move only. So the page repeats the last one while the pointer is in the window, until `stopRepeating`.
 */
async function repeatDragover(page: Page): Promise<void> {
    await page.evaluate(() => {
        const w = window as unknown as { __stopRepeating?: () => void }
        w.__stopRepeating?.()
        let last: { x: number; y: number; types: readonly string[] } | null = null
        const heard = new AbortController()
        const options = { capture: true, signal: heard.signal }
        window.addEventListener('dragover', (event) => {
            if (event.isTrusted) last = { x: event.clientX, y: event.clientY, types: event.dataTransfer!.types }
        }, options)
        window.addEventListener('dragleave', (event) => { if (event.isTrusted && !event.relatedTarget) last = null }, options)
        const timer = setInterval(() => {
            if (!last) return
            const dataTransfer = new DataTransfer()
            for (const type of last.types) dataTransfer.setData(type, '')
            document.elementFromPoint(last.x, last.y)?.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, clientX: last.x, clientY: last.y, dataTransfer }))
        }, 50)
        w.__stopRepeating = () => { clearInterval(timer); heard.abort() }
        for (const type of ['drop', 'dragend']) window.addEventListener(type, w.__stopRepeating, options)
    })
}
const stopRepeating = (page: Page): Promise<void> => page.evaluate(() => (window as unknown as { __stopRepeating?: () => void }).__stopRepeating?.())

/**
 * Esc, then the button: a drag given up where the pointer is. A real mouse's then sends a dragleave with no relatedTarget
 * (macOS, Electron 39); Playwright's Esc, CDP's dragCancel, sends none. `leave: false` gives it up without.
 */
async function giveUp(page: Page, { leave = true } = {}): Promise<void> {
    await stopRepeating(page)
    await page.keyboard.press('Escape')
    if (leave) await page.evaluate(() => (document.querySelector('[data-split-drop-zone]') ?? document.body).dispatchEvent(new DragEvent('dragleave', { bubbles: true })))
    await page.mouse.up()
}

/** Let go outside the window. */
async function letGoOutside(page: Page): Promise<void> {
    await page.mouse.move(-20, 400)
    await stopRepeating(page)
    await page.mouse.up()
}

/** The mark, in fractions of the area. */
async function markedPlace(page: Page): Promise<number[]> {
    const box = await area(page)
    const at = (await mark(page).boundingBox())!
    return [(at.x - box.x) / box.width, (at.y - box.y) / box.height, at.width / box.width, at.height / box.height].map((n) => Math.round(n * 100) / 100)
}

async function start(): Promise<Page> {
    ctx = await launchAppWithWorkspaces([{ id: 'w-t2067', name: 'Project', path: tempDir(), sessions: SESSIONS }], {
        env: ownPlace(),
        settings: { showHomeWorkspace: false, previewSessionTabs: false, showBots: false, portMonitorEnabled: false }
    })
    await resizeMainWindow(ctx.app, 1440, 900)
    for (const session of [...SESSIONS].reverse()) {
        await row(ctx.page, session.id).click()
        await expect(tab(ctx.page, session.id)).toBeVisible()
    }
    await expect(tab(ctx.page, SESSIONS[0].id)).toHaveAttribute('data-active', 'true')
    return ctx.page
}

test('T2067 tabs dropped on the session area open split view at the marked place, up to four', async () => {
    const page = await start()
    const terminal = page.locator('[data-session-id="s-a"] .xterm-screen')
    await terminal.click()
    await page.keyboard.type('echo half-typed')
    await waitForBufferText(page, 's-a', 'echo half-typed', 10_000)
    const order = await tabOrder(page)

    // Esc, and a drop outside the window, change nothing
    await dragOver(page, tab(page, 's-b'), 0.8, 0.5)
    await shot(page, '1-right-half-1440')
    await expect(mark(page)).toHaveText('Create split view')
    expect(await markedPlace(page)).toEqual([0.5, 0, 0.5, 1])
    await page.keyboard.press('Escape')
    await expect(mark(page)).toHaveCount(0)
    await page.mouse.up()
    expect(await panes(page)).toEqual([])
    await dragOver(page, tab(page, 's-b'), 0.8, 0.5)
    await letGoOutside(page)
    await expect(page.locator('[data-split-drop-zone]')).toHaveCount(0)
    expect(await panes(page)).toEqual([])

    // the session on screen has nothing to split with
    await dragOver(page, tab(page, 's-a'), 0.8, 0.5)
    await expect(mark(page)).toHaveText('This is the session on screen')
    await expect(mark(page)).toHaveAttribute('data-split-drop-mark', 'blocked')
    await page.mouse.up()
    expect(await panes(page)).toEqual([])

    // left half: before the session on screen, whose half-typed line stays
    await dragOver(page, tab(page, 's-b'), 0.2, 0.5)
    expect(await markedPlace(page)).toEqual([0, 0, 0.5, 1])
    await page.mouse.up()
    await expect.poll(() => panes(page)).toEqual(['s-b', 's-a'])
    await expect(tab(page, 's-b')).toHaveAttribute('data-active', 'true')
    // each pane pressed takes what is typed
    await page.locator('[data-session-id="s-b"] .xterm-screen').click()
    await page.keyboard.type('in the new pane')
    await waitForBufferText(page, 's-b', 'in the new pane', 10_000)
    await terminal.click()
    await page.keyboard.type('-on')
    // the narrower pane folds the line
    const unfolded = async (): Promise<string> => (await termText(page, 's-a')).replace(/\s/g, '')
    await expect.poll(async () => (await unfolded()).endsWith('echohalf-typed-on')).toBe(true)

    // already in a pane: a tab has nowhere to go and changes nothing; a sidebar row brings that pane forward, as before
    await expect(tab(page, 's-a')).toHaveAttribute('data-active', 'true')
    await dragOver(page, tab(page, 's-b'), 0.8, 0.5)
    await expect(mark(page)).toHaveText('Already in split view')
    await expect(mark(page)).toHaveAttribute('data-split-drop-mark', 'blocked')
    await page.mouse.up()
    await expect(tab(page, 's-a')).toHaveAttribute('data-active', 'true')
    await dragOver(page, row(page, 's-b'), 0.8, 0.5)
    await expect(mark(page)).toHaveAttribute('data-split-drop-mark', 'place')
    await page.mouse.up()
    await expect(tab(page, 's-b')).toHaveAttribute('data-active', 'true')
    expect(await panes(page)).toEqual(['s-b', 's-a'])

    // two panes: the third goes above or below; three: into a quarter
    await dragOver(page, tab(page, 's-c'), 0.3, 0.8)
    await expect(mark(page)).toHaveText('Add to split view (2/4)')
    expect(await markedPlace(page)).toEqual([0, 0.5, 1, 0.5])
    await shot(page, '2-below-1440')
    await page.mouse.move((await area(page)).x + (await area(page)).width * 0.8, (await area(page)).y + 60, { steps: 6 })
    expect(await markedPlace(page)).toEqual([0.5, 0, 0.5, 0.5])
    await page.mouse.up()
    await expect.poll(() => panes(page)).toEqual(['s-b', 's-c', 's-a'])
    await expect(tab(page, 's-c')).toHaveAttribute('data-active', 'true')
    await dragOver(page, tab(page, 's-d'), 0.2, 0.8)
    expect(await markedPlace(page)).toEqual([0, 0.5, 0.5, 0.5])
    await page.mouse.up()
    await expect.poll(() => panes(page)).toEqual(['s-b', 's-c', 's-d', 's-a'])

    // four is the limit: the menu's words, nothing marked, nothing done
    await dragOver(page, tab(page, 's-e'), 0.2, 0.8)
    await expect(mark(page)).toHaveText('Split view holds 4 panes — close one first')
    await expect(mark(page)).toHaveAttribute('data-split-drop-mark', 'blocked')
    await shot(page, '3-full-1440')
    await page.mouse.up()
    expect(await panes(page)).toEqual(['s-b', 's-c', 's-d', 's-a'])
    expect(await tabOrder(page), 'the row kept its order').toEqual(order)
})

test('T2067 the tab row and the sidebar keep their own drops; a tab or a row held for five seconds splits', async () => {
    const page = await start()
    await resizeMainWindow(ctx!.app, 900, 700)

    // along the row: a move in the row; the place in it is marked only while the pointer is there
    const line = page.locator('[data-session-tab] > span.w-0\\.5')
    const bravo = (await tab(page, 's-b').boundingBox())!
    const box = await area(page)
    const before = await tabOrder(page)
    await page.mouse.move(bravo.x + 20, bravo.y + 10)
    await page.mouse.down()
    const target = (await tab(page, before[2]).boundingBox())!
    await page.mouse.move(target.x + target.width * 0.8, target.y + 10, { steps: 8 })
    await expect(line).toHaveCount(1)
    await expect(mark(page)).toHaveCount(0)
    await page.mouse.move(box.x + box.width * 0.2, box.y + 200, { steps: 6 })
    await shot(page, '4-left-half-900')
    await expect(line).toHaveCount(0)
    await expect(mark(page)).toHaveCount(1)
    await page.mouse.move(target.x + target.width * 0.8, target.y + 10, { steps: 6 })
    await page.mouse.move(target.x + target.width * 0.8 + 1, target.y + 10, { steps: 2 })
    await expect(line).toHaveCount(1)
    await page.mouse.up()
    const without = before.filter((id) => id !== 's-b')
    await expect.poll(() => tabOrder(page)).toEqual([...without.slice(0, without.indexOf(before[2]) + 1), 's-b', ...without.slice(without.indexOf(before[2]) + 1)])
    expect(await panes(page)).toEqual([])

    // a tab let go over a sidebar row relates nothing; a row over another row still does
    const relations = (): unknown[] => (JSON.parse(fs.readFileSync(path.join(ctx!.userDataDir, 'config.json'), 'utf8')) as { sessionRelations?: unknown[] }).sessionRelations ?? []
    const drag = async (from: Locator, to: Locator): Promise<void> => {
        const a = (await from.boundingBox())!
        const b = (await to.boundingBox())!
        await page.mouse.move(a.x + 40, a.y + a.height / 2)
        await page.mouse.down()
        await page.mouse.move(b.x + 60, b.y + b.height / 2, { steps: 10 })
        await page.mouse.move(b.x + 62, b.y + b.height / 2, { steps: 2 })
        await page.mouse.up()
        await page.waitForTimeout(500)
    }
    await chooseSidebarView(page, 'list')
    await drag(tab(page, 's-a'), row(page, 's-c'))
    expect(relations()).toHaveLength(0)
    await drag(row(page, 's-b'), row(page, 's-c'))
    await expect.poll(() => relations().length).toBe(1)
    expect(await panes(page)).toEqual([])

    // the Board cannot be a pane: no mark
    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="board"]').click()
    await dragOver(page, page.locator('[data-page-tab="app:board"]'), 0.8, 0.5)
    await expect(page.locator('[data-split-drop-zone]')).toHaveCount(0)
    await page.mouse.up()

    // held for five seconds, over a terminal and over that page
    await tab(page, 's-a').click()
    await dragOver(page, tab(page, 's-c'), 0.8, 0.5)
    await page.waitForTimeout(5_000)
    await expect(mark(page)).toHaveText('Create split view')
    await page.mouse.up()
    await expect.poll(() => panes(page)).toEqual(['s-a', 's-c'])
    await page.locator('[data-pane-header="s-c"] button').last().click()
    await expect.poll(() => panes(page)).toEqual([])
    await page.locator('[data-page-tab="app:board"]').click()
    await dragOver(page, row(page, 's-d'), 0.8, 0.5)
    await page.waitForTimeout(5_000)
    await expect(mark(page)).toHaveText('Create split view')
    await page.mouse.up()
    await expect.poll(() => panes(page)).toEqual(['s-a', 's-d'])
    await expect(page.locator('[data-page-tab][data-active="true"]')).toHaveCount(0)
})

/** An agent's session beside a shell, a plugin, and a web page to open. */
async function startWithChat(settings: Record<string, unknown> = {}, more: typeof SESSIONS = []): Promise<{ page: Page; url: string; env: Record<string, string> }> {
    const home = tempDir()
    const plugin = path.join(home, 'hello-todos')
    fs.cpSync(path.join(REPO_ROOT, 'tests/fixtures/plugins/hello-todos'), plugin, { recursive: true })
    const conversation = '00000000-0000-4000-8000-000000020670'
    const project = path.join(home, 'project')
    const claude = path.join(home, 'claude')
    const transcripts = path.join(claude, 'projects', project.replace(/[^A-Za-z0-9]/g, '-'))
    fs.mkdirSync(project)
    fs.writeFileSync(path.join(project, 'page.html'), '<h1>A document</h1>')
    fs.mkdirSync(transcripts, { recursive: true })
    const line = (type: 'user' | 'assistant', text: string, n: number): string => JSON.stringify({
        type, uuid: `t2067-${n}`, parentUuid: n ? `t2067-${n - 1}` : null, isSidechain: false, sessionId: conversation, cwd: project,
        timestamp: new Date(Date.UTC(2026, 11, 30, 1, n)).toISOString(), userType: 'external', version: '2.1.358',
        message: type === 'user' ? { role: 'user', content: text } : { role: 'assistant', id: `m-${n}`, type: 'message', model: 'claude-sonnet-5', content: [{ type: 'text', text }] }
    })
    fs.writeFileSync(path.join(transcripts, `${conversation}.jsonl`), [line('user', 'Hello', 0), line('assistant', `See ${path.join(project, 'page.html')}`, 1)].join('\n') + '\n')
    const server = http.createServer((_request, response) => response.end('<title>Local page</title><body style="background:#fff">Local page</body>'))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    cleanups.push(() => server.close())
    const url = `127.0.0.1:${(server.address() as { port: number }).port}/`

    const env = { ...ownPlace(), CLAUDE_CONFIG_DIR: claude }
    ctx = await launchAppWithWorkspaces([{
        id: 'w-t2067', name: 'Project', path: project,
        sessions: [
            { id: 's-chat', name: 'Chat', cliToolName: 'claude', cliSessionId: conversation, cliCommand: `node ${path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')}` },
            { id: 's-b', name: 'Bravo' }, ...more
        ]
    }], {
        settings: { showHomeWorkspace: false, previewSessionTabs: false, showBots: false, portMonitorEnabled: false, ...settings },
        env,
        config: { plugins: { enabled: true, list: [{ id: 'hello-todos', source: { kind: 'folder' }, dir: plugin, enabled: true, installedAt: 1 }] } }
    })
    await resizeMainWindow(ctx.app, 1440, 900)
    return { page: ctx.page, url, env }
}

test('T2067 over a web page, a Chat draft left as it was, and a plugin’s tab that stays a tab', async () => {
    const { page, url } = await startWithChat()
    await row(page, 's-b').click()
    await row(page, 's-chat').click()
    await page.getByTestId('view-toggle-chat').first().click()
    const box = page.locator('[data-session-pane="s-chat"]').getByTestId('chat-composer')
    await box.click()
    await page.keyboard.type('a draft kept')

    // over a web page, which takes the mouse for itself: the page gives way to the split
    await page.locator('[data-browser-button]').click()
    await page.locator('[data-browser-address]').fill(url)
    await page.locator('[data-browser-address]').press('Enter')
    await expect(page.locator('[data-page-tab^="app:browser:"]')).toContainText('Local page')
    // its own tab has no pane to go to (let go in the row: a drag that ends inside the web page leaves Playwright's mouse stuck)
    const web = (await page.locator('[data-page-tab^="app:browser:"]').boundingBox())!
    await page.mouse.move(web.x + 30, web.y + 10)
    await page.mouse.down()
    await page.mouse.move(web.x + 45, web.y + 10, { steps: 5 })
    await expect(page.locator('[data-split-drop-zone]')).toHaveCount(0)
    await page.mouse.up()
    await dragOver(page, tab(page, 's-b'), 0.5, 0.7)
    const over = await page.evaluate(() => {
        const area = document.querySelector('[data-session-pane]')!.parentElement!.parentElement!.getBoundingClientRect()
        return document.elementFromPoint(area.x + area.width / 2, area.y + area.height * 0.7)?.outerHTML.slice(0, 60)
    })
    expect(over, 'the drop zone is above the web page').toContain('data-split-drop-zone')
    await shot(page, '5-over-web-page-1440')
    await page.mouse.up()
    await expect(page.locator('[data-page-tab][data-active="true"]')).toHaveCount(0)
    await expect.poll(() => panes(page)).toEqual(['s-chat', 's-b'])
    await expect(box).toHaveValue('a draft kept')

    // a plugin's tab is not a session: nothing is marked, and it stays a tab
    await page.locator('[data-plugin-header-button="hello-todos"]').click({ timeout: 20_000 })
    const plugin = page.locator('[data-page-tab="hello-todos"]')
    await tab(page, 's-chat').click()
    await dragOver(page, plugin, 0.2, 0.2)
    await expect(page.locator('[data-split-drop-zone]')).toHaveCount(0)
    await page.mouse.up()
    await page.waitForTimeout(300)
    await expect(plugin).toHaveCount(1)
    await expect(page.locator('[data-plugin-pane]')).toHaveCount(0)
    expect(await panes(page)).toEqual(['s-chat', 's-b'])
    await expect(box).toHaveValue('a draft kept')
})

test('T2067 a tab dropped is the active pane, also from Work: what is typed and ⌘W right after go there', async () => {
    const { page } = await startWithChat({}, [{ id: 's-a', name: 'Alpha' }])
    const box = page.locator('[data-session-pane="s-chat"]').getByTestId('chat-composer')
    await row(page, 's-chat').click()
    await waitForBufferText(page, 's-chat', 'Claude Code (mock)', 20_000)
    await page.getByTestId('view-toggle-chat').first().click()
    await row(page, 's-a').click()
    await row(page, 's-b').click()
    const written = async (id: string): Promise<string> => (await termText(page, id)).replace(/\s/g, '')
    const drop = async (id: string, work: boolean): Promise<void> => {
        await page.locator('[data-session-id="s-b"] .xterm-screen').click()
        if (work) {
            await page.evaluate(() => window.dispatchEvent(new CustomEvent('climanager:open-app-page-tab', { detail: { id: 'app:board', title: 'Work' } })))
            await expect(page.locator('[data-page-tab="app:board"]')).toHaveAttribute('data-active', 'true')
        }
        // before the pane in use: its number changes
        await dragOver(page, tab(page, id), 0.2, 0.5)
        await page.mouse.up()
        await expect.poll(() => panes(page)).toEqual([id, 's-b'])
        await expect(tab(page, id)).toHaveAttribute('data-active', 'true')
    }
    const closeBeside = async (id: string): Promise<void> => {
        await page.locator(`[data-pane-header="${id}"] button`).last().click()
        await expect.poll(() => panes(page)).toEqual([])
    }
    for (const work of [false, true]) {
        await drop('s-a', work)
        await page.waitForTimeout(400)
        await page.keyboard.type(`k${work};`)
        await expect.poll(() => written('s-a')).toContain(`k${work};`)
        await expect(tab(page, 's-a')).toHaveAttribute('data-active', 'true')
        await closeBeside('s-a')
        await drop('s-chat', work)
        await expect(box).toBeFocused()
        await page.keyboard.type('!')
        await expect(box).toHaveValue(work ? '!!' : '!')
        await expect(tab(page, 's-chat')).toHaveAttribute('data-active', 'true')
        await closeBeside('s-chat')
    }
    expect(await written('s-b')).toBe('$')
    await drop('s-a', false)
    await page.keyboard.press('Meta+w')
    await expect(row(page, 's-a')).toHaveCount(0)
    await expect(row(page, 's-b')).toHaveCount(1)
})

/** Alpha on screen with the keyboard in its terminal; the others have tabs. */
async function typingInAlpha(more: typeof SESSIONS): Promise<{ page: Page; api: Awaited<ReturnType<typeof controlApi>>; written: (id: string) => Promise<string>; dropBeside: (id: string, x: number, y: number) => Promise<void> }> {
    const { page, env } = await startWithChat({ controlApi: { enabled: true, port: 0 } }, [SESSIONS[0], ...more])
    for (const id of [...more.map((session) => session.id), 's-b', 's-a']) await row(page, id).click()
    await page.locator('[data-session-id="s-a"] .xterm-screen').click()
    return {
        page, api: await controlApi(env.CLIMANAGER_HOME),
        written: async (id) => (await termText(page, id)).replace(/\s/g, ''),
        dropBeside: async (id, x, y) => {
            await dragOver(page, tab(page, id), x, y)
            await page.mouse.up()
            await expect.poll(() => panes(page)).toContain(id)
            await page.waitForTimeout(400)
        }
    }
}

test('T2067 the AI made another pane active while the person searched in Work: what is typed goes to the terminal dropped', async () => {
    const { page, api, written, dropBeside } = await typingInAlpha([SESSIONS[2]])
    await dropBeside('s-b', 0.8, 0.5)
    await page.locator('[data-session-id="s-a"] .xterm-screen').click()
    expect((await api('POST', '/v1/sessions/s-b/focus')).status).toBe(200)
    await expect(tab(page, 's-b')).toHaveAttribute('data-active', 'true')
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('climanager:open-app-page-tab', { detail: { id: 'app:board', title: 'Work' } })))
    await page.locator('[data-board-page] input').first().click()
    await page.keyboard.type('zz')
    await dropBeside('s-c', 0.5, 0.8)
    await page.keyboard.type('three')
    await expect.poll(() => written('s-c')).toContain('three')
    expect(await written('s-a') + await written('s-b')).toBe('$$')
})

test('T2067 the row of a session already in a pane, dropped on Work: Work stays in front and ⌘W closes it', async () => {
    const { page } = await typingInAlpha([])
    const work = page.locator('[data-page-tab="app:board"]')
    await tab(page, 's-b').click({ button: 'right' })
    await page.getByText('Open Side by Side').click()
    await expect.poll(() => panes(page)).toEqual(['s-a', 's-b'])
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('climanager:open-app-page-tab', { detail: { id: 'app:board', title: 'Work' } })))
    await expect(work).toHaveAttribute('data-active', 'true')
    await dragOver(page, row(page, 's-b'), 0.8, 0.5)
    await page.mouse.up()
    await page.waitForTimeout(400)
    await expect(work).toHaveAttribute('data-active', 'true')
    await page.keyboard.press('Meta+w')
    await expect(work).toHaveCount(0)
    await expect(row(page, 's-b')).toHaveCount(1)
    expect(await panes(page)).toEqual(['s-a', 's-b'])
})

test('T2067 a Chat with no box to type in: from the menu the pane in use stays the active one; its tab dropped, the Chat is, and ⌘W ends it', async () => {
    const { page } = await startWithChat()
    await row(page, 's-chat').click()
    await waitForBufferText(page, 's-chat', 'Claude Code (mock)', 20_000)
    await page.getByTestId('view-toggle-chat').first().click()
    // its shell ends: a Chat with no box to type in, which takes no keyboard when it comes on screen
    await writeToTerminal(page, 's-chat', '\x03')
    await page.waitForTimeout(500)
    await writeToTerminal(page, 's-chat', 'exit\r')
    await expect(page.locator('[data-session-pane="s-chat"]').getByTestId('chat-composer')).toHaveCount(0, { timeout: 15_000 })
    await row(page, 's-b').click()
    await page.locator('[data-session-id="s-b"] .xterm-screen').click()
    await tab(page, 's-chat').click({ button: 'right' })
    await page.getByText('Open Side by Side').click()
    await expect.poll(() => panes(page)).toEqual(['s-b', 's-chat'])
    await page.waitForTimeout(500)
    await expect(tab(page, 's-b')).toHaveAttribute('data-active', 'true')

    await page.locator('[data-pane-header="s-chat"] button').last().click()
    await expect.poll(() => panes(page)).toEqual([])
    await dragOver(page, tab(page, 's-chat'), 0.2, 0.5)
    await page.mouse.up()
    await expect.poll(() => panes(page)).toEqual(['s-chat', 's-b'])
    await page.waitForTimeout(500)
    await expect(tab(page, 's-chat')).toHaveAttribute('data-active', 'true')
    await page.keyboard.type('nowhere')
    await page.waitForTimeout(200)
    expect(await termText(page, 's-b')).not.toContain('nowhere')
    await page.keyboard.press('Meta+w')
    await expect(row(page, 's-chat')).toHaveCount(0)
    await expect(row(page, 's-b')).toHaveCount(1)
})

for (const work of [false, true]) {
    test(`T2067 a Chat’s tab dropped${work ? ' on Work' : ''} and ⌘W right after: the Chat ends, not the terminal in use`, async () => {
        const { page } = await startWithChat()
        await row(page, 's-chat').click()
        await waitForBufferText(page, 's-chat', 'Claude Code (mock)', 20_000)
        await page.getByTestId('view-toggle-chat').first().click()
        await row(page, 's-b').click()
        await page.locator('[data-session-id="s-b"] .xterm-screen').click()
        if (work) {
            await page.evaluate(() => window.dispatchEvent(new CustomEvent('climanager:open-app-page-tab', { detail: { id: 'app:board', title: 'Work' } })))
            await expect(page.locator('[data-page-tab="app:board"]')).toHaveAttribute('data-active', 'true')
        }
        await dragOver(page, tab(page, 's-chat'), 0.8, 0.5)
        await page.mouse.up()
        await expect(page.locator('[data-session-pane="s-chat"]').getByTestId('chat-composer')).toBeFocused()
        await page.keyboard.press('Meta+w')
        await expect(row(page, 's-chat')).toHaveCount(0)
        await expect(row(page, 's-b')).toHaveCount(1)
    })
}

/** Chat and a document side by side; Bravo and Alpha have tabs. */
async function beside(page: Page): Promise<void> {
    for (const id of ['s-b', 's-a', 's-chat']) await row(page, id).click()
    await waitForBufferText(page, 's-chat', 'Claude Code (mock)', 20_000)
    await page.getByTestId('view-toggle-chat').first().click()
    await page.getByTestId('chat-file-link').first().click({ modifiers: ['Alt'] })
    await expect(page.locator('[data-session-pane="s-chat"]')).toBeVisible()
    await expect.poll(async () => (await panes(page)).length).toBe(2)
    await page.waitForTimeout(500)
}

test('T2067 out of the window for a while and back straight over a document: the drop splits', async () => {
    const { page } = await startWithChat({}, [SESSIONS[0]])
    await beside(page)
    await dragOver(page, tab(page, 's-b'), 0.8, 0.3)
    await page.mouse.move(3_000, 400)
    await page.waitForTimeout(3_500)
    const box = await area(page)
    for (const x of [0.8, 0.79]) await page.mouse.move(box.x + box.width * x, box.y + box.height * 0.8)
    await page.mouse.up()
    await expect.poll(() => panes(page)).toEqual(['s-chat', 'doc:1', 's-b'])
})

test('T2067 an alert opens another pane before the box of a dropped tab comes: the keyboard stays with the one it opened', async () => {
    const { page, written } = await typingInAlpha([])
    // Bravo's box, and what the app does 50 ms after a drop, come later than the alert
    await page.evaluate(() => {
        const style = document.head.appendChild(document.createElement('style'))
        style.textContent = '[data-session-pane="s-b"] .xterm-helper-textarea { visibility: hidden }'
        const set = window.setTimeout.bind(window)
        const kept: Array<() => void> = []
        window.setTimeout = ((callback: () => void, ms?: number) => (ms === 50 ? kept.push(callback) : set(callback, ms))) as typeof window.setTimeout
        ;(window as unknown as { __goOn: () => void }).__goOn = () => {
            window.setTimeout = set as typeof window.setTimeout
            for (const callback of kept) set(callback, 0)
            set(() => style.remove(), 120)
        }
    })
    await dragOver(page, tab(page, 's-b'), 0.8, 0.5)
    await page.mouse.up()
    await expect.poll(() => panes(page)).toEqual(['s-a', 's-b'])
    await ctx!.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('control-api-session', { type: 'focus', workspaceId: 'w-t2067', sessionId: 's-a', byPerson: true }))
    await page.waitForTimeout(300)
    await page.evaluate(() => (window as unknown as { __goOn: () => void }).__goOn())
    await page.waitForTimeout(1_500)
    await page.keyboard.type('here')
    await expect.poll(() => written('s-a')).toContain('here')
    await expect(tab(page, 's-a')).toHaveAttribute('data-active', 'true')
})

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

test('T2067 a pane that closes while the drag is held: the drop goes where the pointer is among those left', async () => {
    const env = ownPlace()
    ctx = await launchAppWithWorkspaces([{ id: 'w-t2067', name: 'Project', path: tempDir(), sessions: SESSIONS.slice(0, 3) }], {
        env, settings: { showHomeWorkspace: false, previewSessionTabs: false, showBots: false, portMonitorEnabled: false, controlApi: { enabled: true, port: 0 } }
    })
    const { app, page } = ctx
    await resizeMainWindow(app, 1440, 900)
    for (const id of ['s-c', 's-b', 's-a']) await row(page, id).click()
    const api = await controlApi(env.CLIMANAGER_HOME)
    await dragOver(page, tab(page, 's-b'), 0.8, 0.5)
    await page.mouse.up()
    await expect.poll(() => panes(page)).toEqual(['s-a', 's-b'])
    await dragOver(page, tab(page, 's-c'), 0.2, 0.8)
    expect(await markedPlace(page)).toEqual([0, 0.5, 1, 0.5])
    // from here on the app hears no dragover: let go before the next one
    await page.evaluate(() => window.addEventListener('dragover', (event) => {
        event.preventDefault()
        event.stopImmediatePropagation()
    }, true))
    expect((await api('DELETE', '/v1/sessions/s-b')).status).toBe(200)
    await expect.poll(() => panes(page)).toEqual([])
    // held still: the mark is the left half now, and the drop goes there
    await expect(mark(page)).toHaveAttribute('data-split-drop-mark', 'place')
    await expect.poll(() => markedPlace(page), { message: 'once the tab row above has its single-view height' }).toEqual([0, 0, 0.5, 1])
    await page.mouse.up()
    await expect.poll(() => panes(page)).toEqual(['s-c', 's-a'])
})

/** A file or text from another app, as the system hands it over, with no time between the events. */
async function dropFromAnotherApp(page: Page, what: { files?: string[]; text?: string }, onto?: Locator): Promise<void> {
    const cdp = await page.context().newCDPSession(page)
    const box = onto ? (await onto.boundingBox())! : await area(page)
    const at = {
        x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2),
        data: { items: what.text ? [{ mimeType: 'text/plain', data: what.text }] : [], files: what.files, dragOperationsMask: 1 }
    }
    for (const type of ['dragEnter', 'dragOver', 'drop'] as const) await cdp.send('Input.dispatchDragEvent', { type, ...at })
}

test('T2067 the dragged session ends and no dragend comes: a file dropped next is the terminal’s or the Chat’s', async () => {
    const { page, env } = await startWithChat({ controlApi: { enabled: true, port: 0 } }, [{ id: 's-c', name: 'Charlie' }])
    const api = await controlApi(env.CLIMANAGER_HOME)
    const file = path.join(tempDir(), 'dropped.txt')
    fs.writeFileSync(file, 'dropped')
    const dropFile = (): Promise<void> => dropFromAnotherApp(page, { files: [file] })
    const loseADrag = async (id: string): Promise<void> => {
        await dragOver(page, tab(page, id), 0.8, 0.5)
        expect((await api('DELETE', `/v1/sessions/${id}`)).status).toBe(200)
        await expect(tab(page, id)).toHaveCount(0)
        // it can no longer be dropped: nothing says it can
        await expect(page.locator('[data-split-drop-zone]')).toHaveCount(0)
        await letGoOutside(page)
    }

    for (const id of ['s-b', 's-c', 's-chat']) await row(page, id).click()
    await waitForBufferText(page, 's-chat', 'Claude Code (mock)', 20_000)
    await page.getByTestId('view-toggle-chat').first().click()
    await loseADrag('s-b')
    await dropFile()
    await expect(page.locator('[data-split-drop-zone]')).toHaveCount(0)
    await expect(page.locator('[data-session-pane="s-chat"]').getByTestId('chat-attachment')).toHaveCount(1)

    await page.getByTestId('view-toggle-terminal').first().click()
    await loseADrag('s-c')
    await dropFile()
    await expect.poll(async () => (await termText(page, 's-chat')).replace(/\s/g, '')).toContain(file.replace(/\s/g, ''))
})

test('T2067 the dragged tab goes away with its session open: it can still be dropped, and let go elsewhere it is over with the first move', async () => {
    const { page, env } = await startWithChat({ previewSessionTabs: true, controlApi: { enabled: true, port: 0 } }, [{ id: 's-a', name: 'Alpha' }])
    const api = await controlApi(env.CLIMANAGER_HOME)
    await row(page, 's-chat').click()
    await waitForBufferText(page, 's-chat', 'Claude Code (mock)', 20_000)
    await page.getByTestId('view-toggle-chat').first().click()
    const holdATabThatGoes = async (id: string): Promise<void> => {
        await row(page, id).click()
        await dragOver(page, tab(page, id), 0.8, 0.5)
        // the session shown next takes the preview tab's place
        expect((await api('POST', '/v1/sessions/s-chat/focus')).status).toBe(200)
        await expect(tab(page, id)).toHaveCount(0)
        await page.waitForTimeout(500)
        await expect(mark(page)).toHaveText('Create split view')
    }
    await holdATabThatGoes('s-b')
    await page.mouse.up()
    await expect.poll(() => panes(page)).toEqual(['s-chat', 's-b'])
    await expect(page.locator('[data-split-drop-zone]')).toHaveCount(0)
    await page.locator('[data-pane-header="s-b"] button').last().click()
    await expect.poll(() => panes(page)).toEqual([])
    // the drag keeps the tab, as one within the row does
    await expect(tab(page, 's-b')).toHaveCount(1)
    await expect(tab(page, 's-b')).not.toHaveAttribute('data-preview')

    // given up with the tab gone, the next press is not for the drop zone
    await holdATabThatGoes('s-a')
    await giveUp(page)
    expect(await page.locator('[data-split-drop-zone]').count()).toBe(0)

    // what was under it (a band that runs out) left the page as well: the browser still sends the dragleave there
    await holdATabThatGoes('s-a')
    expect(await page.evaluate(() => {
        (window as unknown as { __stopRepeating: () => void }).__stopRepeating()
        const zone = (): number => document.querySelectorAll('[data-split-drop-zone]').length
        const over = document.querySelector('[data-split-drop-zone]')!
        const band = over.appendChild(document.createElement('div'))
        const dataTransfer = new DataTransfer()
        dataTransfer.setData('application/x-climanager-session-tab', 's-a')
        band.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer }))
        const shown = zone()
        band.remove()
        band.dispatchEvent(new DragEvent('dragleave', { bubbles: true }))
        return [shown, zone()]
    })).toEqual([1, 0])
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await page.mouse.move(700, 500)

    await holdATabThatGoes('s-a')
    await letGoOutside(page)
    await page.mouse.move(700, 500)
    await expect(page.locator('[data-split-drop-zone]')).toHaveCount(0)
    // back, the tab does not bring the drag with it
    expect((await api('POST', '/v1/sessions/s-a/focus')).status).toBe(200)
    await expect(tab(page, 's-a')).toHaveCount(1)
    expect((await api('POST', '/v1/sessions/s-chat/focus')).status).toBe(200)
    await expect(tab(page, 's-chat')).toHaveCount(1)
    await expect(page.locator('[data-split-drop-zone]')).toHaveCount(0)

    // a file or text from another app needs no move: it is another drag
    await holdATabThatGoes('s-a')
    await letGoOutside(page)
    const box = page.locator('[data-session-pane="s-chat"]').getByTestId('chat-composer')
    await dropFromAnotherApp(page, { text: 'from another app' }, box)
    await expect(box).toHaveValue('from another app')
    await expect(page.locator('[data-split-drop-zone]')).toHaveCount(0)
    expect(await panes(page)).toEqual([])
})

test('T2067 the dragged row leaves the list — a closed folder, a status filter: dropped it splits, given up it is over with the first move or press', async () => {
    const { page, env } = await startWithChat({ showSessionStatus: true, controlApi: { enabled: true, port: 0 } }, [{ id: 's-a', name: 'Alpha' }])
    const api = await controlApi(env.CLIMANAGER_HOME)
    const zone = page.locator('[data-split-drop-zone]')
    for (const id of ['s-chat', 's-b', 's-a']) await row(page, id).click()
    await waitForBufferText(page, 's-chat', 'Claude Code (mock)', 20_000)
    await chooseSidebarView(page, 'list')
    const folder = (await api('POST', '/v1/session-folders', { name: 'Closed' })).json.folder.id as string
    await page.getByTestId(`session-folder-header-${folder}`).click()
    await expect(page.locator(`[data-session-folder-body="${folder}"]`)).toHaveCount(0)
    const holdARowThatGoes = async (heldFor = 500): Promise<void> => {
        expect((await api('POST', '/v1/sessions/s-b/session-folder', { folder: null })).status).toBe(200)
        await dragOver(page, row(page, 's-b'), 0.8, 0.5)
        expect((await api('POST', '/v1/sessions/s-b/session-folder', { folder })).status).toBe(200)
        await expect(row(page, 's-b')).toHaveCount(0)
        await page.waitForTimeout(heldFor)
        await expect(zone).toHaveCount(1)
    }
    const closeBeside = async (id: string): Promise<void> => {
        await page.locator(`[data-pane-header="${id}"] button`).last().click()
        await expect.poll(() => panes(page)).toEqual([])
    }
    await holdARowThatGoes()
    await page.mouse.up()
    await expect.poll(() => panes(page)).toEqual(['s-a', 's-b'])
    await closeBeside('s-b')

    // out of the window for a while: the drop zone is back before the first dragover, which may be the only one before the drop
    await holdARowThatGoes()
    await page.mouse.move(-20, 400)
    await expect(zone).toHaveCount(0)
    await page.waitForTimeout(500)
    const box = await area(page)
    // the pointer comes in with a dragenter, and what is under it says it takes the drop with the dragover after that
    for (const x of [0.2, 0.21]) await page.mouse.move(box.x + box.width * x, box.y + box.height * 0.5)
    await page.mouse.up()
    await expect.poll(() => panes(page)).toEqual(['s-b', 's-a'])
    await closeBeside('s-b')

    await holdARowThatGoes()
    await giveUp(page)
    await page.mouse.move(700, 500)
    await expect(zone).toHaveCount(0)
    expect(await panes(page)).toEqual([])

    // given up over the terminal after a long while, and pressed there at once without a move
    await holdARowThatGoes(3_000)
    await giveUp(page)
    await page.mouse.down()
    await page.mouse.up()
    await page.keyboard.type('at-once-')
    await waitForBufferText(page, 's-a', 'at-once-', 10_000)

    // no dragleave came: pressed 0.2 seconds later
    await holdARowThatGoes(5_000)
    await giveUp(page, { leave: false })
    await page.waitForTimeout(200)
    await page.mouse.down()
    await page.mouse.up()
    await page.keyboard.type('here')
    await waitForBufferText(page, 's-a', 'at-once-here', 10_000)

    // the last dragover 2.69 seconds after the drag began, pressed at 3.1: three seconds are over, and 0.1 since that dragover
    await page.evaluate(() => window.addEventListener('dragstart', () => {
        const w = window as unknown as { __began: number; __stopRepeating: () => void }
        w.__began = performance.now()
        setTimeout(() => w.__stopRepeating(), 2_690)
    }, { capture: true, once: true }))
    const sinceItBegan = (ms: number) => page.waitForFunction((ms) => performance.now() - (window as unknown as { __began: number }).__began >= ms, ms, { polling: 10 })
    await holdARowThatGoes()
    await sinceItBegan(2_700)
    await giveUp(page)
    await sinceItBegan(3_100)
    await page.mouse.down()
    await page.mouse.up()
    await page.keyboard.type('-again')
    await waitForBufferText(page, 's-a', 'here-again', 10_000)

    // the filter for sessions that wait: answered, its row goes while it is dragged (another one waits, or the filter goes)
    await writeToTerminal(page, 's-a', `\x15node ${path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')}\r`)
    await waitForBufferText(page, 's-a', 'Claude Code (mock)', 20_000)
    for (const id of ['s-chat', 's-a']) await writeToTerminal(page, id, 'ASK\r')
    const waiting = page.getByTestId('sidebar-status-summary').locator('[data-status-pill="waiting"]')
    await expect(waiting).toHaveAttribute('data-count', '2', { timeout: 15_000 })
    await waiting.click()
    await page.evaluate(() => { (window as unknown as { __held: Element }).__held = document.querySelector('[data-session-item="s-chat"]')! })
    await dragOver(page, row(page, 's-chat'), 0.8, 0.5)
    await writeToTerminal(page, 's-chat', '\r')
    await expect.poll(() => page.evaluate(() => (window as unknown as { __held: Element }).__held.isConnected), { timeout: 15_000 }).toBe(false)
    await expect(mark(page)).toHaveText('Create split view')
    await page.mouse.up()
    await expect.poll(() => panes(page)).toEqual(['s-a', 's-chat'])
})

test('T2067 in the Tree a session opens under the dragged one, whose row is made anew: dropped it splits', async () => {
    const { page, env } = await startWithChat({ controlApi: { enabled: true, port: 0 } }, [{ id: 's-a', name: 'Alpha' }])
    await controlApi(env.CLIMANAGER_HOME)
    for (const id of ['s-b', 's-a']) await row(page, id).click()
    await chooseSidebarView(page, 'tree')
    await dragOver(page, row(page, 's-b'), 0.8, 0.5)
    await page.evaluate(() => { (window as unknown as { __held: Element }).__held = document.querySelector('[data-session-item="s-b"]')! })
    const { url, token } = JSON.parse(fs.readFileSync(path.join(env.CLIMANAGER_HOME, 'control-api.json'), 'utf8')) as { url: string; token: string }
    const opened = await fetch(`${url}/v1/sessions`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Caller-Session': 's-b' },
        body: JSON.stringify({ path: tempDir(), name: 'Opened by Bravo' })
    })
    expect(opened.ok).toBe(true)
    await expect(page.locator('[data-session-item]', { hasText: 'Opened by Bravo' })).toHaveAttribute('data-tree-depth', '1')
    expect(await page.evaluate(() => (window as unknown as { __held: Element }).__held.isConnected)).toBe(false)
    await page.mouse.up()
    await expect.poll(() => panes(page)).toEqual(['s-a', 's-b'])
})

test('T2067 the window gets narrower while the drag is held: the drop goes under the pointer', async () => {
    const page = await start()
    await dragOver(page, tab(page, 's-b'), 0.8, 0.5)
    await page.mouse.up()
    await expect.poll(() => panes(page)).toEqual(['s-a', 's-b'])
    await dragOver(page, tab(page, 's-c'), 0.45, 0.2)
    expect(await markedPlace(page)).toEqual([0, 0, 0.5, 0.5])
    await page.evaluate(() => window.addEventListener('dragover', (event) => {
        event.preventDefault()
        event.stopImmediatePropagation()
    }, true))
    const before = await area(page)
    await resizeMainWindow(ctx!.app, 1200, 900)
    await expect.poll(async () => (await area(page)).width).toBeLessThan(before.width * 0.85)
    await page.mouse.up()
    await expect.poll(() => panes(page)).toEqual(['s-a', 's-c', 's-b'])
})

test('T2067 a tab’s or a row’s drag carries no file, taken by its picture either', async () => {
    const env = ownPlace()
    const bots = path.join(env.CLIMANAGER_HOME, 'bots')
    const bot = writeBot(bots, 'scout')
    fs.writeFileSync(path.join(bot, 'avatar.png'), Buffer.from(PNG, 'base64'))
    const project = tempDir()
    const seeded = [
        { id: 'w-t2067', name: 'Project', path: project, sessions: [{ id: 's-a', name: 'Alpha' }, { id: 's-logo', name: 'Logo', templateId: 't-logo' }] },
        { id: 'w-bot', name: 'scout', path: bot, sessions: [{ id: 's-bot', name: 'scout', bot: 'scout' }] }
    ]
    ctx = await launchAppWithWorkspaces(seeded, {
        env, settings: { showHomeWorkspace: false, previewSessionTabs: false, portMonitorEnabled: false },
        config: {
            customTemplates: [{ id: 't-logo', name: 'Logo', icon: 'terminal', description: '', command: '', logo: `data:image/png;base64,${PNG}` }],
            workspaces: seeded.map((workspace, index) => ({ ...workspace, createdAt: 1_700_000_000_000 + index, sessions: workspace.sessions.map((session) => ({ type: 'regular', cwd: workspace.path, ...session })) }))
        }
    })
    const { app, page } = ctx
    await resizeMainWindow(app, 1440, 900)
    await chooseSidebarView(page, 'list')
    for (const id of ['s-bot', 's-logo', 's-a']) await row(page, id).click()
    await page.evaluate(() => {
        const seen = ((window as unknown as { __types: string[] }).__types = [] as string[])
        for (const type of ['dragstart', 'dragenter', 'dragover']) window.addEventListener(type, (event) => {
            seen.push(...(event as DragEvent).dataTransfer!.types)
        })
    })
    const sources: Array<[string, Locator]> = [
        ['a row by its name', row(page, 's-a')],
        ['a row by its template’s logo', row(page, 's-logo').locator('img[data-template-logo]')],
        ['a row by the bot’s face', row(page, 's-bot').locator('img[data-bot-face]')],
        ['a tab by its name', tab(page, 's-logo')],
        ['a tab by the bot’s face', tab(page, 's-bot').locator('img[data-bot-face]')]
    ]
    for (const [name, source] of sources) {
        await page.evaluate(() => { (window as unknown as { __types: string[] }).__types.length = 0 })
        await expect(source, name).toBeVisible()
        const from = (await source.boundingBox())!
        const box = await area(page)
        await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
        await page.mouse.down()
        await page.mouse.move(from.x + from.width / 2 + 10, from.y + from.height / 2, { steps: 4 })
        await page.mouse.move(box.x + box.width * 0.8, box.y + box.height / 2, { steps: 8 })
        await expect(page.locator('[data-split-drop-zone]'), name).toHaveCount(1)
        const types = await page.evaluate(() => [...new Set((window as unknown as { __types: string[] }).__types)])
        await page.keyboard.press('Escape')
        await page.mouse.up()
        expect(types.filter((type) => !type.startsWith('application/x-')), name).toEqual([])
        expect(types.length, name).toBeGreaterThan(0)
    }

    // the same reading does see a picture's own drag as a file
    await page.evaluate((png) => {
        (window as unknown as { __types: string[] }).__types.length = 0
        const picture = Object.assign(document.createElement('img'), { id: 't2067-picture', src: `data:image/png;base64,${png}` })
        picture.style.cssText = 'position:fixed;left:600px;top:300px;width:60px;height:60px;z-index:99999'
        document.body.append(picture)
    }, PNG)
    await page.mouse.move(630, 330)
    await page.mouse.down()
    await page.mouse.move(650, 340, { steps: 4 })
    await page.mouse.move(700, 500, { steps: 4 })
    expect(await page.evaluate(() => (window as unknown as { __types: string[] }).__types)).toContain('Files')
    await giveUp(page)
})
