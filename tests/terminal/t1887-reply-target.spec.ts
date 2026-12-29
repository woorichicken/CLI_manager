import { expect } from '@playwright/test'
import { DRAFT_TARGET_CHANGED } from '../../src/shared/conversation'
import { workTest as test } from './fixtures/work-list'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow, type LaunchResult } from './helpers'
import fs from 'fs'
import os from 'os'
import path from 'path'

async function replyAgent({ app }: LaunchResult, target: string | null, hold = false) {
    await app.evaluate(({ ipcMain }, { target, hold, message }) => {
        const handlers = (ipcMain as any)._invokeHandlers
        const read = handlers.get('conversation-get')
        const state = (globalThis as any).replyAgent = {
            target, delivered: [] as unknown[], release: null as (() => void) | null
        }
        handlers.set('conversation-get', async (event: unknown, id: string, limit: number) => {
            if (id === 'plain') return { sessionId: id, agent: 'codex', unavailable: 'not-found', turns: [], queued: [], totalTurns: 0, truncated: false, working: false, inputShown: true, revision: 1 }
            return { ...await read(event, id, limit), draftTarget: state.target }
        })
        handlers.set('chat-send', async (_: unknown, id: string, text: string, options?: { draftTarget?: string | null }) => {
            if (hold) await new Promise<void>(resolve => { state.release = resolve })
            if (options?.draftTarget !== undefined && options.draftTarget !== state.target) {
                return { status: 'rejected', reason: 'conversation_changed', currentTarget: state.target, message }
            }
            state.delivered.push({ id, text, target: options?.draftTarget })
            return { status: 'sent' }
        })
    }, { target, hold, message: DRAFT_TARGET_CHANGED })
    return {
        change: (next: string) => app.evaluate((_, value) => { (globalThis as any).replyAgent.target = value }, next),
        delivered: () => app.evaluate(() => (globalThis as any).replyAgent.delivered),
        release: () => app.evaluate(() => (globalThis as any).replyAgent.release())
    }
}

for (const source of ['Work', 'Inbox']) {
    test('T1887 ' + source + ' keeps the original conversation across edits and asks before resending to another', async ({ work }) => {
        const { page, app } = work
        const agent = await replyAgent(work, 'first')
        const fromBell = source === 'Inbox'
        const parent = fromBell ? page.getByTestId('inbox-page') : page.locator('[data-work-turn="review"]')
        if (fromBell) {
            await app.evaluate(({ BrowserWindow }) => {
                const row = { id: 'q', kind: 'question', sessionId: 'review', at: Date.now(), text: 'Which day?' }
                for (const window of BrowserWindow.getAllWindows()) window.webContents.send('inbox', [row])
            })
            const request = page.locator('[data-work-turn="review"][data-turn-kind="request"]')
            await request.locator('[data-work-turn-reply]').click()
            await request.getByTestId('inbox-reply-input').fill('금요일')
            await page.locator('[data-testid="inbox-button"][data-inbox-placement="sidebar"]').click()
            await parent.getByTestId('inbox-reply-kept').click()
        } else {
            await parent.locator('[data-work-turn-reply]').click()
        }
        const box = parent.getByTestId('inbox-reply-input')
        const status = parent.getByTestId('inbox-reply-status')
        await box.fill('금요일')
        await box.press('Escape')
        await agent.change('second')
        await parent.getByTestId('inbox-reply-kept').click()
        await expect(box).toHaveValue('금요일')
        await box.press('End')
        await page.keyboard.insertText(' 오후')
        await box.press('Enter')
        await expect(status).toHaveText(DRAFT_TARGET_CHANGED)
        await expect(box).toHaveValue('금요일 오후')
        expect(await agent.delivered()).toEqual([])
        await box.fill('금요일 저녁')
        await box.press('Enter')
        await expect(status).toHaveText(DRAFT_TARGET_CHANGED)
        expect(await agent.delivered()).toEqual([])
        await box.press('Enter')
        await expect.poll(agent.delivered).toEqual([{ id: 'review', text: '금요일 저녁', target: 'second' }])
        if (fromBell) await expect(parent.locator('[data-inbox-request="q"]')).toHaveAttribute('data-read', 'false')
        else await expect(parent).toHaveCount(0)
    })
}

test('T1887 a Codex waiting for its first message still accepts a reply without a conversation ID', async ({ work }) => {
    const { app, page } = work
    const agent = await replyAgent(work, null)
    await app.evaluate(({ BrowserWindow }) => {
        for (const window of BrowserWindow.getAllWindows()) window.webContents.send('agent-pending', { sessionId: 'plain', agent: 'codex' })
    })
    await page.locator('[data-work-scope="all"]').click()
    const row = page.locator('[data-work-turn="plain"]')
    await row.getByRole('button', { name: 'Reply', exact: true }).click()
    const box = row.getByTestId('inbox-reply-input')
    await box.fill('Start')
    await box.press('Enter')
    await expect.poll(agent.delivered).toEqual([{ id: 'plain', text: 'Start', target: undefined }])
    await expect(row).toHaveCount(0)
})

test('T1887 an accepted Work reply leaves a turn that finished during delivery unchecked', async ({ work }) => {
    const { app, page } = work
    const agent = await replyAgent(work, 'first', true)
    const row = page.locator('[data-work-turn="review"]')
    await row.locator('[data-work-turn-reply]').click()
    const box = row.getByTestId('inbox-reply-input')
    await box.fill('Proceed')
    await box.press('Enter')
    await expect.poll(() => app.evaluate(() => !!(globalThis as any).replyAgent.release)).toBe(true)
    const at = Date.now()
    await app.evaluate(({ BrowserWindow }, unseenSince) => {
        const changes = [{ sessionId: 'review', state: 'done', unseenSince }]
        for (const window of BrowserWindow.getAllWindows()) window.webContents.send('session-screen-status', { enabled: true, running: true, reset: false, changes })
    }, at)
    const mark = () => page.evaluate(() => JSON.parse(localStorage.getItem('work-your-turn')!).review)
    await expect.poll(mark).toEqual({ at })
    await agent.release()
    await expect(row.locator('[data-state="sending"]')).toHaveCount(0)
    await expect(row).toBeVisible()
    expect(await mark()).toEqual({ at })
    expect(await agent.delivered()).toEqual([{ id: 'review', text: 'Proceed', target: 'first' }])
})

test('T1887 a late first snapshot for another conversation requires confirmation', async ({ work }) => {
    const agent = await replyAgent(work, 'second')
    const { app, page } = work
    await app.evaluate(({ ipcMain }) => {
        const handlers = (ipcMain as any)._invokeHandlers
        const read = handlers.get('conversation-get')
        handlers.set('conversation-get', async (...args: unknown[]) => ({ ...await read(...args), conversationId: 'replacement' }))
    })
    const row = page.locator('[data-work-turn="review"]')
    await row.locator('[data-work-turn-reply]').click()
    const box = row.getByTestId('inbox-reply-input')
    await box.fill('Keep the draft')
    await box.press('Enter')
    await expect(row.getByRole('status')).toHaveText(DRAFT_TARGET_CHANGED)
    expect(await agent.delivered()).toEqual([])
    await box.press('Enter')
    await expect.poll(agent.delivered).toEqual([{ id: 'review', text: 'Keep the draft', target: 'second' }])
})

test('T1887 a late Codex ID reaches the normal no-agent check on the first Enter', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 't1887-reply-'))
    const ctx = await launchAppWithWorkspaces([{ id: 'demo', name: 'Design', path: home, sessions: [{ id: 'plain', name: 'plain', cliToolName: 'codex' }] }], {
        env: { CLIMANAGER_HOME: home, HOME: home, ZDOTDIR: home, CODEX_HOME: path.join(home, '.codex') },
        workView: 'list',
        settings: { portFilter: { enabled: true, minPort: 65535, maxPort: 65535 }, showHomeWorkspace: false }
    })
    try {
        const { app, page } = ctx
        await resizeMainWindow(app, 1200, 800)
        await page.evaluate(() => localStorage.setItem('work-your-turn', JSON.stringify({ plain: { at: Date.now() - 60000 } })))
        await page.reload()
        await page.getByTestId('sidebar-view-menu').click()
        await page.locator('[data-view-tab="board"]').click()
        const row = page.locator('[data-work-turn="plain"]')
        await row.locator('[data-work-turn-reply]').click()
        const box = row.getByTestId('inbox-reply-input')
        await box.fill('hello')
        expect((await page.evaluate(() => window.api.getConversation('plain', 1)))?.draftTarget).toBeUndefined()
        await page.evaluate(() => window.api.updateSessionCliInfo('demo', 'plain', '0199aaaa-bbbb-7ccc-8ddd-eeeeeeeeeeee', 'codex'))
        expect((await page.evaluate(() => window.api.getConversation('plain', 1)))?.draftTarget).toBeTruthy()
        for (const text of ['hello', 'hello.', 'hello..']) {
            await box.fill(text)
            await box.press('Enter')
            const status = row.getByTestId('inbox-reply-status')
            await expect(status).toHaveAttribute('data-state', 'rejected')
            expect(await status.textContent()).toMatch(/agent.*not running|terminal.*not running/i)
            await expect(box).toHaveValue(text)
        }
    } finally {
        await closeApp(ctx)
        fs.rmSync(home, { recursive: true, force: true })
    }
})

test('T1887 the same request in Work and the bell sends once when an ID arrives late', async ({ work }) => {
    const { page, app } = work
    const agent = await replyAgent(work, null, true)
    await app.evaluate(({ BrowserWindow }) => {
        for (const window of BrowserWindow.getAllWindows()) {
            window.webContents.send('agent-pending', { sessionId: 'plain', agent: 'codex' })
            window.webContents.send('inbox', [{ id: 'q', kind: 'question', sessionId: 'plain', at: Date.now(), text: 'Which day?' }])
        }
    })
    await page.locator('[data-work-scope="all"]').click()
    const row = page.locator('[data-work-turn="plain"][data-turn-kind="request"]')
    await row.locator('[data-work-turn-reply]').click()
    const box = row.getByTestId('inbox-reply-input')
    await box.fill('Friday')
    await agent.change('first')
    await page.locator('[data-testid="inbox-button"][data-inbox-placement="sidebar"]').click()
    const bell = page.getByTestId('inbox-page')
    await bell.getByTestId('inbox-reply-kept').click()
    const reply = bell.getByTestId('inbox-reply-input')
    await expect(reply).toHaveValue('Friday')
    await reply.press('Enter')
    await expect.poll(() => app.evaluate(() => !!(globalThis as any).replyAgent.release)).toBe(true)
    await reply.press('Enter')
    await box.dispatchEvent('keydown', { key: 'Enter' })
    await agent.release()
    await expect(bell.getByTestId('inbox-reply-status')).toHaveAttribute('data-state', 'sent')
    expect(await agent.delivered()).toEqual([{ id: 'plain', text: 'Friday', target: undefined }])
})
