import { test, expect } from '@playwright/test'
import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { conversation, mockAgent, writeClaude } from './fixtures/starred'
import { closeApp, launchAppWithWorkspaces, waitForBufferText, type LaunchResult } from './helpers'

/** T1518 — a comment of the Diff review window reaches the agent as one message; with a question open it stays in the window. */
let ctx: LaunchResult | null = null
let home: string | null = null
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    if (home) fs.rmSync(home, { recursive: true, force: true })
    ctx = home = null
})

test('T1518 the Diff review window sends through the Chat\'s way, in the app', async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 't1518-'))
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const git = (...args: string[]): void => void execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: project, stdio: 'ignore' })
    fs.writeFileSync(path.join(project, 'a.ts'), 'const a = 1\n')
    git('init')
    git('add', 'a.ts')
    git('commit', '-m', 'first')
    fs.writeFileSync(path.join(project, 'a.ts'), 'const a = 1\nconst b = 2\n')
    const claudeDir = path.join(home, 'claude')
    const transcript = writeClaude(claudeDir, project, conversation(18), ['hello', 'hi'])
    ctx = await launchAppWithWorkspaces([{ id: 'w', name: 'T1518', path: project, sessions: [
        { id: 'agent', name: 'Agent', cliSessionId: conversation(18), cliToolName: 'claude', cliCommand: mockAgent(path.join(home, 'bin'), transcript, 'claude', '--work-ms 300') },
        { id: 'shell', name: 'Shell' }
    ] }], { env: { CLAUDE_CONFIG_DIR: claudeDir } })
    const { page } = ctx
    await waitForBufferText(page, 'agent', 'Claude Code (mock)', 20_000)
    await page.locator('[data-session-item="agent"]').first().click()
    const comment = async (target: string, words: string): Promise<void> => {
        if (!(await page.locator('textarea[placeholder*="agent change here"]').isVisible())) await page.getByTitle('Review Diff').click()
        await page.getByText('const b = 2').first().waitFor()
        await page.getByTitle('Which agent receives this comment').selectOption(target)
        await page.locator('textarea[placeholder*="agent change here"]').fill(words)
        await page.getByTitle('Send to the selected agent (⌘↵)').click()
    }
    await comment('agent', 'rename b')
    await waitForBufferText(page, 'agent', 'ANSWER[1]', 20_000)
    await expect(page.getByTestId('diff-not-sent')).toHaveCount(0)
    const prompts = (): string[] => fs.readFileSync(transcript, 'utf8').trim().split('\n').map((row) => JSON.parse(row)).filter((row) => row.type === 'user').map((row) => JSON.stringify(row.message.content))
    await expect.poll(() => prompts().filter((words) => words.includes('rename b')).length).toBe(1)
    expect(prompts().at(-1)).toContain('a.ts')

    await page.waitForTimeout(1_500)
    expect(await page.evaluate(() => window.api.sendChatMessage('agent', 'ASK'))).toMatchObject({ status: 'sent' })
    await waitForBufferText(page, 'agent', 'Do you want to proceed?', 20_000)
    await comment('agent', 'not now')
    await expect(page.getByTestId('diff-not-sent')).toContainText('asking a question')
    await expect(page.locator('textarea[placeholder*="agent change here"]')).toHaveValue('not now')
    await comment('shell', 'touch MADE_BY_COMMENT')
    await expect(page.getByTestId('diff-not-sent')).toBeVisible()
    await page.waitForTimeout(500)
    expect(fs.existsSync(path.join(project, 'MADE_BY_COMMENT'))).toBe(false)
    expect(prompts().some((words) => words.includes('not now'))).toBe(false)
})
