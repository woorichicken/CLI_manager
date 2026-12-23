import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult, REPO_ROOT, resizeMainWindow, waitForBufferText } from './helpers'

/**
 * T894 — fb-1223 3e0a096f: with «Mine» on, a press on one of the person's last messages moved the whole Chat up and left
 * an empty strip under it. A hidden terminal keeps its size when the window gets smaller (rendering invariant 2), so it is
 * taller than the pane; the pressed turn cannot reach the top of the list, and `scrollIntoView` then scrolls every
 * ancestor that holds more than it shows — `overflow: hidden` ones too. Fails on 1.58.0 (the Chat 86px up); TerminalView's
 * `overflow-clip` (b695b6cc, 1.59.0) keeps the ancestors from having anything to scroll.
 *
 * T894_SHOTS=<dir> (+ T894_LABEL) saves captures before the checks.
 */

const CHAT = 't894-chat'
const OTHER = 't894-other'
const CONVERSATION = '00000000-0000-4000-8000-0000000a0890'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const LABEL = process.env.T894_LABEL ?? 'run'
const PAIRS = 14
const question = (n: number): string => `Question number ${n}, please.`

let result: LaunchResult | null = null
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
})

async function shot(page: Page, name: string): Promise<void> {
    const dir = process.env.T894_SHOTS
    if (!dir) return
    fs.mkdirSync(dir, { recursive: true })
    await page.screenshot({ path: path.join(dir, `3e0a096f-${LABEL}-${name}.png`) })
}

interface Place { chatTop: number; chatBottom: number; moved: { name: string; top: number; room: number }[] }
/** Where the Chat is drawn, and every ancestor of it that is scrolled or could be. */
const placeOfChat = (page: Page, chatId: string): Promise<Place> =>
    page.evaluate((id) => {
        const chat = document.querySelector(`[data-testid="chat-view"][data-session-id="${id}"]`)!
        const box = chat.getBoundingClientRect()
        const moved: Place['moved'] = []
        for (let up = chat.parentElement; up; up = up.parentElement) {
            const room = up.scrollHeight - up.clientHeight
            if (up.scrollTop > 0 || room > 0) moved.push({ name: up.className.slice(0, 60), top: up.scrollTop, room })
        }
        return { chatTop: Math.round(box.top), chatBottom: Math.round(box.bottom), moved }
    }, chatId)

const transcriptRows = (cwd: string): string => {
    let n = 0
    const row = (type: 'user' | 'assistant', text: string): string =>
        JSON.stringify({ type, uuid: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, timestamp: new Date(Date.UTC(2026, 11, 1, 1, 0, n)).toISOString(), sessionId: CONVERSATION, cwd, message: { role: type, content: type === 'user' ? text : [{ type: 'text', text }] } })
    return Array.from({ length: PAIRS }, (_, i) => [row('user', question(i + 1)), row('assistant', `Answer ${i + 1}.\n\nA second line of it.`)]).flat().join('\n') + '\n'
}

/** «Mine» on, a press on message `at`: it shows in the whole conversation, and the Chat has not moved. */
async function pressMine(page: Page, id: string, at: number, before: Place): Promise<void> {
    const chat = page.locator(`[data-testid="chat-view"][data-session-id="${id}"]`)
    const mine = chat.getByTestId('chat-only-mine')
    const bubble = chat.locator('[data-testid="chat-turn"][data-role="user"]').filter({ hasText: question(at) }).locator('.chat-user-bubble').first()
    await mine.click()
    await expect(mine).toHaveAttribute('aria-pressed', 'true')
    await bubble.scrollIntoViewIfNeeded()
    await shot(page, `${at}-1-mine`)
    await bubble.click()
    await expect(mine).toHaveAttribute('aria-pressed', 'false')
    await page.waitForTimeout(300)
    await shot(page, `${at}-2-pressed`)
    const after = await placeOfChat(page, id)
    const detail = JSON.stringify({ before, after })
    expect.soft({ top: after.chatTop, bottom: after.chatBottom }, `message ${at}: the Chat stays where it was ${detail}`).toEqual({ top: before.chatTop, bottom: before.chatBottom })
    expect.soft(after.moved.filter((one) => one.top > 0), `message ${at}: nothing around the Chat is scrolled`).toEqual([])
    await expect.soft(bubble, `message ${at} is on screen`).toBeInViewport()
}

test('T894 a press on one of my last messages in «Mine» shows it in the whole conversation and leaves the Chat where it is', async () => {
    test.setTimeout(120_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t894-'))
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const transcript = path.join(claudeDir, 'projects', project.replace(/[^A-Za-z0-9]/g, '-'), `${CONVERSATION}.jsonl`)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.writeFileSync(transcript, transcriptRows(project))
    result = await launchAppWithWorkspaces(
        [{ id: 'ws-t894', name: 'T894 project', path: project, sessions: [
            { id: CHAT, name: 'T894 chat', cliSessionId: CONVERSATION, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript}` },
            { id: OTHER, name: 'T894 shell' }
        ] }],
        { env: { CLAUDE_CONFIG_DIR: claudeDir, CLIMANAGER_HOME: path.join(home, 'climanager') } }
    )
    const { app, page } = result
    // both terminals take the larger window's size; the one left behind keeps it when the window shrinks
    await resizeMainWindow(app, 1440, 900)
    for (const name of ['T894 chat', 'T894 shell']) {
        await page.getByText(name, { exact: true }).first().click()
        await page.waitForTimeout(500)
    }
    await waitForBufferText(page, CHAT, 'Claude Code (mock)', 20_000)
    await page.getByText('T894 chat', { exact: true }).first().click()
    await resizeMainWindow(app, 1200, 800)
    await page.getByTestId('view-toggle-chat').click()
    const chat = page.locator(`[data-testid="chat-view"][data-session-id="${CHAT}"]`)
    await expect(chat).toBeVisible()
    await expect(chat.getByText(question(PAIRS))).toBeVisible({ timeout: 15_000 })
    const before = await placeOfChat(page, CHAT)
    for (const at of [PAIRS, PAIRS - 1, 5]) await pressMine(page, CHAT, at, before)
})
