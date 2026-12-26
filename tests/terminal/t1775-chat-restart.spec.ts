import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { launchAppWithWorkspaces, closeApp, REPO_ROOT, waitForBufferText, type LaunchResult } from './helpers'

test('T1775 a restored draft needs confirmation for a different conversation', async () => {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1775-')))
    const id = '17750000-0000-4000-8000-000000000001'
    const claude = path.join(home, 'claude')
    const folder = path.join(claude, 'projects', home.replace(/[^A-Za-z0-9]/g, '-'))
    fs.mkdirSync(folder, { recursive: true })
    const words = 'Keep these words'
    let app: LaunchResult | undefined
    const open = async (cliSessionId: string, saved?: string) => {
        const file = path.join(folder, cliSessionId + '.jsonl')
        fs.writeFileSync(file, '')
        const cliCommand = `node ${path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')} --transcript ${file}`
        app = await launchAppWithWorkspaces([{
            id: 'w1775', name: 'Draft test', path: home,
            sessions: [{ id, name: 'Agent', cliSessionId, cliToolName: 'claude', cliCommand }]
        }], {
            settings: { showHomeWorkspace: false },
            env: { HOME: home, CLIMANAGER_HOME: path.join(home, 'clim'), CLAUDE_CONFIG_DIR: claude, CODEX_HOME: path.join(home, 'codex') },
            beforeLaunch: async (dir) => {
                if (saved) fs.cpSync(path.join(saved, 'Local Storage'), path.join(dir, 'Local Storage'), { recursive: true })
            }
        })
        const { page } = app
        await waitForBufferText(page, id, 'Claude Code (mock)', 20000)
        await page.locator(`[data-session-item="${id}"]`).first().click()
        await page.getByTestId('view-toggle-chat').first().click()
        const chat = page.locator('[data-testid="chat-view"]:visible')
        await expect.poll(() => page.evaluate((session) => window.api.getConversation(session).then((s) => s?.conversationId), id)).toBe(cliSessionId)
        return { box: chat.getByTestId('chat-composer'), note: chat.getByTestId('chat-composer-note'), file }
    }
    try {
        const firstId = '17750000-0000-4000-8000-000000000002'
        const first = await open(firstId)
        const target = () => app!.page.evaluate((session) => window.api.getConversation(session).then((s) => s?.draftTarget), id)
        const originalTarget = await target()
        expect(originalTarget).toBeTruthy()
        for (const name of ['sample-one', 'sample-two']) {
            const result = await app!.page.evaluate((profile) => window.api.setLocalClaudeAccount({ mode: 'fixed', name: profile }), name)
            expect(result).toMatchObject({ ok: true, view: { name } })
            expect(await target()).toBe(originalTarget)
        }
        await first.box.fill(words)
        const restart = async (conversation: string) => {
            const original = app!
            await original.app.close()
            try {
                return await open(conversation, original.userDataDir)
            } finally {
                await closeApp(original)
            }
        }
        const resumed = await restart(firstId)
        await expect(resumed.box).toHaveValue(words)
        expect(await target()).toBe(originalTarget)
        const next = await restart('17750000-0000-4000-8000-000000000003')
        await expect(next.box).toHaveValue(words)
        await next.box.press('Enter')
        await expect(next.note).toContainText(/conversation/i)
        expect(fs.readFileSync(next.file, 'utf8')).not.toContain(words)
        await expect(next.box).toHaveValue(words)
        await next.box.press('Enter')
        await expect.poll(() => fs.readFileSync(next.file, 'utf8').trim().split('\n').filter(Boolean)
            .map((row) => JSON.parse(row)).filter((row) => row.type === 'user' && row.message.content === words).length).toBe(1)
    } finally {
        if (app) await closeApp(app)
        fs.rmSync(home, { recursive: true, force: true })
    }
})
