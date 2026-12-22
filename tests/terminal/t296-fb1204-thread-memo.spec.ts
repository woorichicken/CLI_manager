import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, resizeMainWindow, waitForBufferText } from './helpers'

/**
 * T296 — fb-1204 7d23416f: «쓰레드 열면 해당 메모는 왼쪽으로 가고 새로운 메모공간 있어야함 (세션이기 때문에)».
 *
 * A thread is a session of its own, so with its card open beside the parent's Chat:
 *  - the parent's memo moves into the Chat on the left of the card (`data-memo-place="main"`), its pad too;
 *  - the card has the thread's own memo button in its title row (clear of the border and of the close button),
 *    and what is typed there is the thread's memo (config.json), not the parent's;
 *  - ⌘J with the keyboard in the card opens and closes the thread's memo; Escape in it closes the memo, not the card,
 *    and gives the keyboard back to the card's chat box;
 *  - under 760px (the card covers the Chat) the parent's memo is not drawn over the card;
 *  - opened as a session, the thread's own memo shows what was typed in the card (one pad per session);
 *  - closing the card puts the parent's memo back at the top of the session (8px).
 *
 * T296_SHOTS=<dir> (+ T296_LABEL) saves captures before the checks.
 * Fails on the code before this change: the card has no memo of its own (the parent's sits in its title row).
 */

// hex ids: «Open as session» goes through a climanager://session/<id> link, which takes hex refs
const PARENT = '29600000-0000-4000-8000-00000000a296'
const CHILD = '29600000-0000-4000-8000-00000000b296'
const ids: Record<string, string> = {
    [PARENT]: '00000000-0000-4000-8000-0000000a0296',
    [CHILD]: '00000000-0000-4000-8000-0000000b0296'
}
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const FIXTURES = path.join(__dirname, 'fixtures/transcripts')
const LABEL = process.env.T296_LABEL ?? 'run'
const claudeProjectSlug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')

let result: LaunchResult | null = null
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
})

async function shot(page: Page, name: string): Promise<void> {
    const dir = process.env.T296_SHOTS
    if (!dir) return
    fs.mkdirSync(dir, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(dir, `${name}-${LABEL}.png`) })
}

function replyTs(): string {
    const records = fs.readFileSync(path.join(FIXTURES, 'claude/tools.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    return records.find((record) => record.type === 'assistant')!.timestamp
}

type StoredSession = { id: string; memo?: string; memoPages?: string[] }
function storedMemo(userDataDir: string, sessionId: string): string {
    const config = JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8'))
    for (const workspace of config.workspaces) {
        const found = workspace.sessions.find((session: StoredSession) => session.id === sessionId)
        if (found) return found.memo ?? ''
    }
    return ''
}

async function launch(settings: Record<string, unknown> = {}): Promise<Page> {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t296-'))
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
            id: 'w-t296',
            name: 'T296 project',
            path: project,
            sessions: [
                { id: PARENT, name: 'T296 Lead', ...agent(PARENT) },
                { id: CHILD, name: 'T296 Lead · thread', ...agent(CHILD) }
            ]
        }],
        {
            settings,
            config: { sessionRelations: [{ from: PARENT, to: CHILD, kind: 'opened', at: Date.now() - 2000, anchor: { turnTs: replyTs() } }] },
            env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim') }
        }
    )
    await resizeMainWindow(result.app, 1280, 800)
    for (const id of [PARENT, CHILD]) await waitForBufferText(result.page, id, 'Claude Code (mock)', 30_000)
    return result.page
}

type Box = { x: number; y: number; width: number; height: number }
const intersects = (a: Box, b: Box): boolean => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y
const parentChat = (page: Page) => page.locator('[data-testid="chat-view"][data-session-id]:not([data-thread-embedded]):visible')
const focusedTestId = (page: Page): Promise<string | null> => page.evaluate(() => {
    const active = document.activeElement as HTMLElement | null
    return active ? `${active.closest('[data-testid="chat-thread-panel"]') ? 'card:' : ''}${active.getAttribute('data-testid') ?? active.tagName}` : null
})

test('T296 7d23416f: a thread card has its own memo, and the parent memo moves left of the card', async () => {
    test.setTimeout(240_000)
    const page = await launch()
    const userDataDir = result!.userDataDir
    await page.locator(`[data-session-item="${PARENT}"]`).first().click()
    const parentToggle = page.locator(`[data-session-memo-toggle="${PARENT}"]`)
    const childToggle = page.locator(`[data-session-memo-toggle="${CHILD}"]`)
    await expect(parentToggle).toBeVisible()
    const area = (await page.locator(`[data-session-id="${PARENT}"]`).first().boundingBox())!

    await page.getByTestId('view-toggle-chat').click()
    await expect(parentChat(page).locator('[data-testid="chat-turn"][data-role="assistant"]').first()).toBeVisible({ timeout: 15_000 })
    await parentChat(page).locator(':scope > .chat-main').getByTestId('chat-thread-chip').click()
    const panel = page.getByTestId('chat-thread-panel')
    await expect(panel).toBeVisible()
    await expect(panel.getByTestId('chat-composer')).toBeVisible({ timeout: 15_000 })
    await shot(page, 't296-0-card-open-1280')

    // the card's own memo: inside its title row; the parent's: in the Chat, left of the card
    await expect(panel.locator(`[data-session-memo-toggle="${CHILD}"]`)).toBeVisible({ timeout: 5000 })
    await expect(childToggle).toHaveAttribute('data-memo-place', 'thread')
    await expect(parentChat(page).locator(':scope > .chat-main > [data-session-memo-toggle]')).toHaveAttribute('data-session-memo-toggle', PARENT)
    await expect(parentToggle).toHaveAttribute('data-memo-place', 'main')
    for (const width of [1280, 1100, 900]) {
        await resizeMainWindow(result!.app, width, 800)
        await page.waitForTimeout(500)
        await shot(page, `t296-memo-card-${width}`)
        const card = (await panel.boundingBox())!
        const mine = (await childToggle.boundingBox())!
        const close = (await panel.getByTestId('chat-thread-panel-close').boundingBox())!
        const chatWidth = (await parentChat(page).boundingBox())!.width
        const label = `${width}px (chat ${chatWidth}): card ${JSON.stringify(card)} thread memo ${JSON.stringify(mine)}`
        expect(mine.y >= card.y + 1, label).toBe(true)
        expect(mine.x >= card.x && mine.x + mine.width <= card.x + card.width, label).toBe(true)
        expect(intersects(mine, close), `${label}: not over the close button`).toBe(false)
        if (chatWidth < 760) {
            // the card covers the Chat: the parent's memo is not drawn over it
            await expect(parentToggle, label).toBeHidden()
            continue
        }
        const parent = (await parentToggle.boundingBox())!
        const main = (await parentChat(page).locator(':scope > .chat-main').boundingBox())!
        expect(parent.x + parent.width <= card.x, `${label}: the parent's memo ${JSON.stringify(parent)} is left of the card`).toBe(true)
        expect(parent.x >= main.x && Math.round(parent.y - main.y) === 8, label).toBe(true)
    }
    await resizeMainWindow(result!.app, 1280, 800)
    await page.waitForTimeout(400)

    // what is typed in the card's memo is the thread's
    await childToggle.click()
    const childPad = page.locator(`[data-session-memo-panel="${CHILD}"]`)
    await expect(childPad).toBeVisible()
    expect(await childPad.evaluate((el) => Boolean(el.closest('[data-testid="chat-thread-panel"]')))).toBe(true)
    await childPad.locator('textarea').fill('T296 thread note')
    await expect.poll(() => storedMemo(userDataDir, CHILD), { timeout: 5000 }).toBe('T296 thread note')
    expect(storedMemo(userDataDir, PARENT)).toBe('')
    await shot(page, 't296-1-thread-memo-open-1280')
    // Escape closes the memo, not the card, and the card's chat box takes the keyboard
    await childPad.locator('textarea').press('Escape')
    await expect(childPad).toHaveCount(0)
    await expect(panel).toBeVisible()
    await expect.poll(() => focusedTestId(page)).toBe('card:chat-composer')
    // ⌘J in the card: the thread's memo
    await page.keyboard.press('Meta+J')
    await expect(childPad).toBeVisible()
    await expect(page.locator(`[data-session-memo-panel="${PARENT}"]`)).toHaveCount(0)
    await expect(childPad.locator('textarea')).toHaveValue('T296 thread note')
    await page.keyboard.press('Meta+J')
    await expect(childPad).toHaveCount(0)
    // closed by its ✕ (the open pad covers the toggle): the keyboard goes back to the card's chat box too
    await childToggle.click()
    await expect(childPad).toBeVisible()
    await childPad.getByRole('button', { name: 'Close memo' }).click()
    await expect(childPad).toHaveCount(0)
    await expect.poll(() => focusedTestId(page)).toBe('card:chat-composer')

    // the parent's memo, in the Chat left of the card
    await parentToggle.click()
    const parentPad = page.locator(`[data-session-memo-panel="${PARENT}"]`)
    await expect(parentPad).toBeVisible()
    await parentPad.locator('textarea').fill('T296 parent note')
    await expect.poll(() => storedMemo(userDataDir, PARENT), { timeout: 5000 }).toBe('T296 parent note')
    expect(storedMemo(userDataDir, CHILD)).toBe('T296 thread note')
    const card = (await panel.boundingBox())!
    const padBox = (await parentPad.boundingBox())!
    expect(padBox.x + padBox.width <= card.x, `parent pad ${JSON.stringify(padBox)} card ${JSON.stringify(card)}`).toBe(true)
    await shot(page, 't296-2-parent-memo-open-1280')
    await parentPad.locator('textarea').press('Escape')
    await expect(parentPad).toHaveCount(0)
    // #281 review ①: the keyboard goes to the parent chat's own box, not to its hidden terminal or the card's box
    await expect.poll(() => focusedTestId(page)).toBe('chat-composer')
    expect(await page.evaluate(() => Boolean(document.activeElement?.closest('.chat-main')))).toBe(true)

    // #281 review ③: typing in the parent memo while the card closes — the moved pad keeps the keyboard and the caret
    await parentToggle.click()
    const parentBox = parentPad.locator('textarea')
    await expect(parentBox).toBeFocused()
    await parentBox.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(4, 4))
    await panel.getByTestId('chat-thread-panel-close').evaluate((el: HTMLElement) => el.click())
    await expect(panel).toHaveCount(0)
    await expect(parentToggle).toHaveAttribute('data-memo-place', 'session')
    await expect(parentBox).toBeFocused()
    expect(await parentBox.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd])).toEqual([4, 4])
    await page.keyboard.type('X')
    await expect(parentBox).toHaveValue('T296X parent note')
    await expect.poll(() => storedMemo(userDataDir, PARENT), { timeout: 5000 }).toBe('T296X parent note')
    await parentBox.press('Escape')
    // the card again, for the narrow check
    await parentChat(page).locator(':scope > .chat-main').getByTestId('chat-thread-chip').click()
    await expect(panel).toBeVisible()

    // under 760px the card covers the Chat: only the card's memo is drawn
    await resizeMainWindow(result!.app, 700, 800)
    await page.waitForTimeout(600)
    await expect(childToggle).toBeVisible()
    await expect(parentToggle).toBeHidden()
    await shot(page, 't296-3-narrow-700')
    await resizeMainWindow(result!.app, 1280, 800)
    await page.waitForTimeout(400)

    // opened as a session: the same memo, now in its own session area
    await panel.getByTestId('chat-thread-open-session').click()
    await shot(page, 't296-4-opened-as-session')
    await expect(childToggle).toHaveAttribute('data-memo-place', 'session', { timeout: 10_000 })
    expect(await childToggle.evaluate((el) => el.parentElement?.getAttribute('data-session-id'))).toBe(CHILD)
    await childToggle.click()
    await expect(childPad.locator('textarea')).toHaveValue('T296 thread note')
    await childPad.locator('textarea').press('Escape')

    // back on the parent with the card closed: its memo is at the top of the session again
    await page.locator(`[data-session-item="${PARENT}"]`).first().click()
    const closeCard = page.getByTestId('chat-thread-panel-close')
    if (await closeCard.isVisible().catch(() => false)) await closeCard.click()
    await expect(page.getByTestId('chat-thread-panel')).toHaveCount(0)
    await expect(parentToggle).toHaveAttribute('data-memo-place', 'session')
    await expect.poll(async () => Math.round((await parentToggle.boundingBox())!.y - area.y), { timeout: 5000 }).toBe(8)
    await parentToggle.click()
    await expect(parentPad.locator('textarea')).toHaveValue('T296X parent note')
})

test('T296 #281 review ②: with the thread also on screen in a split pane, ⌘J in the card does not open its memo there', async () => {
    test.setTimeout(240_000)
    // tabs stay as opened, so the parent keeps a tab to put beside the thread
    const page = await launch({ previewSessionTabs: false })
    await page.locator(`[data-session-item="${PARENT}"]`).first().click()
    await page.getByTestId('view-toggle-chat').click()
    await expect(parentChat(page).locator('[data-testid="chat-turn"][data-role="assistant"]').first()).toBeVisible({ timeout: 15_000 })
    await parentChat(page).locator(':scope > .chat-main').getByTestId('chat-thread-chip').click()
    const panel = page.getByTestId('chat-thread-panel')
    await expect(panel).toBeVisible()
    await panel.getByTestId('chat-thread-open-session').click()
    const childToggle = page.locator(`[data-session-memo-toggle="${CHILD}"]`)
    await expect(childToggle).toHaveAttribute('data-memo-place', 'session', { timeout: 10_000 })
    // the parent beside the thread
    await page.locator(`[data-session-tab="${PARENT}"]`).click({ button: 'right' })
    await page.getByText('Open Side by Side', { exact: true }).click()
    await expect(page.locator(`[data-session-id="${PARENT}"] .chat-view, [data-session-id="${PARENT}"] [data-testid="view-toggle-chat"]`).first()).toBeVisible({ timeout: 10_000 })
    // the parent's card comes back a moment after the split: counted too early, the chip is already under it
    await panel.waitFor({ state: 'visible', timeout: 5_000 }).catch(() => undefined)
    if (await panel.count() === 0) {
        const chip = page.locator(`[data-testid="chat-view"][data-session-id="${PARENT}"] > .chat-main`).getByTestId('chat-thread-chip')
        await chip.click()
    }
    await expect(panel).toBeVisible({ timeout: 10_000 })
    await shot(page, 't296-5-split')
    // the thread keeps its memo in its own pane; the card draws none
    await expect(childToggle).toHaveAttribute('data-memo-place', 'session')
    await expect(panel.locator('[data-session-memo-toggle]')).toHaveCount(0)
    await panel.getByTestId('chat-composer').click()
    await page.keyboard.press('Meta+J')
    // the card's chat (the parent) takes ⌘J — its pad is drawn but hidden, the pane is under 760px (narrow mode);
    // the thread's memo in the other pane stays shut
    await expect(page.locator(`[data-session-memo-panel="${PARENT}"]`)).toHaveCount(1)
    await expect(page.locator(`[data-session-memo-panel="${CHILD}"]`)).toHaveCount(0)
})
