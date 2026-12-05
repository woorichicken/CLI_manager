import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, resizeMainWindow, termText, waitForBufferText } from './helpers'

/**
 * T352 — fb-1205b: an answer named for another agent without its body, and words in it commented on.
 *
 *  952d50ec (person, decision 12-04 «메타데이터만 복사»): beside «Copy for agent» (the metadata and the answer) the
 *   answer's foot has «Copy link» — the metadata alone: the session's name and link, «Answer n of m», its time.
 *   It is the first lines of «Copy for agent», word for word.
 *  20c1c93b (person, experimental «드래그 & 코멘트 → 메타 데이터 + 코멘트 채팅으로»): words dragged in an answer, a
 *   right-click → «Comment in chat»: the message box gets that answer's metadata and the words quoted (`> `), then a
 *   blank line with the caret on it — nothing sent. A draft in the box stays, the block goes after it. Words picked in
 *   the person's own bubble get no such item.
 *
 * T352_SHOTS=<dir> (+ T352_LABEL) saves `<report id8>-<label>.png`. Fails on the code before this change: no
 * «Copy link» button, no «Comment in chat» item.
 */

const AGENT = '35200000-0000-4000-8000-00000000a352'
const CONVERSATION = '00000000-0000-4000-8000-0000000a0352'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const LABEL = process.env.T352_LABEL ?? 'run'
const SHOTS = process.env.T352_SHOTS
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
    add('user', 'Plan the guard for the parser')
    add('assistant', 'The parser needs a guard on empty input.\n\nIt should return early with a clear error before the tokens are read.')
    add('user', 'And the tests?')
    add('assistant', 'Two tests: one for the empty case and one for a very long line.\n\nBoth run in the unit suite.')
    fs.writeFileSync(file, rows.map((row) => JSON.stringify(row)).join('\n') + '\n')
}

/** Picks the words of `text` inside `selector` (the first match) and right-clicks on them. */
async function pickAndRightClick(page: Page, selector: string, text: string): Promise<void> {
    const point = await page.evaluate(({ selector, text }) => {
        const host = document.querySelector(selector)!
        const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT)
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const at = node.textContent!.indexOf(text)
            if (at < 0) continue
            const range = document.createRange()
            range.setStart(node, at)
            range.setEnd(node, at + text.length)
            window.getSelection()!.removeAllRanges()
            window.getSelection()!.addRange(range)
            const rect = range.getBoundingClientRect()
            return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
        }
        throw new Error(`no «${text}» in ${selector}`)
    }, { selector, text })
    await page.mouse.click(point.x, point.y, { button: 'right' })
}

/**
 * Picks from one place to another as a drag would (anchor → focus; anchor after focus is a drag upward) and
 * right-clicks inside the pick, at the anchor's words.
 */
type Edge = { selector: string; text: string; at: 'start' | 'end' }
async function pickFromTo(page: Page, from: Edge, to: Edge): Promise<void> {
    const point = await page.evaluate(({ from, to }) => {
        const find = (edge: { selector: string; text: string; at: 'start' | 'end' }): { node: Text; offset: number; start: number } => {
            const host = document.querySelector(edge.selector)!
            const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT)
            for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                const at = node.textContent!.indexOf(edge.text)
                if (at >= 0) return { node: node as Text, offset: edge.at === 'start' ? at : at + edge.text.length, start: at }
            }
            throw new Error(`no «${edge.text}» in ${edge.selector}`)
        }
        const a = find(from)
        const b = find(to)
        window.getSelection()!.setBaseAndExtent(a.node, a.offset, b.node, b.offset)
        const range = document.createRange()
        range.setStart(a.node, a.start)
        range.setEnd(a.node, a.start + from.text.length)
        const rect = range.getBoundingClientRect()
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
    }, { from, to })
    await page.mouse.click(point.x, point.y, { button: 'right' })
}

test('T352: Copy link copies the answer\'s metadata; Comment in chat quotes picked words under it in the box', async () => {
    test.setTimeout(180_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t352-'))
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const transcript = path.join(claudeDir, 'projects', claudeProjectSlug(project), `${CONVERSATION}.jsonl`)
    writeTranscript(transcript, project)
    result = await launchAppWithWorkspaces(
        [{ id: 'w-t352', name: 'T352 project', path: project, sessions: [{ id: AGENT, name: 'T352 agent', cliSessionId: CONVERSATION, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript}` }] }],
        { settings: { showSessionStatus: false }, env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim') } }
    )
    const { app, page } = result
    await resizeMainWindow(app, 1200, 800)
    await waitForBufferText(page, AGENT, 'Claude Code (mock)', 30_000)
    await page.locator(`[data-session-item="${AGENT}"]`).first().click()
    await page.getByTestId('view-toggle-chat').first().click()
    const chat = page.locator(`[data-testid="chat-view"][data-session-id="${AGENT}"]:visible`)
    const answers = chat.locator('[data-testid="chat-turn"][data-role="assistant"]')
    await expect(answers).toHaveCount(2, { timeout: 15_000 })
    // the message box takes the keyboard a moment after the view opens — that focus would move a selection
    await page.waitForTimeout(1000)

    // 20c1c93b: words picked in the second answer → Comment in chat → the box, not sent
    const box = chat.getByTestId('chat-composer')
    await pickAndRightClick(page, `[data-session-id="${AGENT}"] [data-role="assistant"][data-turn-index="3"]`, 'one for the empty case')
    const menu = page.getByTestId('chat-context-menu')
    await expect(menu).toBeVisible()
    await shot(page, '20c1c93b-menu')
    // one line picked: the path items too, as before
    await expect(menu.getByRole('menuitem')).toHaveText(['Copy', 'Comment in chat', 'Open in Editor', 'Reveal in Finder'])
    await menu.getByTestId('chat-menu-comment').click()
    await expect(menu).toHaveCount(0)
    const value = await box.inputValue()
    const head = /^From "T352 agent" in CLI Manager · climanager:\/\/session\/35200000\nAnswer 2 of 2 · answered [^\n]+\n\n> one for the empty case\n\n$/
    expect(value, value).toMatch(head)
    await expect(box).toBeFocused()
    expect(await box.evaluate((element) => [(element as HTMLTextAreaElement).selectionStart, (element as HTMLTextAreaElement).value.length])).toEqual([value.length, value.length])
    await page.keyboard.type('Make it two lines.')
    await shot(page, '20c1c93b')
    expect(await box.inputValue()).toBe(`${value}Make it two lines.`)
    // nothing was sent
    await page.waitForTimeout(800)
    expect(await termText(page, AGENT)).not.toContain('ANSWER[')

    const saved = await app.evaluate(({ clipboard }) => clipboard.readText())
    try {
        // 952d50ec: Copy link = Copy for agent without the answer
        const first = answers.nth(0)
        await first.hover()
        await shot(page, '952d50ec')
        await first.getByTestId('chat-copy-for-agent').click()
        await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toContain('The parser needs a guard')
        const forAgent = await app.evaluate(({ clipboard }) => clipboard.readText())
        await app.evaluate(({ clipboard }) => clipboard.writeText(''))
        await first.getByTestId('chat-copy-meta').click()
        await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).not.toBe('')
        const meta = await app.evaluate(({ clipboard }) => clipboard.readText())
        expect(forAgent.startsWith(`${meta}\n\n`), `Copy for agent starts with the link: ${JSON.stringify({ meta, forAgent })}`).toBe(true)
        expect(meta).toMatch(/^From "T352 agent" in CLI Manager · climanager:\/\/session\/35200000\nAnswer 1 of 2 · answered \d{4}-\d\d-\d\d \d\d:\d\d \(UTC[+-]\d\d:\d\d\)$/)
        expect(meta).not.toContain('guard')
        expect(await first.getByTestId('chat-copy-meta').getAttribute('title')).toMatch(/^Copy link/)
    } finally {
        await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), saved)
    }

    // a draft in the box stays: the block goes after it
    await box.fill('my draft')
    await pickAndRightClick(page, `[data-session-id="${AGENT}"] [data-role="assistant"][data-turn-index="1"]`, 'return early')
    await page.getByTestId('chat-menu-comment').click()
    const appended = await box.inputValue()
    expect(appended.startsWith('my draft\nFrom "T352 agent"'), appended).toBe(true)
    expect(appended).toContain('Answer 1 of 2')
    expect(appended.endsWith('> return early\n\n')).toBe(true)

    // the person's own bubble: Copy only
    await pickAndRightClick(page, `[data-session-id="${AGENT}"] [data-role="user"][data-turn-index="2"]`, 'the tests')
    await expect(menu).toBeVisible()
    await expect(menu.getByTestId('chat-menu-comment')).toHaveCount(0)
    await page.keyboard.press('Escape')

    // #302 review: the pick's both ends decide, not where the drag began
    const turn = (index: number): string => `[data-session-id="${AGENT}"] [data-turn-index="${index}"]`
    // dragged upward inside the second answer's words: Comment, quoting them
    await box.fill('')
    await pickFromTo(page, { selector: turn(3), text: 'very long line', at: 'end' }, { selector: turn(3), text: 'one for the empty', at: 'start' })
    await expect(menu).toBeVisible()
    await expect(menu.getByTestId('chat-menu-comment')).toHaveCount(1)
    await menu.getByTestId('chat-menu-comment').click()
    expect(await box.inputValue()).toMatch(/Answer 2 of 2[^\n]*\n\n> one for the empty case and one for a very long line\n\n$/)
    // the block made the box taller: empty it so the first answer is back on screen
    await box.fill('')
    await chat.getByTestId('chat-scroll').evaluate((element) => { element.scrollTop = 0 })
    // from the first answer into the second (over the person's question): no Comment — whose words would it quote?
    await pickFromTo(page, { selector: turn(1), text: 'return early', at: 'start' }, { selector: turn(3), text: 'one for the empty', at: 'end' })
    await expect(menu).toBeVisible()
    await expect(menu.getByTestId('chat-menu-comment')).toHaveCount(0)
    await page.keyboard.press('Escape')
    // only the foot's words (the agent's name under the answer): not the answer — no Comment
    await pickAndRightClick(page, `${turn(3)} [data-testid="chat-turn-foot"]`, 'Claude')
    await expect(menu).toBeVisible()
    await expect(menu.getByTestId('chat-menu-comment')).toHaveCount(0)
    await page.keyboard.press('Escape')
    // from the answer's words into its foot: the pick leaves the answer — no Comment
    await pickFromTo(page, { selector: turn(3), text: 'Both run', at: 'start' }, { selector: `${turn(3)} [data-testid="chat-turn-foot"]`, text: 'Claude', at: 'end' })
    await expect(menu).toBeVisible()
    await expect(menu.getByTestId('chat-menu-comment')).toHaveCount(0)
    await page.keyboard.press('Escape')
})
