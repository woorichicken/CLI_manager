import { test, expect, type Locator, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { chooseSidebarView, closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, resizeMainWindow, waitForBufferText } from './helpers'
import { THREAD_BRIEF, withThreadBrief } from '../../src/main/threadBrief'
import { unwrapPastes } from '../../src/main/transcript/claudeTranscript'

/**
 * T309 — a reply thread is a work session (fb-1204 a71d6af7), in the app.
 *
 * chat-mock runs the parent on a seeded transcript (T117's set-up: `--copy-transcript` gives each fork its own
 * file, `--fresh-transcript` records what forks are sent). «Reply in thread» (one click, Whole):
 *  - the new session is stored with role `work` (decision 0015); a role the person sets later stays. The lists leave a
 *    thread out, so its role alone does not bring All sessions' role/tag filter button.
 *  - the first message the thread panel sends reaches the agent with the brief line in front — judged from the
 *    record the mock writes, not the terminal line (the brief makes it two lines); the second goes as written.
 *  - the thread's Chat shows the person's words only, with a small «Work-session note» mark.
 *  - a `/` command sent first goes as written (another thread); the brief goes with the next message.
 *  - Stop on that first message brings the words back to the box without the brief, and its turn leaves the chat.
 *
 * T309_SHOTS=<dir> (+ T309_LABEL) saves 1280 captures before the checks.
 */

const PARENT = 't309-parent'
const CLAUDE_ID = '00000000-0000-4000-8000-00000000f309'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const FIXTURES = path.join(__dirname, 'fixtures/transcripts')
const LABEL = process.env.T309_LABEL ?? 'run'
const claudeProjectSlug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')

let result: LaunchResult | null = null
test.afterEach(async () => {
    if (result) {
        const done = result
        const closed = await Promise.race([closeApp(done).then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 20_000))])
        if (!closed) {
            done.app.process().kill('SIGKILL')
            fs.rmSync(done.userDataDir, { recursive: true, force: true })
        }
    }
    result = null
})

async function shot(page: Page, name: string): Promise<void> {
    const dir = process.env.T309_SHOTS
    if (!dir) return
    fs.mkdirSync(dir, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(dir, `${name}-${LABEL}.png`), clip: { x: 0, y: 0, width: 1280, height: 800 } })
}

interface StoredSession {
    id: string
    name: string
    role?: string
    cliSessionId?: string
}
const readConfig = (): { workspaces: { sessions: StoredSession[] }[] } => JSON.parse(fs.readFileSync(path.join(result!.userDataDir, 'config.json'), 'utf8'))
const forks = (): StoredSession[] => readConfig().workspaces.flatMap((w) => w.sessions).filter((s) => s.name.endsWith(' · thread'))
const terminalLines = (page: Page, id: string): Promise<string> =>
    page.evaluate((sessionId) => window.api.feedbackTerminalContext(sessionId).then((c) => (c.terminal?.recentLines ?? []).join('\n')), id)
/** What the forked mocks were sent, as they recorded it (every fork appends here). */
function freshPrompts(file: string): string[] {
    if (!fs.existsSync(file)) return []
    return fs
        .readFileSync(file, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
        .filter((entry) => entry.type === 'user' && typeof entry.message?.content === 'string')
        .map((entry) => unwrapPastes(entry.message.content))
}

/** Reply in thread again from `reply`: the n-th fork, a work session. */
async function forkAgain(page: Page, reply: Locator, n: number): Promise<StoredSession> {
    const known = new Set(forks().map((s) => s.id))
    await reply.hover()
    await reply.getByTestId('chat-fork').click()
    await expect.poll(() => forks().length, { timeout: 60_000 }).toBe(n)
    const made = forks().find((s) => !known.has(s.id))!
    expect(made.role).toBe('work')
    await expect.poll(() => terminalLines(page, made.id), { timeout: 30_000 }).toContain('ARGS:')
    return made
}

/**
 * The thread's own conversation is linked (its registry id read). The pane's empty state no longer waits for it: it
 * shows once the child's input box is drawn (fb-1220 2025aa5c), which can be before the 10 s registry read.
 */
const linked = (id: string): Promise<void> =>
    expect.poll(() => forks().find((session) => session.id === id)?.cliSessionId ?? null, { timeout: 30_000 }).not.toBeNull()

/** The chip (or its list, once there are several) opens that thread beside the parent. */
async function openThread(page: Page, reply: Locator, panel: Locator, id: string): Promise<void> {
    await reply.getByTestId('chat-thread-chip').click()
    const list = page.getByTestId('chat-thread-list')
    if (await list.isVisible().catch(() => false)) await list.locator(`[data-child-id="${id}"]`).click()
    await expect(panel).toHaveAttribute('data-session-id', id)
    await expect(panel.getByTestId('chat-thread-empty')).toBeVisible({ timeout: 20_000 })
    await linked(id)
}

test('T309 Reply in thread: a work session whose first message carries the brief once', async () => {
    test.setTimeout(240_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t309-'))
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const transcript = path.join(claudeDir, 'projects', claudeProjectSlug(project), `${CLAUDE_ID}.jsonl`)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.copyFileSync(path.join(FIXTURES, 'claude/tools.jsonl'), transcript)
    const fresh = path.join(home, 'fork-records.jsonl')
    result = await launchAppWithWorkspaces(
        [
            {
                id: 'w-t309',
                name: 'T309 project',
                path: project,
                sessions: [{ id: PARENT, name: 'T309 Lead', cliSessionId: CLAUDE_ID, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript} --fresh-transcript ${fresh} --show-args --copy-transcript --restore-on-esc --wrap-box --work-ms 2500` }]
            }
        ],
        { env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim') } }
    )
    const { app, page } = result
    await resizeMainWindow(app, 1280, 800)
    await waitForBufferText(page, PARENT, 'Claude Code (mock)', 20_000)
    await page.getByText('T309 Lead', { exact: true }).first().click()
    await page.getByTestId('view-toggle-chat').click()
    const view = page.locator('[data-testid="chat-view"][data-session-id]:not([data-thread-embedded]):visible')
    const reply = view.locator('[data-testid="chat-turn"][data-role="assistant"]').last()
    await expect(reply).toBeVisible({ timeout: 15_000 })

    // one click: Whole, no first message
    await reply.hover()
    await reply.getByTestId('chat-fork').click()
    await expect(page.getByTestId('chat-fork-notice')).toHaveAttribute('data-state', 'forked', { timeout: 90_000 })
    const [child] = forks()
    expect(child.role, 'a thread opens as a work session').toBe('work')
    await expect.poll(() => terminalLines(page, child.id), { timeout: 30_000 }).toContain('ARGS:')
    expect(freshPrompts(fresh)).toEqual([])
    // the lists leave a thread out: its role alone does not bring All sessions' role/tag filter button (decision 0015)
    await chooseSidebarView(page, 'list')
    await expect(page.getByTestId('all-sessions-label-filter')).toHaveCount(0)
    await chooseSidebarView(page, 'folders')

    const chip = reply.getByTestId('chat-thread-chip')
    await chip.click()
    const panel = page.getByTestId('chat-thread-panel')
    await expect(panel).toHaveAttribute('data-session-id', child.id)
    const childChat = panel.getByTestId('chat-view')
    await expect(panel.getByTestId('chat-thread-empty')).toBeVisible({ timeout: 20_000 })
    await linked(child.id)
    const box = panel.getByPlaceholder('Reply in thread…')

    // the first message: the brief, then the words — once
    await box.fill('Fix only the failing test')
    await box.press('Enter')
    await expect.poll(() => freshPrompts(fresh), { timeout: 20_000 }).toEqual([withThreadBrief('Fix only the failing test')])
    await expect.poll(() => terminalLines(page, child.id), { timeout: 20_000 }).toContain('BRIEF[1]: received')
    await expect.poll(() => terminalLines(page, child.id)).toContain('ANSWER[1]: Fix only the failing test')
    await expect(childChat).toContainText('Echo: Fix only the failing test', { timeout: 15_000 })
    await expect(childChat.getByTestId('chat-working')).toHaveCount(0, { timeout: 15_000 })
    await shot(page, 't309-1-first-message')
    const mine = childChat.locator('[data-testid="chat-turn"][data-role="user"]')
    await expect(mine).toHaveCount(1)
    await expect(mine.getByTestId('chat-user-text')).toHaveText('Fix only the failing test')
    // the person's bubble holds their words (chat-mock's echo answer quotes the whole prompt — an agent's words, not the bubble)
    await expect(mine).not.toContainText(THREAD_BRIEF)
    await expect(mine.getByTestId('chat-thread-brief-mark')).toBeVisible()
    await expect(mine.getByTestId('chat-thread-brief-mark')).toHaveAttribute('title', new RegExp(THREAD_BRIEF.slice(0, 40).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    await expect(childChat.getByTestId('chat-sent-bubble')).toHaveCount(0)

    await box.fill('and the docs too')
    await box.press('Enter')
    await expect.poll(() => freshPrompts(fresh), { timeout: 20_000 }).toEqual([withThreadBrief('Fix only the failing test'), 'and the docs too'])
    await expect.poll(() => terminalLines(page, child.id), { timeout: 20_000 }).toContain('ANSWER[2]: and the docs too')
    expect((await terminalLines(page, child.id)).match(/BRIEF\[/g)).toHaveLength(1)
    await expect(mine).toHaveCount(2, { timeout: 15_000 })
    await expect(mine.nth(1).getByTestId('chat-thread-brief-mark')).toHaveCount(0)

    // a role the person sets later stays
    await page.evaluate((id) => window.api.setSessionLabels(id, { role: 'talk' }), child.id)
    await box.fill('one more')
    await box.press('Enter')
    await expect.poll(() => freshPrompts(fresh).at(-1), { timeout: 20_000 }).toBe('one more')
    expect(forks().find((s) => s.id === child.id)!.role).toBe('talk')

    // a `/` skill sent first goes as written (its echo is a user turn too); the brief goes with the next words
    await panel.getByTestId('chat-thread-panel-close').click()
    const second = await forkAgain(page, reply, 2)
    await openThread(page, reply, panel, second.id)
    const secondBox = panel.getByPlaceholder('Reply in thread…')
    await secondBox.fill('/eli5 the plan')
    await secondBox.press('Enter')
    await expect.poll(() => terminalLines(page, second.id), { timeout: 20_000 }).toContain('ANSWER[1]: /eli5 the plan')
    // the skill's echo reads back as a user turn «/eli5 the plan»: not the person's words to the thread
    await expect(panel.locator('[data-testid="chat-turn"][data-role="user"]')).toHaveCount(1, { timeout: 15_000 })
    await expect(panel.getByTestId('chat-working')).toHaveCount(0, { timeout: 15_000 })
    await secondBox.fill('now the work')
    await secondBox.press('Enter')
    await expect.poll(() => freshPrompts(fresh).at(-1), { timeout: 20_000 }).toBe(withThreadBrief('now the work'))
    await expect.poll(() => terminalLines(page, second.id), { timeout: 20_000 }).toContain('ANSWER[2]: now the work')

    // Stop on a thread's first message: the words come back to the box without the brief, and the turn leaves
    await panel.getByTestId('chat-thread-panel-close').click()
    const third = await forkAgain(page, reply, 3)
    await openThread(page, reply, panel, third.id)
    const thirdBox = panel.getByPlaceholder('Reply in thread…')
    await thirdBox.fill('Stop me')
    await thirdBox.press('Enter')
    await expect(panel.getByTestId('chat-working')).toBeVisible({ timeout: 15_000 })
    await thirdBox.press('Escape')
    await expect(thirdBox).toHaveValue('Stop me', { timeout: 10_000 })
    expect(freshPrompts(fresh)).toContain(withThreadBrief('Stop me'))
    await shot(page, 't309-2-stopped')
    await expect(panel.locator('[data-testid="chat-turn"][data-role="user"]')).toHaveCount(0, { timeout: 10_000 })
    await expect(panel.getByTestId('chat-sent-bubble')).toHaveCount(0)

    // fb-1205b 609a81ef: the chip's «N replies» counts what the panel shows — the stopped prompt and its «stopped»
    // marker are not replies (the old count: 2), and the same words sent again and answered are 2 (the old: 4)
    const repliesOf = (id: string): Promise<number | undefined> =>
        page.evaluate(([parent, child]) => window.api.getChatThreads(parent).then((rows) => rows.find((row) => row.childId === child)?.replies), [PARENT, id])
    await expect.poll(() => repliesOf(third.id), { timeout: 15_000 }).toBe(0)
    await thirdBox.press('Enter')
    await expect.poll(() => terminalLines(page, third.id), { timeout: 20_000 }).toContain('ANSWER[2]: Stop me')
    await expect(panel.locator('[data-testid="chat-turn"][data-role="assistant"]')).toHaveCount(1, { timeout: 15_000 })
    await expect(panel.locator('[data-testid="chat-turn"][data-role="user"]')).toHaveCount(1)
    await expect.poll(() => repliesOf(third.id), { timeout: 15_000 }).toBe(2)
    await shot(page, 't309-3-replies')

    // a thread on screen stays in the lists while it is shown: still no role/tag filter button (PR #289 review)
    await panel.getByTestId('chat-thread-open-session').click()
    await expect.poll(() => page.evaluate((id) => Array.from(document.querySelectorAll('[data-session-id]')).some((el) => el.getAttribute('data-session-id') === id && getComputedStyle(el).visibility === 'visible'), third.id)).toBe(true)
    await chooseSidebarView(page, 'list')
    await expect(page.locator(`[data-session-item="${third.id}"]`)).toHaveCount(1)
    await expect(page.getByTestId('all-sessions-label-filter')).toHaveCount(0)
})
