import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, resizeMainWindow, toggleSidebarView, waitForBufferText } from './helpers'

/**
 * T297 — fb-1204 2a9e1ae0: «cmd + [ 에서 쓰레드에 맞게, 넘거가기가 되어야함».
 *
 * With the sidebar on All sessions › Threads (💬), ⌘] and ⌘[ step through the Threads rows top to bottom (wrapping),
 * opening each the way a click on its row does — the thread as a session, in Chat, its row selected. The sessions the
 * sidebar lists without Threads (a plain worker here) are not stepped onto. With a thread open beside its parent's
 * Chat (the row's quote), the step starts from that thread's row.
 *
 * T297_SHOTS=<dir> (+ T297_LABEL) saves captures before the checks.
 * Fails on the code before this change: the Threads rows are not read, so ⌘] goes to the next session of the
 * workspace (threads are left out of it).
 */

// hex ids: a thread row opens through the same paths as a session link
const PARENT = '29700000-0000-4000-8000-00000000a297'
const CHILD_1 = '29700000-0000-4000-8000-00000000c297'
const CHILD_2 = '29700000-0000-4000-8000-00000000d297'
const CHILD_3 = '29700000-0000-4000-8000-00000000e297'
const WORKER = '29700000-0000-4000-8000-00000000f297'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const FIXTURES = path.join(__dirname, 'fixtures/transcripts')
const LABEL = process.env.T297_LABEL ?? 'run'
const claudeProjectSlug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')

let result: LaunchResult | null = null
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
})

async function shot(page: Page, name: string): Promise<void> {
    const dir = process.env.T297_SHOTS
    if (!dir) return
    fs.mkdirSync(dir, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(dir, `${name}-${LABEL}.png`) })
}

function replyTs(): string {
    const records = fs.readFileSync(path.join(FIXTURES, 'claude/tools.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    return records.find((record) => record.type === 'assistant')!.timestamp
}

async function launch(): Promise<Page> {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t297-'))
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const agent = (id: string): { cliSessionId: string; cliToolName: string; cliCommand: string } => {
        const transcript = path.join(claudeDir, 'projects', claudeProjectSlug(project), `${id}.jsonl`)
        fs.mkdirSync(path.dirname(transcript), { recursive: true })
        fs.copyFileSync(path.join(FIXTURES, 'claude/tools.jsonl'), transcript)
        return { cliSessionId: id, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript} --work-ms 300` }
    }
    const now = Date.now()
    const anchor = { turnTs: replyTs() }
    result = await launchAppWithWorkspaces(
        [{
            id: 'w-t297',
            name: 'T297 project',
            path: project,
            sessions: [
                { id: PARENT, name: 'T297 Lead', ...agent(PARENT) },
                { id: CHILD_1, name: 'T297 Lead · thread', ...agent(CHILD_1) },
                { id: WORKER, name: 'T297 Worker' },
                { id: CHILD_2, name: 'T297 Lead · thread 2', ...agent(CHILD_2) },
                { id: CHILD_3, name: 'T297 Lead · thread 3', ...agent(CHILD_3) }
            ]
        }],
        {
            config: {
                sessionRelations: [
                    { from: PARENT, to: CHILD_1, kind: 'opened', at: now - 3000, anchor },
                    { from: PARENT, to: CHILD_2, kind: 'opened', at: now - 2000, anchor },
                    { from: PARENT, to: CHILD_3, kind: 'opened', at: now - 1000, anchor }
                ]
            },
            env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim') }
        }
    )
    await resizeMainWindow(result.app, 1280, 800)
    for (const id of [PARENT, CHILD_1, CHILD_2, CHILD_3]) await waitForBufferText(result.page, id, 'Claude Code (mock)', 30_000)
    return result.page
}

const rows = (page: Page) => page.getByTestId('sidebar-thread-row')
const rowOrder = (page: Page): Promise<string[]> => rows(page).evaluateAll((elements) => elements.map((el) => el.getAttribute('data-child-id') ?? ''))
const row = (page: Page, id: string) => page.locator(`[data-testid="sidebar-thread-row"][data-child-id="${id}"]`)
const macChat = (page: Page) => page.locator('[data-testid="chat-view"][data-session-id]:not([data-thread-embedded]):visible')
test('T297 2a9e1ae0: ⌘] / ⌘[ step through the Threads list rows', async () => {
    test.setTimeout(240_000)
    const page = await launch()
    await page.locator(`[data-session-item="${PARENT}"]`).first().click()
    await toggleSidebarView(page)
    await page.getByTestId('all-sessions-threads').click()
    await expect(rows(page)).toHaveCount(3, { timeout: 15_000 })
    const order = await rowOrder(page)
    expect(order.slice().sort()).toEqual([CHILD_1, CHILD_2, CHILD_3].sort())
    await shot(page, 't297-0-threads-list')

    // a row opens its thread as a session (T145); the keys go on from there, in the list's order
    await row(page, order[0]).click()
    await expect(macChat(page)).toHaveAttribute('data-session-id', order[0], { timeout: 15_000 })
    // The rows are ordered by last activity, so each step's target is read from the list as it is just before the key.
    // ] ] ] wraps past the bottom, [ [ wraps back past the top; the worker (no thread) is never stepped onto.
    const visited = new Set<string>()
    for (const key of ['Meta+BracketRight', 'Meta+BracketRight', 'Meta+BracketRight', 'Meta+BracketLeft', 'Meta+BracketLeft'] as const) {
        const now = await rowOrder(page)
        const from = now.indexOf((await macChat(page).getAttribute('data-session-id')) ?? '')
        expect(from, 'the thread on screen is a row').toBeGreaterThanOrEqual(0)
        const want = now[(from + (key === 'Meta+BracketRight' ? 1 : -1) + now.length) % now.length]
        await page.keyboard.press(key)
        await expect(macChat(page), `${key} from row ${from}`).toHaveAttribute('data-session-id', want, { timeout: 10_000 })
        await expect(row(page, want)).toHaveAttribute('data-selected', 'true')
        // stepping alone does not re-sort the list (else ⌘] ⌘] would bounce between two rows)
        await page.waitForTimeout(1500)
        expect(await rowOrder(page), `${key}: the order before the step`).toEqual(now)
        visited.add(want)
    }
    expect([...visited].sort()).toEqual([CHILD_1, CHILD_2, CHILD_3].sort())
    await shot(page, 't297-1-stepped')
    await expect(page.getByTestId('all-sessions-threads')).toHaveAttribute('aria-pressed', 'true')

    // a thread beside its parent's Chat (the row's quote): the step starts from that thread's row
    const besideId = (await rowOrder(page))[0]
    await row(page, besideId).getByTestId('sidebar-thread-quote').click()
    const panel = page.getByTestId('chat-thread-panel')
    await expect(panel).toHaveAttribute('data-session-id', besideId, { timeout: 15_000 })
    await expect(macChat(page)).toHaveAttribute('data-session-id', PARENT)
    await expect(row(page, besideId)).toHaveAttribute('aria-current', 'true')
    await shot(page, 't297-2-beside')
    const now = await rowOrder(page)
    const next = now[(now.indexOf(besideId) + 1) % now.length]
    await page.keyboard.press('Meta+BracketRight')
    await expect(macChat(page)).toHaveAttribute('data-session-id', next, { timeout: 10_000 })
    await expect(row(page, next)).toHaveAttribute('data-selected', 'true')
})
