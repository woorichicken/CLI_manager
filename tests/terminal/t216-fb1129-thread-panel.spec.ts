import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, resizeMainWindow, waitForBufferText } from './helpers'

/**
 * T216 — fb-1129 thread panel.
 *
 * 19053ff0: the memo button floats over the top right of the session; with the thread card open it sat on the card's
 * top border. The card's memo button must be inside the card's title row, clear of the border and of the card's close
 * button — wide (card beside the chat) and narrow (card covering the chat). Since fb-1204 7d23416f that button is the
 * thread's own memo (a thread is a session) and the parent's moves left of the card — T296.
 * 2dcbc1c9: right after «Reply in thread» the card said «Idle · No replies yet — write below» while the forked
 * agent was not up. While the child has no conversation it says «Starting the session…».
 *
 * T216_SHOTS=<dir> (+ T216_LABEL) saves captures before the checks.
 * Fails on the code before this change: the button overlaps the border, and the panel shows the empty text at once.
 */

const PARENT = 't216-parent'
const CHILD = 't216-thread'
const PARENT_ID = '00000000-0000-4000-8000-0000000a0216'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const FIXTURES = path.join(__dirname, 'fixtures/transcripts')
const LABEL = process.env.T216_LABEL ?? 'run'
const claudeProjectSlug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')

let result: LaunchResult | null = null
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
})

async function shot(page: Page, name: string): Promise<void> {
    const dir = process.env.T216_SHOTS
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
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t216-'))
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const transcript = path.join(claudeDir, 'projects', claudeProjectSlug(project), `${PARENT_ID}.jsonl`)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.copyFileSync(path.join(FIXTURES, 'claude/tools.jsonl'), transcript)
    const now = Date.now()
    result = await launchAppWithWorkspaces(
        [{
            id: 'w-t216',
            name: 'T216 project',
            path: project,
            sessions: [
                { id: PARENT, name: 'T216 Lead', cliSessionId: PARENT_ID, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript} --work-ms 300` },
                // the forked session whose agent is not up: a plain shell, no conversation linked
                { id: CHILD, name: 'T216 Lead · thread' }
            ]
        }],
        {
            config: { sessionRelations: [{ from: PARENT, to: CHILD, kind: 'opened', at: now - 2000, anchor: { turnTs: replyTs() } }] },
            env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim') }
        }
    )
    await resizeMainWindow(result.app, 1280, 800)
    await waitForBufferText(result.page, PARENT, 'Claude Code (mock)', 30_000)
    return result.page
}

type Box = { x: number; y: number; width: number; height: number }
const intersects = (a: Box, b: Box): boolean => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y

async function openThread(page: Page) {
    await page.getByTestId('view-toggle-chat').click()
    const view = page.locator('[data-testid="chat-view"][data-session-id]:not([data-thread-embedded]):visible')
    await expect(view.locator('[data-testid="chat-turn"][data-role="assistant"]').first()).toBeVisible({ timeout: 15_000 })
    await view.locator(':scope > .chat-main').getByTestId('chat-thread-chip').click()
    const panel = page.getByTestId('chat-thread-panel')
    await expect(panel).toBeVisible()
    return panel
}

test('T216 19053ff0 · 2dcbc1c9: the memo button clears the thread card, and a thread without its agent says it is starting', async () => {
    test.setTimeout(180_000)
    const page = await launch()
    await page.locator(`[data-session-item="${PARENT}"]`).first().click()
    // found by its tooltip, so the same test runs against the code before the change
    const memo = page.locator(`[data-session-id="${PARENT}"] > button[title^="Session Memo"]`).first()
    await expect(memo).toBeVisible()

    // before the card opens the button sits where it always did: top 8px
    const home = (await memo.boundingBox())!
    const area = (await page.locator(`[data-session-id="${PARENT}"]`).first().boundingBox())!
    expect(Math.round(home.y - area.y)).toBe(8)

    const panel = await openThread(page)
    const close = panel.getByTestId('chat-thread-panel-close')

    await shot(page, 't216-0-panel-open')
    // 2dcbc1c9: «starting» while the child has no conversation (before: «No replies yet — write below»)
    await expect.soft(panel.getByTestId('chat-thread-starting')).toContainText('Starting the session')
    await expect.soft(panel.getByTestId('chat-thread-empty')).toHaveCount(0)

    // 19053ff0, wide: inside the card, below its top border, on the title row beside the close button
    // (fb-1204 7d23416f: the card's memo button — the thread's own; before, the parent's sat there)
    const cardMemo = panel.locator('button[title^="Session Memo"]')
    for (const width of [1280, 900]) {
        await resizeMainWindow(result!.app, width, 800)
        await expect(panel).toBeVisible()
        await page.waitForTimeout(500)
        const card = (await panel.boundingBox())!
        const button = (await cardMemo.boundingBox())!
        const closeBox = (await close.boundingBox())!
        await shot(page, `t216-memo-card-${width}`)
        const label = `${width}px: card ${JSON.stringify(card)} memo ${JSON.stringify(button)}`
        // the border line (card.y) must not run through the button
        expect(button.y >= card.y + 1 || button.y + button.height <= card.y, label).toBe(true)
        expect(button.x + button.width <= card.x + card.width, label).toBe(true)
        expect(button.y + button.height <= card.y + card.height, label).toBe(true)
        expect(intersects(button, closeBox), `${label}: not over the close button`).toBe(false)
    }

    // closing the card puts the button back
    await resizeMainWindow(result!.app, 1280, 800)
    await close.click()
    await expect(panel).toBeHidden()
    // the button animates its move (transition-all, 200ms)
    await expect.poll(async () => Math.round((await memo.boundingBox())!.y - area.y), { timeout: 5_000 }).toBe(8)
})
