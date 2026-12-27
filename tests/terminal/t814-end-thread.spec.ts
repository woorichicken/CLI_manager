import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult, REPO_ROOT, resizeMainWindow, waitForBufferText } from './helpers'

/**
 * T814 — fb-1222 2dad0b27 «쓰레드 여기서 정리 가능했으면»: the thread panel's head ends the thread. The same question as the
 * sidebar's Delete (its agent is running): Cancel keeps everything, Terminate ends the thread's session — the panel and
 * the chip go, the parent stays on screen with its Chat. The Board's session panel (the same shell) has no such button.
 *
 * Fails on origin/main: no `chat-thread-end`. `T814_SHOTS=<dir>` + `T814_LABEL` leave 1200×800 screens before the first
 * new selector, so the old build gives its «before».
 */

const PARENT = 't814-parent'
const CLAUDE_ID = '00000000-0000-4000-8000-00000000f814'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const SHOTS = process.env.T814_SHOTS
const LABEL = process.env.T814_LABEL ?? 'after'

let result: LaunchResult | null = null
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
})

const storedIds = (): string[] => (JSON.parse(fs.readFileSync(path.join(result!.userDataDir, 'config.json'), 'utf8')) as { workspaces: { sessions: { id: string }[] }[] })
    .workspaces.flatMap((w) => w.sessions.map((s) => s.id))

async function answerDialogs(response: number): Promise<void> {
    await result!.app.evaluate(({ dialog }, answer) => {
        const asked = globalThis as unknown as { __t814: string[] }
        asked.__t814 = []
        dialog.showMessageBox = (async (...args: unknown[]) => {
            const options = args.at(-1) as { message?: string; buttons?: string[] }
            asked.__t814.push(`${options.message} [${options.buttons?.join('|')}]`)
            return { response: answer, checkboxChecked: false }
        }) as unknown as typeof dialog.showMessageBox
    }, response)
}
const asked = (): Promise<string[]> => result!.app.evaluate(() => (globalThis as unknown as { __t814: string[] }).__t814)

test('End thread asks, ends the thread, keeps the parent', async () => {
    test.setTimeout(240_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t814-'))
    fs.writeFileSync(path.join(home, '.zshrc'), '')
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const transcript = path.join(claudeDir, 'projects', project.replace(/[^A-Za-z0-9]/g, '-'), `${CLAUDE_ID}.jsonl`)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.copyFileSync(path.join(__dirname, 'fixtures/transcripts/claude/tools.jsonl'), transcript)
    result = await launchAppWithWorkspaces([{ id: 'w-t814', name: 'T814 project', path: project, sessions: [{
        id: PARENT, name: '결제 리뷰', cliSessionId: CLAUDE_ID, cliToolName: 'claude',
        cliCommand: `node ${MOCK} --transcript ${transcript} --fresh-transcript ${path.join(home, 'fork.jsonl')} --copy-transcript --work-ms 300`
    }] }], { settings: { showBots: false, showHomeWorkspace: false }, env: { HOME: home, CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim') } })
    const page: Page = result.page
    await resizeMainWindow(result.app, 1200, 800)
    await waitForBufferText(page, PARENT, 'Claude Code (mock)', 20_000)
    await page.locator(`[data-session-item="${PARENT}"]`).first().click()
    await page.getByTestId('view-toggle-chat').click()
    const view = page.locator('[data-testid="chat-view"][data-session-id]:not([data-thread-embedded]):visible')
    const reply = view.locator('[data-testid="chat-turn"][data-role="assistant"]').first()
    await expect(reply).toBeVisible({ timeout: 15_000 })
    await reply.hover()
    await reply.getByTestId('chat-fork').click()
    const notice = page.getByTestId('chat-fork-notice')
    await expect(notice).toHaveAttribute('data-state', 'forked', { timeout: 90_000 })
    await notice.getByTestId('chat-fork-show').click()
    const panel = page.getByTestId('chat-thread-panel')
    await expect(panel).toBeVisible({ timeout: 10_000 })
    const childId = (await panel.getAttribute('data-session-id'))!
    await waitForBufferText(page, childId, 'Claude Code (mock)', 30_000)
    if (SHOTS) {
        fs.mkdirSync(SHOTS, { recursive: true })
        await page.waitForTimeout(800)
        await page.screenshot({ path: path.join(SHOTS, `2dad0b27-thread-panel-${LABEL}.png`) })
    }

    const end = panel.getByTestId('chat-thread-end')
    await expect(end).toHaveText('End thread')
    await expect(end).toHaveAttribute('title', /asks first/)
    const box = (await end.boundingBox())!
    const card = (await panel.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(card.x)
    expect(box.x + box.width).toBeLessThanOrEqual(card.x + card.width)

    await answerDialogs(0)
    await end.click()
    await expect.poll(async () => (await asked()).length).toBe(1)
    expect((await asked())[0]).toContain('Terminate')
    await page.waitForTimeout(500)
    await expect(panel).toBeVisible()
    expect(storedIds()).toContain(childId)

    await answerDialogs(1)
    await end.click()
    await expect(panel).toHaveCount(0, { timeout: 10_000 })
    await expect.poll(storedIds).toEqual([PARENT])
    await expect(view).toHaveAttribute('data-session-id', PARENT)
    await expect(view.getByTestId('chat-thread-chip')).toHaveCount(0)

    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="board"]').click()
    await page.locator(`[data-board-page] [data-board-card="${PARENT}"], [data-board-page] [data-session-id="${PARENT}"]`).first().click()
    await expect(page.getByTestId('chat-thread-panel')).toBeVisible()
    await expect(page.getByTestId('chat-thread-end')).toHaveCount(0)
})
