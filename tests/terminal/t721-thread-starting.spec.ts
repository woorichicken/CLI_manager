import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, resizeMainWindow, waitForBufferText } from './helpers'

/**
 * T721 — fb-1220 2025aa5c «the session started and the thread still says loading», in the app.
 *
 * The parent runs chat-mock on a seeded Claude transcript. «Reply in thread» starts a child the way Claude Code 2.1.353
 * does it: the new id registered at once, no conversation file until the first message (`--fork-file-on-first`). The
 * child is idle at its box; the thread pane must say so («No replies yet — write below») within seconds instead of
 * «Starting the session…», and the first reply must appear in the pane without a reload once the file is written.
 *
 * T721_SHOTS=<dir> (+ T721_LABEL, default after) saves `2025aa5c-thread-pane-<label>.png` at 1200×800, before the checks.
 * T721_DIAG=1 also watches the open pane for 25 s and prints how often the spinner was mounted (remount or not).
 */

const PARENT = 't721-parent'
const CLAUDE_ID = '00000000-0000-4000-8000-00000000f721'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const FIXTURES = path.join(__dirname, 'fixtures/transcripts')
const claudeProjectSlug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')

let result: LaunchResult | null = null
test.afterEach(async () => {
    if (!result) return
    const done = result
    result = null
    const closed = await Promise.race([closeApp(done).then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 20_000))])
    if (!closed) {
        done.app.process().kill('SIGKILL')
        fs.rmSync(done.userDataDir, { recursive: true, force: true })
    }
})

interface StoredSession { id: string; name: string; cliSessionId?: string }
const forks = (): StoredSession[] =>
    (JSON.parse(fs.readFileSync(path.join(result!.userDataDir, 'config.json'), 'utf8')) as { workspaces: { sessions: StoredSession[] }[] })
        .workspaces.flatMap((w) => w.sessions).filter((s) => s.name.endsWith(' · thread'))
const terminalLines = (page: Page, id: string): Promise<string> =>
    page.evaluate((sessionId) => window.api.feedbackTerminalContext(sessionId).then((c) => (c.terminal?.recentLines ?? []).join('\n')), id)

test('T721 2025aa5c: a forked agent idle at its box ends «Starting the session…», and its first reply shows without a reload', async () => {
    test.setTimeout(180_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t721-'))
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const transcript = path.join(claudeDir, 'projects', claudeProjectSlug(project), `${CLAUDE_ID}.jsonl`)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.copyFileSync(path.join(FIXTURES, 'claude/tools.jsonl'), transcript)
    result = await launchAppWithWorkspaces(
        [{
            id: 'w-t721',
            name: 'T721 project',
            path: project,
            sessions: [{ id: PARENT, name: 'T721 Lead', cliSessionId: CLAUDE_ID, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript} --copy-transcript --fork-file-on-first --work-ms 400` }]
        }],
        { env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim') } }
    )
    const { app, page } = result
    await resizeMainWindow(app, 1200, 800)
    await waitForBufferText(page, PARENT, 'Claude Code (mock)', 30_000)

    await page.locator(`[data-session-item="${PARENT}"]`).first().click()
    await page.getByTestId('view-toggle-chat').click()
    const view = page.locator('[data-testid="chat-view"][data-session-id]:not([data-thread-embedded]):visible')
    const reply = view.locator('[data-testid="chat-turn"][data-role="assistant"]').first()
    await expect(reply).toBeVisible({ timeout: 15_000 })
    await reply.hover()
    await reply.getByTestId('chat-fork').click()
    await expect(page.getByTestId('chat-fork-notice')).toHaveAttribute('data-state', 'forked', { timeout: 90_000 })
    const [child] = forks()
    await expect.poll(() => terminalLines(page, child.id), { timeout: 30_000 }).toContain('Claude Code (mock)')
    // the fork's own id is linked from the registry, and its file is not written yet — as Claude Code 2.1.353 does
    await expect.poll(() => forks()[0].cliSessionId ?? null, { timeout: 30_000 }).not.toBeNull()
    const childFile = path.join(path.dirname(transcript), `${forks()[0].cliSessionId}.jsonl`)
    expect(fs.existsSync(childFile)).toBe(false)

    const chip = reply.getByTestId('chat-thread-chip')
    await expect(chip).toHaveAttribute('data-status', 'idle', { timeout: 15_000 })
    await chip.click()
    const panel = page.getByTestId('chat-thread-panel')
    await expect(panel).toBeVisible()
    await page.evaluate(() => {
        const counter = { mounts: 0 }
        ;(window as unknown as { __t721: typeof counter }).__t721 = counter
        const seen = new WeakSet<Element>()
        const count = (): void => {
            const node = document.querySelector('[data-testid="chat-thread-starting"]')
            if (node && !seen.has(node)) {
                seen.add(node)
                counter.mounts += 1
            }
        }
        count()
        new MutationObserver(count).observe(document.body, { childList: true, subtree: true })
    })
    const opened = Date.now()
    await expect.poll(() => panel.getByTestId('chat-thread-empty').count(), { timeout: 6_000 }).toBe(1).catch(() => undefined)
    const shots = process.env.T721_SHOTS
    if (shots) {
        fs.mkdirSync(shots, { recursive: true })
        await page.screenshot({ path: path.join(shots, `2025aa5c-thread-pane-${process.env.T721_LABEL ?? 'after'}.png`) })
    }
    if (process.env.T721_DIAG) {
        const marks: string[] = []
        for (let second = 0; second <= 25; second += 1) {
            const starting = await panel.getByTestId('chat-thread-starting').count()
            const mounts = await page.evaluate(() => (window as unknown as { __t721: { mounts: number } }).__t721.mounts)
            marks.push(`${Math.round((Date.now() - opened) / 1000)}s:${starting ? 'starting' : 'settled'}/mounts=${mounts}`)
            await page.waitForTimeout(1000)
        }
        console.log(`[T721 diag] ${marks.join(' ')}`)
    }
    await expect(panel.getByTestId('chat-thread-empty')).toBeVisible()
    await expect(panel.getByTestId('chat-thread-starting')).toHaveCount(0)
    expect(Date.now() - opened, 'the pane settles in seconds, not the 20 s fallback').toBeLessThan(15_000)

    const childComposer = panel.getByPlaceholder('Reply in thread…')
    await childComposer.fill('First words in the thread')
    await childComposer.press('Enter')
    await expect.poll(() => terminalLines(page, child.id), { timeout: 20_000 }).toContain('ANSWER[1]: First words in the thread')
    await expect.poll(() => fs.existsSync(childFile), { timeout: 10_000 }).toBe(true)
    const childChat = panel.getByTestId('chat-view')
    await expect(childChat).toContainText('Echo: First words in the thread', { timeout: 15_000 })
    await expect(panel.getByTestId('chat-thread-empty')).toHaveCount(0)
    await expect(panel.getByTestId('chat-thread-starting')).toHaveCount(0)
})
