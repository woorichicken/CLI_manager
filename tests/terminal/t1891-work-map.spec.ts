import { expect, test } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { composeAndPress } from './fixtures/compose'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow, setMainWindowSeen, waitForBufferText, writeToTerminal, REPO_ROOT } from './helpers'

test('T1891 a reply from Work reaches the agent once and opens only its memo on the Map', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'work-reply-'))
    const claude = path.join(home, 'claude')
    const cliSessionId = '00000000-0000-4000-8000-000000001891'
    const transcript = path.join(claude, 'projects', fs.realpathSync(home).replace(/[^A-Za-z0-9]/g, '-'), cliSessionId + '.jsonl')
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.writeFileSync(transcript, '')
    const mock = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
    const sessions = [
        { id: 'lead', name: 'Planning' },
        { id: 'artist', name: 'Illustration', cliSessionId, cliToolName: 'claude', cliCommand: `node ${mock} --transcript ${transcript} --says "Which colour?"` }
    ]
    const ctx = await launchAppWithWorkspaces([{ id: 'art', name: 'Gallery', path: home, sessions }], {
        env: { CLIMANAGER_HOME: home, CLAUDE_CONFIG_DIR: claude },
        workView: 'list',
        settings: { showHomeWorkspace: false, showSessionStatus: true, showBots: false },
        config: { sessionRelations: [{ from: 'lead', to: 'artist', kind: 'opened', at: 1 }] }
    })
    try {
        const { app, page } = ctx
        await resizeMainWindow(app, 1200, 800)
        await setMainWindowSeen(ctx, true)
        await waitForBufferText(page, 'artist', 'Claude Code (mock)', 15000)
        await page.locator('[data-session-item="lead"]').first().click()
        await page.getByTestId('sidebar-view-menu').click()
        await page.locator('[data-view-tab="board"]').click()
        await expect(page.locator('[data-board-page][data-active]')).toBeVisible()
        await writeToTerminal(page, 'artist', 'Choose a background\r')
        const row = page.locator('[data-work-turn="artist"]')
        await expect(row.locator('[data-work-turn-text]')).toHaveText('Which colour?', { timeout: 13000 })
        await row.locator('[data-work-turn-reply]').click()
        const field = row.getByTestId('inbox-reply-input')
        await field.fill('Use cobalt blue')
        await field.press('Enter')
        await expect.poll(() => fs.readFileSync(transcript, 'utf8').split('Use cobalt blue').length - 1).toBe(1)
        await expect(row).toHaveCount(0)
        await page.getByTestId('sidebar-view-menu').click()
        await page.locator('[data-view-tab="map"]').click()
        await page.locator('[data-map-node="artist"]').click()
        const panel = page.locator('[data-map-page] [data-session-peek="artist"]')
        const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
        await panel.getByTestId('chat-composer').focus()
        await page.keyboard.press(mod + '+f')
        await expect(panel.getByTestId('chat-find-input')).toBeFocused()
        await composeAndPress(panel.getByTestId('chat-find-input'), '한', 'Escape')
        await composeAndPress(panel.getByTestId('chat-composer'), '한', 'Escape')
        await expect(panel).toBeVisible()
        await page.keyboard.press(mod + '+j')
        await expect(panel.locator('[data-session-memo-panel="artist"]')).toBeVisible()
        await expect(page.locator('[data-session-memo-panel="lead"]')).toHaveCount(0)
        expect(ctx.pageErrors).toEqual([])
    } finally {
        await closeApp(ctx)
        fs.rmSync(home, { recursive: true, force: true })
    }
})
