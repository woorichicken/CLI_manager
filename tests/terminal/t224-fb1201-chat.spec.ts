import { test, expect, type Locator, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { paintFindMatches } from '../../src/renderer/src/components/ChatView/ChatFind'
import { chooseSidebarView, closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, resizeMainWindow, waitForBufferText } from './helpers'

/**
 * T224 — fb-1201, the Chat view.
 *
 *  - 23e5f21f: with «Mine» on, a press on one of the person's messages turns Mine off and shows that message in the
 *    whole conversation, lit a moment; a press that ends a text selection does not.
 *  - ffe11819: ⌘↓ goes to the latest message, ⌘↑ to the first one shown — from the empty message box too; with words
 *    after the caret the key stays the box's. The ↓ button says its key.
 *  - 69b80649: ⌘F opens «Find in this chat»: matches counted, Enter steps, painted with the Custom Highlight API,
 *    «shown turns» while earlier turns are not loaded; Esc closes and gives the message box the keyboard.
 *  - 9f8c6615: in the sidebar's Threads list, the row's quote opens the parent's Chat with the thread beside it,
 *    scrolled to the reply the thread hangs from — loaded first when it is older than the turns shown.
 *
 * The parent's conversation is 110 question/answer pairs (220 turns — more than the 200 a Chat first loads); the
 * thread hangs from the 3rd answer. T224_SHOTS=<dir> (+ T224_LABEL) saves captures before the checks.
 */

const PARENT = 't224-parent'
const CHILD = 't224-child'
const PARENT_ID = '00000000-0000-4000-8000-0000000a0224'
const CHILD_ID = '00000000-0000-4000-8000-0000000b0224'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const LABEL = process.env.T224_LABEL ?? 'after'
const PAIRS = 110
const ANCHOR_PAIR = 3
const claudeProjectSlug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')
const question = (n: number): string => `Question number ${n}, please.`
const answer = (n: number): string =>
    `Answer ${n}: ${n === 100 || n === 105 ? 'the needle is here. ' : ''}${Array.from({ length: 4 }, (_, line) => `Line ${line + 1} of answer ${n}.`).join('\n\n')}`

/** A Claude record of `PAIRS` question/answer pairs; returns the anchored answer's timestamp. */
function writeTranscript(file: string): string {
    const entries: unknown[] = []
    let n = 0
    let records = 0
    const ts = (): string => new Date(Date.UTC(2026, 11, 1, 1, 0, 0) + n++ * 1000).toISOString()
    const uuid = (): string => `00000000-0000-4000-8000-${String(records++).padStart(12, '0')}`
    let anchorTs = ''
    for (let pair = 1; pair <= PAIRS; pair++) {
        entries.push({ type: 'user', uuid: uuid(), timestamp: ts(), message: { role: 'user', content: question(pair) } })
        const at = ts()
        if (pair === ANCHOR_PAIR) anchorTs = at
        entries.push({ type: 'assistant', uuid: uuid(), timestamp: at, message: { role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: answer(pair) }] } })
    }
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n')
    return anchorTs
}

async function shot(page: Page, name: string): Promise<void> {
    const dir = process.env.T224_SHOTS
    if (!dir) return
    fs.mkdirSync(dir, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(dir, `${name}-${LABEL}.png`) })
}

let result: LaunchResult | null = null
// fb-1201 r3: two Chats side by side, each with its find bar — they share the page's two highlight names
test('T224 unit: find bars paint together; one closing keeps the other\'s matches lit', () => {
    const g = globalThis as unknown as { CSS?: unknown; Highlight?: unknown }
    const saved = { CSS: g.CSS, Highlight: g.Highlight }
    const registry = new Map<string, { ranges: unknown[] }>()
    g.CSS = { highlights: registry }
    g.Highlight = class { ranges: unknown[]; constructor(...ranges: unknown[]) { this.ranges = ranges } }
    try {
        const left = Symbol('left'), right = Symbol('right')
        const [a1, a2, b1] = [{ id: 'a1' }, { id: 'a2' }, { id: 'b1' }] as unknown as Range[]
        paintFindMatches(left, [a1, a2], a1)
        paintFindMatches(right, [b1], b1)
        expect(registry.get('chat-find')?.ranges).toEqual([a1, a2, b1])
        expect(registry.get('chat-find-current')?.ranges).toEqual([a1, b1])
        // the left bar types words with no match: the right one stays lit
        paintFindMatches(left, [], null)
        expect(registry.get('chat-find')?.ranges).toEqual([b1])
        expect(registry.get('chat-find-current')?.ranges).toEqual([b1])
        // the right bar closes: the left one's are back alone
        paintFindMatches(left, [a2], a2)
        paintFindMatches(right, null)
        expect(registry.get('chat-find')?.ranges).toEqual([a2])
        paintFindMatches(left, null)
        expect(registry.has('chat-find')).toBe(false)
        expect(registry.has('chat-find-current')).toBe(false)
    } finally {
        g.CSS = saved.CSS
        g.Highlight = saved.Highlight
    }
})

test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
})

async function launch(): Promise<LaunchResult> {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t224-'))
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const parentFile = path.join(claudeDir, 'projects', claudeProjectSlug(project), `${PARENT_ID}.jsonl`)
    const childFile = path.join(claudeDir, 'projects', claudeProjectSlug(project), `${CHILD_ID}.jsonl`)
    const anchorTs = writeTranscript(parentFile)
    fs.copyFileSync(path.join(__dirname, 'fixtures/transcripts/claude/tools.jsonl'), childFile)
    result = await launchAppWithWorkspaces(
        [{ id: 'w-t224', name: 'T224 project', path: project, sessions: [
            { id: PARENT, name: 'T224 Lead', cliSessionId: PARENT_ID, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${parentFile} --work-ms 300` },
            { id: CHILD, name: 'T224 Lead · thread', cliSessionId: CHILD_ID, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${childFile} --work-ms 300` }
        ] }],
        {
            config: { sessionRelations: [{ from: PARENT, to: CHILD, kind: 'opened', at: Date.now() - 1000, anchor: { turnTs: anchorTs } }] },
            env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim') }
        }
    )
    await resizeMainWindow(result.app, 1280, 800)
    await waitForBufferText(result.page, PARENT, 'Claude Code (mock)', 20_000)
    return result
}

const macChat = (page: Page): Locator => page.locator('[data-testid="chat-view"][data-session-id]:not([data-thread-embedded]):visible')

async function openParentChat(page: Page): Promise<Locator> {
    await page.getByText('T224 Lead', { exact: true }).first().click()
    await page.getByTestId('view-toggle-chat').click()
    const chat = macChat(page)
    await expect(chat.locator('[data-testid="chat-turn"][data-role="assistant"]').last()).toContainText(`Answer ${PAIRS}`, { timeout: 15_000 })
    return chat
}

/** The turn's box lies inside the chat's scroll box. */
async function inView(scroll: Locator, turn: Locator): Promise<boolean> {
    const [box, view] = await Promise.all([turn.boundingBox(), scroll.boundingBox()])
    return Boolean(box && view && box.y >= view.y - 1 && box.y < view.y + view.height)
}

test('T224 23e5f21f · ffe11819 · 69b80649: Mine to a message, ⌘↓ ⌘↑, ⌘F find', async () => {
    test.setTimeout(180_000)
    const { page } = await launch()
    const chat = await openParentChat(page)
    const scroll = chat.getByTestId('chat-scroll')
    const box = chat.locator('textarea').first()
    const atBottom = (): Promise<boolean> => scroll.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight < 4)
    const atTop = (): Promise<boolean> => scroll.evaluate((el) => el.scrollTop < 2)

    // --- ffe11819: ⌘↑ / ⌘↓ from the empty message box --------------------------------------------------------
    await box.click()
    await expect.poll(atBottom).toBe(true)
    await page.keyboard.press('Meta+ArrowUp')
    await expect.poll(atTop, '⌘↑ goes to the first turn shown').toBe(true)
    await expect(chat.getByTestId('chat-jump')).toBeVisible()
    await shot(page, 't224-1-jump-button')
    await expect(chat.getByTestId('chat-jump')).toHaveAttribute('title', 'Jump to the latest message (⌘↓)')
    await expect(box).toBeFocused()
    await page.keyboard.press('Meta+ArrowDown')
    await expect.poll(atBottom, '⌘↓ goes to the latest message').toBe(true)
    // words after the caret: ⌘↓ is the box's (its caret to the end), the chat stays
    await page.keyboard.press('Meta+ArrowUp')
    await expect.poll(atTop).toBe(true)
    await box.fill('draft words')
    await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(0, 0))
    await page.keyboard.press('Meta+ArrowDown')
    await page.waitForTimeout(300)
    expect(await atTop(), 'the box kept ⌘↓ for its caret').toBe(true)
    expect(await box.evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBe('draft words'.length)
    await box.fill('')

    // --- 69b80649: ⌘F finds in the chat -----------------------------------------------------------------------
    await page.keyboard.press('Meta+f')
    const find = chat.getByTestId('chat-find')
    await expect(find).toBeVisible()
    await expect(chat.getByTestId('chat-find-input')).toBeFocused()
    await page.keyboard.type('needle')
    await expect(chat.getByTestId('chat-find-count')).toHaveText('1 / 2')
    // 220 turns, 200 shown: the bar says it searched what is on screen
    await expect(chat.getByTestId('chat-find-partial')).toBeVisible()
    expect(await page.evaluate(() => (CSS as unknown as { highlights: Map<string, { size: number }> }).highlights.get('chat-find')?.size)).toBe(2)
    const needleTurn = chat.locator('[data-testid="chat-turn"]').filter({ hasText: 'Answer 100: the needle' })
    expect(await inView(scroll, needleTurn), 'the first match is scrolled to').toBe(true)
    await shot(page, 't224-2-find')
    await page.keyboard.press('Enter')
    await expect(chat.getByTestId('chat-find-count')).toHaveText('2 / 2')
    await page.keyboard.press('Shift+Enter')
    await expect(chat.getByTestId('chat-find-count')).toHaveText('1 / 2')
    // ⌘↓ in the bar is the Chat's (to the latest message), not a step to the next match (fb-1201 r3)
    await page.keyboard.press('Meta+ArrowDown')
    await page.waitForTimeout(300)
    await expect(chat.getByTestId('chat-find-count')).toHaveText('1 / 2')
    // the bar open while the agent writes new turns: the person scrolled away, the matches are read again, the view stays
    await scroll.evaluate((el) => { el.scrollTop = 0; el.dispatchEvent(new Event('scroll')) })
    await page.evaluate((id) => window.api.writeTerminal(id, 'fresh words from the terminal\r'), PARENT)
    await expect(chat.locator('[data-testid="chat-turn"][data-role="user"]').filter({ hasText: 'fresh words from the terminal' })).toHaveCount(1, { timeout: 15_000 })
    await page.waitForTimeout(600)
    expect(await scroll.evaluate((el) => el.scrollTop), 'new turns do not pull the chat back to the match').toBeLessThan(50)
    await expect(chat.getByTestId('chat-find-count')).toHaveText('1 / 2')
    await chat.getByTestId('chat-find-input').fill('zzqx')
    await expect(chat.getByTestId('chat-find-count')).toHaveText('No match')
    // no match is not a scroll left waiting: a later turn that has the words does not pull the chat to it (fb-1201 r3)
    await scroll.evaluate((el) => { el.scrollTop = 0; el.dispatchEvent(new Event('scroll')) })
    await page.evaluate((id) => window.api.writeTerminal(id, 'zzqx arrives later\r'), PARENT)
    await expect(chat.locator('[data-testid="chat-turn"][data-role="user"]').filter({ hasText: 'zzqx arrives later' })).toHaveCount(1, { timeout: 15_000 })
    await expect(chat.getByTestId('chat-find-count')).not.toHaveText('No match')
    await page.waitForTimeout(600)
    expect(await scroll.evaluate((el) => el.scrollTop), 'a match that came later does not pull the chat').toBeLessThan(50)
    await page.keyboard.press('Escape')
    await expect(find).toHaveCount(0)
    await expect(box).toBeFocused()
    // ⌘F from another text field (the sidebar's search) is that field's: no find bar (fb-1201 r3)
    await page.keyboard.press('Meta+Shift+KeyS')
    const sidebarSearch = page.locator('input[placeholder*="Search"]:focus')
    await expect(sidebarSearch).toHaveCount(1)
    await page.keyboard.press('Meta+f')
    await page.waitForTimeout(300)
    await expect(find).toHaveCount(0)
    await page.keyboard.press('Escape')
    await box.click()
    expect(await page.evaluate(() => (CSS as unknown as { highlights: Map<string, unknown> }).highlights.has('chat-find'))).toBe(false)

    // --- 23e5f21f: Mine → a message → the whole conversation, there ------------------------------------------
    const toggle = chat.getByTestId('chat-only-mine')
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
    const mine = chat.locator('[data-testid="chat-turn"][data-role="user"]').filter({ hasText: question(40) })
    await mine.scrollIntoViewIfNeeded()
    // a drag that selects words in it is not a press to go there
    const bubble = mine.locator('.chat-user-bubble').first()
    const bubbleBox = (await bubble.boundingBox())!
    await page.mouse.move(bubbleBox.x + 8, bubbleBox.y + bubbleBox.height / 2)
    await page.mouse.down()
    await page.mouse.move(bubbleBox.x + bubbleBox.width - 8, bubbleBox.y + bubbleBox.height / 2, { steps: 6 })
    await page.mouse.up()
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
    await page.evaluate(() => window.getSelection()?.removeAllRanges())
    await shot(page, 't224-3-mine')
    await bubble.click()
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await expect(chat.locator('[data-testid="chat-turn"][data-role="assistant"]')).not.toHaveCount(0)
    const there = chat.locator('[data-testid="chat-turn"][data-role="user"]').filter({ hasText: question(40) })
    await expect(there).toHaveClass(/chat-turn-found/)
    expect(await inView(scroll, there), 'the message is on screen in the whole conversation').toBe(true)
    // its answer is right under it: the whole conversation, not Mine
    await expect(chat.locator('[data-testid="chat-turn"][data-role="assistant"]').filter({ hasText: 'Answer 40:' })).toBeVisible()
    await shot(page, 't224-4-mine-there')
})

test('T224 9f8c6615: a Threads row\'s quote opens the parent at the reply the thread hangs from', async () => {
    test.setTimeout(180_000)
    const { page } = await launch()
    await waitForBufferText(page, CHILD, 'Claude Code (mock)', 20_000)
    await chooseSidebarView(page, 'list')
    await page.getByTestId('all-sessions-threads').click()
    const row = page.locator(`[data-testid="sidebar-thread-row"][data-child-id="${CHILD}"]`)
    await expect(row).toBeVisible({ timeout: 15_000 })
    const quote = row.getByTestId('sidebar-thread-quote')
    await expect(quote).toContainText('Answer 3:', { timeout: 15_000 })
    await shot(page, 't224-5-threads')
    await quote.click()
    const chat = macChat(page)
    await expect(chat).toHaveAttribute('data-session-id', PARENT)
    await expect(page.getByTestId('chat-thread-panel')).toBeVisible()
    // the 3rd answer is older than the 200 turns a Chat loads first: it is loaded, then shown and lit
    const reply = chat.locator('[data-testid="chat-turn"][data-role="assistant"]').filter({ hasText: 'Answer 3:' })
    await expect(reply).toHaveClass(/chat-turn-found/, { timeout: 15_000 })
    expect(await inView(chat.getByTestId('chat-scroll').first(), reply), 'the reply is on screen').toBe(true)
    await expect(reply.getByTestId('chat-thread-chip')).toBeVisible()
    await shot(page, 't224-6-thread-reply')
    // again, the panel still open on that thread: the parent is taken back to the reply now, not on a later refresh
    await page.waitForTimeout(1800)
    await expect(reply).not.toHaveClass(/chat-turn-found/)
    const parentScroll = chat.getByTestId('chat-scroll').first()
    await parentScroll.evaluate((el) => { el.scrollTop = el.scrollHeight; el.dispatchEvent(new Event('scroll')) })
    expect(await inView(parentScroll, reply)).toBe(false)
    await quote.click()
    await expect(reply).toHaveClass(/chat-turn-found/, { timeout: 3000 })
    expect(await inView(parentScroll, reply), 'the second press shows the reply again').toBe(true)
    // the row itself still opens the thread as a session (8a858cc3)
    await row.click({ position: { x: 20, y: 10 } })
    await expect(macChat(page)).toHaveAttribute('data-session-id', CHILD)
})
