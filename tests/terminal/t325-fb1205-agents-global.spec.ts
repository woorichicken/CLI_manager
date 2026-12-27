import { test, expect, type Locator, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { chooseSidebarView, closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, resizeMainWindow, waitForBufferText } from './helpers'

/**
 * T325 — 2b12a31d «agent hidden 이 각 세션이 아니라 공통적으로 적용되었다면 좋겠다는거였어», in the app.
 *
 * Two chat-mock sessions (A, B), each sent a message by a third session through the Control API so «Agents» shows in
 * both. Judged in the DOM (the chip's aria-pressed, the lead's bubble) and localStorage:
 *  - a person who had it on for some session under the old per-session list (`chat-hide-agents`) opens to it on — in
 *    every chat — and the old key is gone;
 *  - A and B side by side: off in A's chat is off in B's at once, no click in B;
 *  - on in a Board side panel (B's chat beside the Board) is on in A's main chat too.
 * On origin/main the choice is per session: the old list holds a closed session only, so A opens off, and a press in
 * one chat leaves the other alone — the test fails at the first check.
 * T325_SHOTS=<folder> keeps `<T325_LABEL or after>-*.png` there before the checks.
 */

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const LABEL = process.env.T325_LABEL ?? 'after'
const slug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')
const conv = (n: number): string => `00000000-0000-4000-8000-0000000d325${n}`
const A = 't325-a'
const B = 't325-b'
const LEAD = 't325-lead'

let result: LaunchResult | null = null
const dirs: string[] = []
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

/** a session's chat in the session area — mounted even when another one is on screen */
const chatOf = (page: Page, id: string): Locator => page.locator(`[data-testid="chat-view"][data-session-id="${id}"]:not([data-thread-embedded])`).first()
const leadBubble = (chat: Locator): Locator => chat.locator('[data-testid="chat-turn"][data-role="user"]').filter({ hasText: '[Lead] status please' })

async function shot(page: Page, name: string): Promise<void> {
    const dir = process.env.T325_SHOTS
    if (!dir) return
    fs.mkdirSync(dir, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(dir, `${LABEL}-${name}.png`) })
}

async function showChat(page: Page, name: string, id: string): Promise<void> {
    await page.getByText(name, { exact: true }).first().click()
    if ((await page.getByTestId('view-toggle').getAttribute('data-mode')) !== 'chat') await page.getByTestId('view-toggle-chat').click()
    await expect(chatOf(page, id).getByTestId('chat-composer')).toBeVisible({ timeout: 15_000 })
}

test('T325 2b12a31d: «Agents hidden» is one choice — moved from the old list, followed by every chat at once', async () => {
    test.setTimeout(240_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t325-'))
    dirs.push(home)
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const transcripts = [1, 2].map((n) => path.join(claudeDir, 'projects', slug(project), `${conv(n)}.jsonl`))
    fs.mkdirSync(path.dirname(transcripts[0]), { recursive: true })
    for (const file of transcripts) fs.writeFileSync(file, '')
    const env = { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim') }
    result = await launchAppWithWorkspaces(
        [{ id: 'w-t325', name: 'T325 project', path: project, sessions: [
            { id: A, name: 'T325 A', cliSessionId: conv(1), cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcripts[0]} --work-ms 200` },
            { id: B, name: 'T325 B', cliSessionId: conv(2), cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcripts[1]} --work-ms 200` },
            { id: LEAD, name: 'T325 Lead' }
        ] }],
        { settings: { showBots: false, controlApi: { enabled: true, port: 0 } }, env }
    )
    const { app, page } = result
    await resizeMainWindow(app, 1280, 800)
    await waitForBufferText(page, A, 'Claude Code (mock)', 20_000)
    await waitForBufferText(page, B, 'Claude Code (mock)', 20_000)

    // the lead writes into both
    const discovery = JSON.parse(fs.readFileSync(path.join(home, 'clim', 'control-api.json'), 'utf8')) as { url: string; token: string }
    for (const id of [A, B]) {
        const res = await fetch(`${discovery.url}/v1/sessions/${id}/input`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't325', 'X-Caller-Session': LEAD },
            body: JSON.stringify({ text: '[Lead] status please' })
        })
        expect(res.status).toBe(200)
        await waitForBufferText(page, id, 'Echo: [Lead] status please', 15_000)
    }

    // someone who had it on for one session (now closed) under the old list: a reload reads it as the one choice
    await page.evaluate(() => {
        localStorage.removeItem('chat-hide-agents-all')
        localStorage.setItem('chat-hide-agents', JSON.stringify(['a-session-closed-long-ago']))
    })
    await page.reload()
    await page.getByText('T325 project').first().waitFor({ timeout: 30_000 })
    await waitForBufferText(page, A, 'Echo: [Lead] status please', 30_000)

    await showChat(page, 'T325 B', B)
    await showChat(page, 'T325 A', A)
    const chipA = chatOf(page, A).getByTestId('chat-hide-agents')
    const chipB = chatOf(page, B).getByTestId('chat-hide-agents')
    // the chip shows once the transcript is in (a message from another session is there) — the turns may all be hidden
    await expect(chipA).toBeVisible({ timeout: 15_000 })
    await shot(page, 'a-after-move')
    await expect(chipA).toHaveAttribute('aria-pressed', 'true', { timeout: 10_000 })
    await expect(leadBubble(chatOf(page, A))).toHaveCount(0)
    expect(await page.evaluate(() => [localStorage.getItem('chat-hide-agents'), localStorage.getItem('chat-hide-agents-all')])).toEqual([null, 'true'])

    // A and B side by side (All sessions › pick both › Side by side): both chats on screen at once
    await chooseSidebarView(page, 'list')
    for (const id of [A, B]) {
        await page.locator(`[data-testid="sidebar-all-sessions"] [data-session-item="${id}"]`).hover()
        await page.locator(`[data-session-select="${id}"]`).click()
    }
    await page.getByTestId('session-selection-split').click()
    await expect(chatOf(page, B).getByTestId('chat-composer')).toBeVisible({ timeout: 15_000 })
    await expect(chatOf(page, A).getByTestId('chat-composer')).toBeVisible()
    await expect(chipB).toHaveAttribute('aria-pressed', 'true', { timeout: 10_000 })
    await shot(page, 'split-on')

    // off in A: B's chat, on screen beside it, follows at once
    await chipA.click()
    await expect(chipA).toHaveAttribute('aria-pressed', 'false')
    await expect(leadBubble(chatOf(page, A))).toHaveCount(1)
    await expect(chipB).toHaveAttribute('aria-pressed', 'false', { timeout: 2_000 })
    await expect(leadBubble(chatOf(page, B))).toHaveCount(1)
    await shot(page, 'split-off')
    expect(await page.evaluate(() => localStorage.getItem('chat-hide-agents-all'))).toBe('false')

    // on in B's chat beside the Board: A's main chat follows
    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="board"]').click()
    await expect(page.locator('[data-board-page][data-active="true"]')).toBeVisible({ timeout: 10_000 })
    await page.locator(`[data-board-card="${B}"]`).click()
    const peek = page.locator(`[data-session-peek="${B}"]`)
    await expect(peek).toBeVisible({ timeout: 10_000 })
    const peekChip = peek.getByTestId('chat-hide-agents')
    await expect(peekChip).toHaveAttribute('aria-pressed', 'false', { timeout: 10_000 })
    await peekChip.click()
    await expect(peekChip).toHaveAttribute('aria-pressed', 'true')
    await expect(leadBubble(peek)).toHaveCount(0)
    await shot(page, 'board-peek-on')
    await expect(chipA).toHaveAttribute('aria-pressed', 'true', { timeout: 2_000 })
    await expect(leadBubble(chatOf(page, A))).toHaveCount(0)
})
