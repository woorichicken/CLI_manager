import { test, expect, type Locator, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, resizeMainWindow, waitForBufferText } from './helpers'

/**
 * T307 — chat-find-btn-1204: «chat 보기 관련하여 메모 버튼 옆에, 버튼 하나 추가해줘».
 *
 * The Chat view gets a find button right left of the session memo's toggle — the Mac's twin of the phone's 🔍
 * (T239). It goes the way ⌘F goes (`sendChatCommand(id, 'find')`):
 *  - Terminal view: no button (the find bar lives over the Chat);
 *  - Chat view: the button sits on the memo toggle's row, just left of it, not over it (1280 · 900);
 *  - a click opens the find bar with the keyboard in its box; with the bar already open, a click brings the
 *    keyboard back to the box (the words stay);
 *  - the open bar covers neither button, and its close button is still the thing under the pointer;
 *  - a thread card open beside the Chat: the parent's memo moves into the Chat (`data-memo-place="main"`) and the
 *    button stays left of it; the card's own chat has no button (⌘F does not reach a card either);
 *  - split view: a pane in Chat has the button, a pane in Terminal has none.
 *
 * T307_SHOTS=<dir> (+ T307_LABEL) saves captures before the checks.
 * Fails on the code before this change: the Chat view has no find button.
 */

const PARENT = '30700000-0000-4000-8000-00000000a307'
const CHILD = '30700000-0000-4000-8000-00000000b307'
const OTHER = '30700000-0000-4000-8000-00000000c307'
const ids: Record<string, string> = {
    [PARENT]: '00000000-0000-4000-8000-0000000a0307',
    [CHILD]: '00000000-0000-4000-8000-0000000b0307',
    [OTHER]: '00000000-0000-4000-8000-0000000c0307'
}
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const FIXTURES = path.join(__dirname, 'fixtures/transcripts')
const LABEL = process.env.T307_LABEL ?? 'run'
const claudeProjectSlug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')

let result: LaunchResult | null = null
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
})

async function shot(page: Page, name: string): Promise<void> {
    const dir = process.env.T307_SHOTS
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
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t307-'))
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const agent = (id: string): { cliSessionId: string; cliToolName: string; cliCommand: string } => {
        const transcript = path.join(claudeDir, 'projects', claudeProjectSlug(project), `${ids[id]}.jsonl`)
        fs.mkdirSync(path.dirname(transcript), { recursive: true })
        fs.copyFileSync(path.join(FIXTURES, 'claude/tools.jsonl'), transcript)
        return { cliSessionId: ids[id], cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript} --work-ms 300` }
    }
    result = await launchAppWithWorkspaces(
        [{
            id: 'w-t307',
            name: 'T307 project',
            path: project,
            sessions: [
                { id: PARENT, name: 'T307 Lead', ...agent(PARENT) },
                { id: CHILD, name: 'T307 Lead · thread', ...agent(CHILD) },
                { id: OTHER, name: 'T307 Other', ...agent(OTHER) }
            ]
        }],
        {
            // tabs pile up, so two sessions can be put side by side from the tab menu
            settings: { previewSessionTabs: false },
            config: { sessionRelations: [{ from: PARENT, to: CHILD, kind: 'opened', at: Date.now() - 2000, anchor: { turnTs: replyTs() } }] },
            env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim') }
        }
    )
    await resizeMainWindow(result.app, 1280, 800)
    for (const id of [PARENT, CHILD, OTHER]) await waitForBufferText(result.page, id, 'Claude Code (mock)', 30_000)
    return result.page
}

type Box = { x: number; y: number; width: number; height: number }
const intersects = (a: Box, b: Box): boolean => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y
const box = async (locator: Locator): Promise<Box> => (await locator.boundingBox())!
const parentChat = (page: Page) => page.locator(`[data-testid="chat-view"][data-session-id="${PARENT}"]:not([data-thread-embedded]):visible`)
const findButton = (page: Page, id: string) => page.locator(`[data-chat-find-open="${id}"]:visible`)
const memoToggle = (page: Page, id: string) => page.locator(`[data-session-memo-toggle="${id}"]:visible`)
const activeTestId = (page: Page): Promise<string | null> => page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute('data-testid') ?? null)

/** Read after the pane has stopped moving: entering split view slides it up ~27px over ~250ms, and two reads taken
 * apart during the slide differed by 1–3px (the 2.34px failure). */
async function settledBox(locator: Locator): Promise<Box> {
    let previous = ''
    await expect.poll(async () => {
        const current = JSON.stringify(await box(locator))
        const settled = current === previous
        previous = current
        return settled
    }, { intervals: [100] }).toBe(true)
    return JSON.parse(previous) as Box
}

/** The button is on the memo toggle's row, just left of it, and not over it. */
async function expectBesideMemo(page: Page, id: string, label: string): Promise<void> {
    await settledBox(memoToggle(page, id))
    const button = await settledBox(findButton(page, id))
    const memo = await settledBox(memoToggle(page, id))
    const where = `${label}: find ${JSON.stringify(button)} memo ${JSON.stringify(memo)}`
    expect(intersects(button, memo), where).toBe(false)
    expect(Math.abs(button.y - memo.y), where).toBeLessThanOrEqual(2)
    expect(button.x + button.width, where).toBeLessThanOrEqual(memo.x)
    expect(memo.x - (button.x + button.width), where).toBeLessThanOrEqual(12)
}

/** The open bar covers neither button, and its close button is what a click there lands on. */
async function expectBarClear(page: Page, id: string, label: string): Promise<void> {
    const bar = await box(page.getByTestId('chat-find').filter({ visible: true }))
    const where = `${label}: bar ${JSON.stringify(bar)}`
    expect(intersects(bar, await box(findButton(page, id))), `${where} over the find button`).toBe(false)
    expect(intersects(bar, await box(memoToggle(page, id))), `${where} over the memo`).toBe(false)
    const close = await box(page.getByTestId('chat-find-close').filter({ visible: true }))
    const hit = await page.evaluate(([x, y]) => (document.elementFromPoint(x, y) as HTMLElement | null)?.closest('[data-testid]')?.getAttribute('data-testid') ?? null, [close.x + close.width / 2, close.y + close.height / 2])
    expect(hit, `${where}: the close button is reachable`).toBe('chat-find-close')
}

test('T307: a find button beside the memo opens the Chat find bar', async () => {
    test.setTimeout(240_000)
    const page = await launch()
    await page.locator(`[data-session-item="${PARENT}"]`).first().click()
    await expect(memoToggle(page, PARENT)).toBeVisible()

    // Terminal view: the memo, no find button
    await shot(page, 't307-0-terminal')
    await expect(page.locator(`[data-chat-find-open="${PARENT}"]`)).toHaveCount(0)

    await page.getByTestId('view-toggle-chat').first().click()
    await expect(parentChat(page).locator('[data-testid="chat-turn"][data-role="assistant"]').first()).toBeVisible({ timeout: 15_000 })
    await expect(findButton(page, PARENT)).toBeVisible({ timeout: 5000 })
    await shot(page, 't307-1-chat-1280')
    expect(await findButton(page, PARENT).getAttribute('title')).toMatch(/^Find in Chat \(⌘F\)/)
    for (const width of [1280, 900]) {
        await resizeMainWindow(result!.app, width, 800)
        await page.waitForTimeout(400)
        await expectBesideMemo(page, PARENT, `${width}px`)
    }

    // a click opens the bar, keyboard in its box
    await findButton(page, PARENT).click()
    await expect(page.getByTestId('chat-find').filter({ visible: true })).toBeVisible()
    await expect.poll(() => activeTestId(page)).toBe('chat-find-input')
    await page.keyboard.type('mock')
    await shot(page, 't307-2-bar-900')
    await expectBarClear(page, PARENT, '900px')
    await resizeMainWindow(result!.app, 1280, 800)
    await page.waitForTimeout(400)
    await expectBarClear(page, PARENT, '1280px')

    // the bar already open: a click gives the keyboard back to its box, the words stay
    await parentChat(page).getByTestId('chat-composer').click()
    await expect.poll(() => activeTestId(page)).not.toBe('chat-find-input')
    await findButton(page, PARENT).click()
    await expect.poll(() => activeTestId(page)).toBe('chat-find-input')
    await expect(page.getByTestId('chat-find-input').filter({ visible: true })).toHaveValue('mock')
    await page.getByTestId('chat-find-close').filter({ visible: true }).click()
    await expect(page.getByTestId('chat-find').filter({ visible: true })).toHaveCount(0)

    // a thread card beside the Chat: the parent's memo moves into the Chat, the button stays beside it
    await parentChat(page).locator(':scope > .chat-main').getByTestId('chat-thread-chip').click()
    const panel = page.getByTestId('chat-thread-panel')
    await expect(panel.getByTestId('chat-composer')).toBeVisible({ timeout: 15_000 })
    await expect(memoToggle(page, PARENT)).toHaveAttribute('data-memo-place', 'main')
    await shot(page, 't307-3-card-1280')
    await expectBesideMemo(page, PARENT, 'card open 1280px')
    await expect(panel.locator('[data-chat-find-open]')).toHaveCount(0)
    await findButton(page, PARENT).click()
    await expect(parentChat(page).locator(':scope > .chat-main').getByTestId('chat-find')).toBeVisible()
    await expect(panel.getByTestId('chat-find')).toHaveCount(0)
    await expect.poll(() => activeTestId(page)).toBe('chat-find-input')
    await expectBarClear(page, PARENT, 'card open 1280px')
    await page.getByTestId('chat-find-close').filter({ visible: true }).click()
    await panel.getByTestId('chat-thread-panel-close').click()
    await expect(panel).toHaveCount(0)

    // split view: the pane in Chat has the button, the pane in Terminal has none
    await page.locator(`[data-session-item="${OTHER}"]`).first().click()
    await expect(memoToggle(page, OTHER)).toBeVisible()
    await page.locator(`[data-session-tab="${PARENT}"]`).click()
    await page.locator(`[data-session-tab="${OTHER}"]`).click({ button: 'right' })
    await page.locator('[data-tab-menu-item="side-by-side"]').click()
    await expect(memoToggle(page, PARENT)).toBeVisible()
    await expect(memoToggle(page, OTHER)).toBeVisible()
    await shot(page, 't307-4-split-1280')
    await expectBesideMemo(page, PARENT, 'split 1280px')
    await expect(findButton(page, OTHER)).toHaveCount(0)
})
