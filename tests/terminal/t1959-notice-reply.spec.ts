import { expect, test } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, REPO_ROOT, resizeMainWindow, waitForBufferText, type LaunchResult } from './helpers'

test('T1959 the notice form asks for a reply once and saves a change of ending', async () => {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clim-t1959-')))
    let ctx: LaunchResult | undefined
    try {
        const project = path.join(home, 'project')
        fs.mkdirSync(project)
        const claude = path.join(home, 'claude')
        const cliSessionId = '19591959-0000-4000-8000-000000000001'
        const transcript = path.join(claude, 'projects', project.replace(/[^A-Za-z0-9]/g, '-'), cliSessionId + '.jsonl')
        fs.mkdirSync(path.dirname(transcript), { recursive: true })
        fs.copyFileSync(path.join(__dirname, 'fixtures/transcripts/claude/tools.jsonl'), transcript)
        const mock = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
        const session = { id: 'worker', name: 'Worker', cliSessionId, cliToolName: 'claude', cliCommand: `node ${mock} --transcript ${transcript} --work-ms 300` }
        ctx = await launchAppWithWorkspaces([{ id: 'project', name: 'Project', path: project, sessions: [session] }], {
            settings: { controlApi: { enabled: true, port: 0 }, showHomeWorkspace: false, portMonitorEnabled: false },
            env: {
                HOME: home, ZDOTDIR: home, CLAUDE_CONFIG_DIR: claude, CODEX_HOME: path.join(home, 'codex'),
                CLIMANAGER_HOME: path.join(home, 'clim'), CLIMANAGER_TEST_NOTICE_TICK_MS: '400'
            }
        })
        const { app, page, userDataDir } = ctx
        const saved = () => JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8')).notices[0]
        await resizeMainWindow(app, 1280, 800)
        await waitForBufferText(page, 'worker', 'Claude Code (mock)', 20_000)
        await page.locator('[data-notices-button]').first().click()
        const tab = page.locator('[data-notices-page][data-active="true"]')
        await tab.locator('[data-notice-new]').click()
        const checkbox = tab.getByRole('checkbox', { name: 'Ask for a reply after the current task' })
        await expect(checkbox).not.toBeChecked()
        await tab.locator('[data-notice-text]').fill('Any issues?')
        await tab.locator('[data-notice-length="released"]').click()
        await expect(tab.locator('[data-notice-length="released"]')).toBeChecked()
        await checkbox.check()
        if (process.env.T1959_SHOT) await page.screenshot({ path: process.env.T1959_SHOT, animations: 'disabled' })
        await tab.locator('[data-notice-post]').click()
        await expect(tab.locator('[data-notice-session="worker"]')).toHaveAttribute('data-state', 'sent', { timeout: 20_000 })
        expect(saved().requestReply).toBe(true)
        expect(saved().windowVersion).toBe(saved().updatedAt)
        const line = '[Notice · until released] Any issues? (Please reply after you finish what you are doing.)'
        await expect.poll(() => fs.readFileSync(transcript, 'utf8')).toContain(line)
        await tab.locator('[data-notice-edit]').click()
        await expect(checkbox).toBeChecked()
        await checkbox.uncheck()
        await tab.locator('[data-notice-post]').click()
        await expect(tab.locator('[data-notice-form]')).toHaveCount(0)
        expect(saved().requestReply).toBe(false)
        expect(saved().windowVersion).toBe(saved().updatedAt)
        expect(saved().sessions.worker.sentAt).toBeDefined()
    } finally {
        if (ctx) await closeApp(ctx)
        fs.rmSync(home, { recursive: true, force: true })
    }
})
