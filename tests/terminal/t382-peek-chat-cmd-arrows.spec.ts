import { test, expect, type Locator, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult, REPO_ROOT, resizeMainWindow, waitForBufferText } from './helpers'

/**
 * T382 — fb-1206 d4304647: ⌘↑ / ⌘↓ in Chat in the Map/Board side panel and in main Chat.
 *
 * Tests both paths in the side panel:
 *   (a) clicking an answer (non-focusable text) then pressing ⌘↑ / ⌘↓
 *   (b) focusing the empty Composer input box then pressing ⌘↑ / ⌘↓
 * Plus main Chat after clicking an answer, text selection, Esc closing the peek panel, and ⌘F in main Chat.
 *
 * `T382_SHOTS=<dir>` · `T382_LABEL=before|after` writes `<dir>/<label>.png` (1200×800) right after pressing ⌘↑
 * in the Map peek panel (path a). Fails on the build before this fix.
 */

const SHOTS = process.env.T382_SHOTS
const LABEL = process.env.T382_LABEL ?? 'after'

const HOME = 't382-home'
const LEAD = 't382-lead'
const AGENT = 't382-agent'
const AGENT_B = 't382-agent-b'
const CLAUDE_ID = '00000000-0000-4000-8000-00000000f382'
const CLAUDE_ID_B = '00000000-0000-4000-8000-00000000f38b'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const claudeProjectSlug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')

let ctx: LaunchResult | null = null
const temps: string[] = []
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function writeTranscript(file: string, pairs: number): void {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const lines: string[] = []
    const base = Date.parse('2026-12-06T01:00:00.000Z')
    for (let i = 1; i <= pairs; i++) {
        lines.push(JSON.stringify({
            type: 'user',
            uuid: `u-${i}`,
            timestamp: new Date(base + i * 2000).toISOString(),
            message: { role: 'user', content: `Question ${i}: please check scroll jump behaviour in chat.` }
        }))
        lines.push(JSON.stringify({
            type: 'assistant',
            uuid: `a-${i}`,
            timestamp: new Date(base + i * 2000 + 1000).toISOString(),
            message: {
                role: 'assistant',
                content: [{ type: 'text', text: `Answer ${i}: detailed response line one for turn ${i}.\nSecond line of answer ${i} so the conversation scrolls well beyond one screen.` }]
            }
        }))
    }
    fs.writeFileSync(file, `${lines.join('\n')}\n`)
}

const atBottom = (scroll: Locator): Promise<boolean> =>
    scroll.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight < 4)
const atTop = (scroll: Locator): Promise<boolean> =>
    scroll.evaluate((el) => el.scrollTop < 2)

async function shot(page: Page): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(300)
    await page.screenshot({ path: path.join(SHOTS, `${LABEL}.png`) })
}

test('T382 d4304647: ⌘↑ and ⌘↓ scroll Chat in Map peek panel (answer click & empty input) and main Chat', async () => {
    test.setTimeout(150_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t382-'))
    temps.push(home)
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const transcript = path.join(claudeDir, 'projects', claudeProjectSlug(project), `${CLAUDE_ID}.jsonl`)
    const transcriptB = path.join(claudeDir, 'projects', claudeProjectSlug(project), `${CLAUDE_ID_B}.jsonl`)
    writeTranscript(transcript, 40)
    writeTranscript(transcriptB, 4)

    ctx = await launchAppWithWorkspaces(
        [{
            id: 'w-t382',
            name: 'T382 chat',
            path: project,
            sessions: [
                { id: HOME, name: 'T382 home' },
                { id: LEAD, name: 'T382 lead' },
                { id: AGENT, name: 'T382 agent', cliSessionId: CLAUDE_ID, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript}` },
                { id: AGENT_B, name: 'T382 agent B', cliSessionId: CLAUDE_ID_B, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcriptB}` }
            ]
        }],
        {
            settings: { showSessionStatus: false, showHomeWorkspace: false },
            config: { sessionRelations: [{ from: LEAD, to: AGENT, kind: 'opened', at: 1 }] },
            env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim') }
        }
    )
    const { app, page } = ctx
    await resizeMainWindow(app, 1200, 800)
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(1200)
    await waitForBufferText(page, AGENT, 'Claude Code (mock)', 20_000)
    await waitForBufferText(page, AGENT_B, 'Claude Code (mock)', 20_000)
    await page.locator(`[data-session-item="${HOME}"]`).first().click()

    // --- 1. Map pill -> side peek panel ---------------------------------------------------------------------------
    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="map"]').click()
    await expect(page.locator('[data-map-page]')).toHaveAttribute('data-active', 'true')
    const pill = page.locator(`[data-map-page] [data-map-node="${AGENT}"]`)
    await expect(pill).toBeVisible({ timeout: 15_000 })

    await pill.click()
    const peek = page.locator(`[data-session-peek="${AGENT}"]`)
    await expect(peek).toBeVisible({ timeout: 15_000 })
    const peekChat = peek.getByTestId('chat-view')
    const peekScroll = peekChat.getByTestId('chat-scroll')
    const peekBox = peekChat.locator('textarea').first()
    const lastAnswer = peekChat.getByTestId('chat-answer').last()
    await expect(lastAnswer).toContainText('Answer 40:', { timeout: 15_000 })
    await expect.poll(() => peekScroll.evaluate((el) => el.scrollHeight > el.clientHeight + 200)).toBe(true)
    await expect.poll(() => atBottom(peekScroll)).toBe(true)

    // Path (a): click non-focusable answer text -> ⌘↑ / ⌘↓
    await lastAnswer.click()
    await page.keyboard.press('Meta+ArrowUp')
    await page.waitForTimeout(300)
    await shot(page)
    expect.soft(await atTop(peekScroll), 'peek Chat (answer click): ⌘↑ scrolls to top').toBe(true)

    await page.keyboard.press('Meta+ArrowDown')
    await page.waitForTimeout(300)
    expect.soft(await atBottom(peekScroll), 'peek Chat (answer click): ⌘↓ scrolls to bottom').toBe(true)

    // Path (b): empty Composer input box focused -> ⌘↑ / ⌘↓
    await peekBox.click()
    await expect(peekBox).toBeFocused()
    await page.keyboard.press('Meta+ArrowUp')
    await page.waitForTimeout(300)
    expect.soft(await atTop(peekScroll), 'peek Chat (empty input): ⌘↑ scrolls to top').toBe(true)

    await page.keyboard.press('Meta+ArrowDown')
    await page.waitForTimeout(300)
    expect.soft(await atBottom(peekScroll), 'peek Chat (empty input): ⌘↓ scrolls to bottom').toBe(true)

    // Text selection inside the answer still works
    const answerBox = (await lastAnswer.boundingBox())!
    await page.mouse.move(answerBox.x + 8, answerBox.y + 10)
    await page.mouse.down()
    await page.mouse.move(answerBox.x + 120, answerBox.y + 10, { steps: 5 })
    await page.mouse.up()
    expect.soft(await page.evaluate(() => (window.getSelection()?.toString() ?? '').trim().length), 'answer text remains selectable').toBeGreaterThan(0)
    await page.evaluate(() => window.getSelection()?.removeAllRanges())

    // Esc from the clicked answer still closes the peek panel and returns focus to the pill
    await lastAnswer.click()
    await page.keyboard.press('Escape')
    await expect.soft(peek).toHaveCount(0)
    await expect.soft(page.locator('[data-map-page]')).toHaveAttribute('data-active', 'true')
    await expect.soft(pill).toBeFocused()

    // --- 2. Main Chat -> click answer -> ⌘↑ / ⌘↓ ------------------------------------------------------------------
    await page.keyboard.press('Escape')
    await expect(page.locator('[data-map-page]')).not.toHaveAttribute('data-active', 'true')
    await page.locator(`[data-session-item="${AGENT}"]`).first().click()
    await page.getByTestId('view-toggle-chat').click()
    const mainChat = page.locator('[data-testid="chat-view"][data-session-id]:not([data-thread-embedded]):visible')
    await expect(mainChat).toBeVisible({ timeout: 15_000 })
    const mainScroll = mainChat.getByTestId('chat-scroll')
    const mainLastAnswer = mainChat.getByTestId('chat-answer').last()
    await expect(mainLastAnswer).toContainText('Answer 40:', { timeout: 15_000 })
    await expect.poll(() => atBottom(mainScroll)).toBe(true)

    await mainLastAnswer.click()
    await page.keyboard.press('Meta+ArrowUp')
    await page.waitForTimeout(300)
    expect.soft(await atTop(mainScroll), 'main Chat (answer click): ⌘↑ scrolls to top').toBe(true)

    await page.keyboard.press('Meta+ArrowDown')
    await page.waitForTimeout(300)
    expect.soft(await atBottom(mainScroll), 'main Chat (answer click): ⌘↓ scrolls to bottom').toBe(true)

    // ⌘F from clicked answer still opens Chat Find
    await page.keyboard.press('Meta+f')
    await expect.soft(mainChat.getByTestId('chat-find')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect.soft(mainChat.getByTestId('chat-find')).toHaveCount(0)

    // --- 3. PR #326 review 1: click answer in Chat A -> sidebar switch to Chat B / Terminal B --------------------
    // Put B into Chat view first, then return to A (Chat view)
    await page.locator(`[data-session-item="${AGENT_B}"]`).first().click()
    await page.getByTestId('view-toggle-chat').click()
    const chatB = page.locator(`[data-testid="chat-view"][data-session-id="${AGENT_B}"]:not([data-thread-embedded]):visible`)
    await expect(chatB).toBeVisible({ timeout: 15_000 })
    await expect(chatB.getByTestId('chat-answer').last()).toContainText('Answer 4:', { timeout: 15_000 })

    // Return to A, click an answer text in A, then switch to Chat B via sidebar
    await page.locator(`[data-session-item="${AGENT}"]`).first().click()
    const chatA = page.locator(`[data-testid="chat-view"][data-session-id="${AGENT}"]:not([data-thread-embedded]):visible`)
    await expect(chatA).toBeVisible({ timeout: 15_000 })
    await chatA.getByTestId('chat-answer').last().click()

    await page.locator(`[data-session-item="${AGENT_B}"]`).first().click()
    await expect(chatB).toBeVisible({ timeout: 15_000 })
    const boxB = chatB.locator('textarea').first()
    await expect.soft(boxB, 'switching from clicked answer in Chat A to Chat B focuses B composer').toBeFocused({ timeout: 5_000 })
    await page.keyboard.type('typed-in-chat-b')
    await expect.soft(boxB, 'typing right after switching reaches B composer').toHaveValue('typed-in-chat-b')
    await boxB.fill('')

    // Return to A, click an answer text in A, then switch to Terminal session (HOME) via sidebar
    await page.locator(`[data-session-item="${AGENT}"]`).first().click()
    await expect(chatA).toBeVisible({ timeout: 15_000 })
    await chatA.getByTestId('chat-answer').last().click()

    await page.locator(`[data-session-item="${HOME}"]`).first().click()
    const homeInput = page.locator(`[data-session-id="${HOME}"] .xterm-helper-textarea`).first()
    await expect.soft(homeInput, 'switching from clicked answer in Chat A to Terminal B focuses B terminal').toBeFocused({ timeout: 5_000 })
    await page.keyboard.type('echo T382-TERM-OK\r')
    await waitForBufferText(page, HOME, 'T382-TERM-OK', 10_000)
})
