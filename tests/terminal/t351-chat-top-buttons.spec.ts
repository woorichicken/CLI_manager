import { test, expect, type Locator, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, resizeMainWindow, waitForBufferText } from './helpers'

/**
 * T351 — fb-1205b: what floats over the top of the Chat.
 *
 *  8974e535 (QA): the find (🔍) and memo (📝) buttons over the Chat's top right covered the right end of a person's
 *   bubble (right-aligned) — scrolled to the top, and every time a bubble passed under them; a click on those words hit
 *   the find button. Now no chat words can sit under them: where the conversation's column reaches under the buttons
 *   (a narrow chat), the scrolling area starts below their row; where it does not, nothing changes.
 *  1dcb137a (person): the pinned last message (Settings › Chat «Pin my last message») did not grow with the session —
 *   centred in a box kept 124px from the right for those buttons, even in the panel beside the Map, which has none.
 *   Now it spans the conversation's column: left and right with it, in the main chat and in the panel, as the panel is
 *   dragged wider.
 *
 * T351_SHOTS=<dir> (+ T351_LABEL) saves `<report id8>-<label>.png` before the checks (`before` from the code before
 * this change via CLIMANAGER_TEST_APP_ROOT). Fails on the code before it: a bubble under the find button at
 * 1200×800, and the pinned message 108px short of the column's right in the panel.
 */

const AGENT = '35100000-0000-4000-8000-00000000a351'
const HOME_SESSION = '35100000-0000-4000-8000-00000000b351'
const CONVERSATION = '00000000-0000-4000-8000-0000000a0351'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const LABEL = process.env.T351_LABEL ?? 'run'
const SHOTS = process.env.T351_SHOTS
const claudeProjectSlug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')

let result: LaunchResult | null = null
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
})

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(SHOTS, `${name}-${LABEL}.png`) })
}

/** A Claude record: person's lines long enough to reach the bubble's right, answers long enough to scroll. */
function writeTranscript(file: string, cwd: string): void {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const rows: unknown[] = []
    let parent: string | null = null
    const start = Date.now() - 3_600_000
    const add = (type: 'user' | 'assistant', text: string): void => {
        const uuid = `u-${rows.length}`
        rows.push({ type, uuid, parentUuid: parent, timestamp: new Date(start + rows.length * 10_000).toISOString(), sessionId: CONVERSATION, cwd, message: { role: type, content: type === 'user' ? text : [{ type: 'text', text }] } })
        parent = uuid
    }
    const answer = (n: number, paragraphs: number): string =>
        Array.from({ length: paragraphs }, (_, i) => `Answer ${n}, part ${i + 1}: the guard checks the input before it is used, and the test covers the empty case as well as the long one so nothing slips through.`).join('\n\n')
    for (let n = 1; n <= 6; n++) {
        add('user', `Add a guard to src/a${n}.ts and show me the change with the test that covers it, then run it and show me`)
        add('assistant', answer(n, n === 6 ? 24 : 6))
    }
    fs.writeFileSync(file, rows.map((row) => JSON.stringify(row)).join('\n') + '\n')
}

async function launch(): Promise<Page> {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t351-'))
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const transcript = path.join(claudeDir, 'projects', claudeProjectSlug(project), `${CONVERSATION}.jsonl`)
    writeTranscript(transcript, project)
    result = await launchAppWithWorkspaces(
        [{
            id: 'w-t351',
            name: 'T351 project',
            path: project,
            sessions: [
                { id: HOME_SESSION, name: 'T351 home' },
                { id: AGENT, name: 'T351 agent', cliSessionId: CONVERSATION, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript}` }
            ]
        }],
        {
            settings: { showSessionStatus: false, chat: { pinLastMessage: true } },
            env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim') }
        }
    )
    await resizeMainWindow(result.app, 1200, 800)
    await waitForBufferText(result.page, AGENT, 'Claude Code (mock)', 30_000)
    return result.page
}

type Box = { x: number; y: number; width: number; height: number }
const box = async (locator: Locator): Promise<Box> => (await locator.boundingBox())!
const mainChat = (page: Page) => page.locator(`[data-testid="chat-view"][data-session-id="${AGENT}"]:not([data-thread-embedded]):visible`)
const findButton = (page: Page) => page.locator(`[data-chat-find-open="${AGENT}"]:visible`)

/** The column's text box: the column less its side padding. */
async function columnText(chat: Locator): Promise<{ left: number; right: number }> {
    return chat.locator('.chat-scroll > .chat-column').first().evaluate((element) => {
        const rect = element.getBoundingClientRect()
        const style = getComputedStyle(element)
        return { left: rect.left + parseFloat(style.paddingLeft), right: rect.right - parseFloat(style.paddingRight) }
    })
}

/**
 * Chat words never under the buttons: the scrolling area starts below the buttons' row, or the column's text ends
 * left of the find button. A bubble scrolled up to the buttons is under a click there, or out of sight.
 */
async function expectButtonsClear(page: Page, where: string, shotName?: string): Promise<void> {
    const chat = mainChat(page)
    const find = await box(findButton(page))
    const scroll = await box(chat.getByTestId('chat-scroll'))
    const text = await columnText(chat)
    const detail = `${where}: find ${JSON.stringify(find)} scroll top ${scroll.y} column text right ${text.right}`
    // soft: the run goes on to the captures on the code before this change
    expect.soft(scroll.y >= find.y + find.height - 1 || text.right <= find.x, detail).toBe(true)

    // the QA's screen: a bubble scrolled up to the buttons' row; a click at its first line's right end, under the
    // find button, lands on the bubble — or that line is out of the scrolling area (not shown there at all)
    const bubble = chat.locator('.chat-user-bubble').first()
    await chat.getByTestId('chat-scroll').evaluate((element, buttonMiddle) => {
        const target = element.querySelector('.chat-user-bubble') as HTMLElement
        const range = document.createRange()
        range.selectNodeContents(target)
        const first = range.getClientRects()[0]
        element.scrollTop += first.top + first.height / 2 - buttonMiddle
    }, find.y + find.height / 2)
    await page.waitForTimeout(200)
    if (shotName) await shot(page, shotName)
    const hit = await bubble.evaluate((element, findX) => {
        const range = document.createRange()
        range.selectNodeContents(element)
        const rects = Array.from(range.getClientRects())
        const first = rects[0]
        const line = rects.filter((rect) => Math.abs(rect.top - first.top) < 2)
        const right = Math.max(...line.map((rect) => rect.right))
        const x = Math.min(right - 3, findX)
        const y = first.top + first.height / 2
        const target = document.elementFromPoint(x, y)
        const scroll = element.closest('[data-testid="chat-scroll"]')!.getBoundingClientRect()
        return { inside: Boolean(target && element.contains(target)), hidden: y < scroll.top, what: target?.closest('[data-testid]')?.getAttribute('data-testid') ?? target?.tagName ?? null, x, y }
    }, find.x + find.width / 2)
    expect.soft(hit.inside || hit.hidden, `${where}: the bubble's words under the find button ${JSON.stringify(hit)}`).toBe(true)
}

/** The pinned last message spans the column's text: left and right with it (a scrollbar's width of slack). */
async function expectPinnedOnColumn(chat: Locator, where: string): Promise<void> {
    const pinned = chat.locator('.chat-pinned-last')
    await expect(pinned, where).toBeVisible({ timeout: 10_000 })
    const rect = await box(pinned)
    const text = await columnText(chat)
    const detail = `${where}: pinned ${rect.x}..${rect.x + rect.width} column text ${text.left}..${text.right}`
    expect.soft(Math.abs(rect.x - text.left), detail).toBeLessThanOrEqual(10)
    expect.soft(Math.abs(rect.x + rect.width - text.right), detail).toBeLessThanOrEqual(10)
}

test('T351: the find and memo buttons cover no chat words; the pinned last message spans the column', async () => {
    test.setTimeout(240_000)
    const page = await launch()
    await page.locator(`[data-session-item="${AGENT}"]`).first().click()
    await page.getByTestId('view-toggle-chat').first().click()
    const chat = mainChat(page)
    await expect(chat.locator('.chat-user-bubble').first()).toBeVisible({ timeout: 15_000 })
    await expect(findButton(page)).toBeVisible()

    // 8974e535: the chat scrolled to the top, 1200×800 with the sidebar open (the QA screen)
    await chat.getByTestId('chat-scroll').evaluate((element) => { element.scrollTop = 0 })
    await expectButtonsClear(page, '1200', '8974e535')
    // the pinned message, scrolled to the end (the last prompt above, a long answer under it)
    await chat.getByTestId('chat-scroll').evaluate((element) => { element.scrollTop = element.scrollHeight })
    await expectPinnedOnColumn(chat, 'main 1200')
    for (const width of [900, 1600]) {
        await resizeMainWindow(result!.app, width, 800)
        await page.waitForTimeout(400)
        await expectButtonsClear(page, `${width}`)
        await chat.getByTestId('chat-scroll').evaluate((element) => { element.scrollTop = element.scrollHeight })
        await expectPinnedOnColumn(chat, `main ${width}`)
    }
    // a wide chat whose column clears the buttons keeps its whole height: the scrolling area at the top
    const wide = await box(chat.getByTestId('chat-scroll'))
    const main = await box(chat.locator(':scope > .chat-main'))
    expect.soft(wide.y - main.y, 'wide: no row kept for the buttons').toBeLessThanOrEqual(1)

    // 1dcb137a: the panel beside the Map — no buttons there, the pinned message spans the column; drag it wider
    await resizeMainWindow(result!.app, 1200, 800)
    await page.locator(`[data-session-item="${HOME_SESSION}"]`).first().click()
    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="map"]').click()
    const pill = page.locator(`[data-map-page] [data-map-node="${AGENT}"]`)
    await expect(pill).toBeVisible({ timeout: 15_000 })
    await pill.click()
    const peek = page.locator(`[data-session-peek="${AGENT}"]`)
    const peekChat = peek.getByTestId('chat-view')
    await expect(peekChat.locator('.chat-user-bubble').first()).toBeVisible({ timeout: 15_000 })
    await peekChat.getByTestId('chat-scroll').evaluate((element) => { element.scrollTop = element.scrollHeight })
    await expect(peekChat.locator('.chat-pinned-last')).toBeVisible({ timeout: 10_000 })
    await shot(page, '1dcb137a')
    expect(await peek.locator('[data-chat-find-open]').count(), 'no find button in the panel').toBe(0)
    await expectPinnedOnColumn(peekChat, 'panel')
    const handle = peek.locator('.chat-thread-panel-resize').first()
    const grip = await box(handle)
    const before = (await box(peek)).width
    await page.mouse.move(grip.x + grip.width / 2, grip.y + 200)
    await page.mouse.down()
    await page.mouse.move(grip.x - 160, grip.y + 200, { steps: 8 })
    await page.mouse.up()
    await expect.poll(async () => (await box(peek)).width).toBeGreaterThan(before + 100)
    await peekChat.getByTestId('chat-scroll').evaluate((element) => { element.scrollTop = element.scrollHeight })
    await page.waitForTimeout(300)
    await shot(page, '1dcb137a-wider')
    await expectPinnedOnColumn(peekChat, 'panel dragged wider')
})
