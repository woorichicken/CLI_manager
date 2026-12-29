import { expect } from '@playwright/test'
import { workTest as test } from './fixtures/work-list'
import type { LaunchResult } from './helpers'

const sessionId = 'review'
const request = { id: 'req', sessionId, at: 42, kind: 'question', text: 'Ready?' }
const turn = '[data-work-turn="review"]'
const box = ({ page }: LaunchResult) => page.locator(turn).getByTestId('inbox-reply-input')
const reply = async (work: LaunchResult, words = '일정') => {
    await work.page.locator(turn + ' [data-work-turn-reply]').click()
    await box(work).fill(words)
    await box(work).evaluate(el => { (window as any).original = el })
}

async function emit({ app }: LaunchResult, channel: string, data: unknown) {
    await app.evaluate(({ BrowserWindow }, { channel, data }) => {
        for (const w of BrowserWindow.getAllWindows()) w.webContents.send(channel, data)
    }, { channel, data })
}

function status(work: LaunchResult, state: string) {
    return emit(work, 'session-screen-status', { enabled: true, running: true, reset: false,
        changes: [{ sessionId, state, unseenSince: Date.now(), question: 'Choose one' }] })
}

async function stillTyping(work: LaunchResult, words = '일정') {
    await expect(box(work)).toHaveValue(words, { timeout: 1200 })
    await expect(box(work)).toBeFocused()
    expect(await box(work).evaluate(el => el === (window as any).original)).toBe(true)
}

test('T1887 a new completion and a new remote conversation preserve the composing textarea', async ({ work }) => {
    await reply(work)
    const cdp = await work.page.context().newCDPSession(work.page)
    try {
        await cdp.send('Input.imeSetComposition', { text: '표', selectionStart: 1, selectionEnd: 1 })
        await status(work, 'done')
        await expect(work.page.locator('[data-work-bot="Studio Mac/review"]')).toHaveAttribute('data-state', 'done')
        await stillTyping(work, '일정표')
        await emit(work, 'remote-conversation', [{ sessionId, conversation: { agent: 'opencode', id: 'replacement' } }])
        await cdp.send('Input.insertText', { text: '표' })
        await work.page.keyboard.insertText(' 확인')
        await work.page.keyboard.press('d')
        await stillTyping(work, '일정표 확인d')
    } finally { await cdp.detach() }
})

test('T1887 an incoming request leaves the finished reply in place, and reading it keeps the separate request reply', async ({ work }) => {
    await reply(work)
    await emit(work, 'inbox', [request])
    const row = work.page.locator(turn + '[data-turn-kind="request"]')
    await expect(row).toBeVisible()
    await stillTyping(work)
    await row.locator('[data-work-turn-reply]').click()
    await row.getByTestId('inbox-reply-input').fill('요청 답')
    await emit(work, 'inbox', [{ ...request, readAt: 100 }])
    await expect(work.page.locator(turn + '[data-turn-kind="finished"]')).toBeVisible()
    await expect(row.getByTestId('inbox-reply-input')).toBeFocused()
    await emit(work, 'inbox', [])
    await expect(row.getByTestId('inbox-reply-input')).toHaveValue('요청 답')
    await expect(work.page.locator(turn + '[data-turn-kind="finished"] textarea')).toHaveValue('일정')
})

test('T1887 reading a request while composing leaves its reply focused', async ({ work }) => {
    await emit(work, 'inbox', [request])
    await expect(work.page.locator(turn + '[data-turn-kind="request"]')).toBeVisible()
    await reply(work)
    await emit(work, 'inbox', [{ ...request, readAt: 100 }])
    await expect(work.page.locator(turn + '[data-turn-kind="finished"]')).toBeVisible()
    await stillTyping(work)
})

test('T1887 a different remote conversation leaves the editor and keyboard in place', async ({ work }) => {
    await reply(work)
    await emit(work, 'remote-conversation', [{ sessionId, conversation: { agent: 'opencode', id: 'replacement' } }])
    await work.page.keyboard.press('d')
    await stillTyping(work, '일정d')
})

test('T1887 starting work keeps the unfinished reply', async ({ work }) => {
    await reply(work, 'question')
    await status(work, 'working')
    await expect(work.page.locator('[data-work-bot="Studio Mac/review"]')).toHaveAttribute('data-state', 'working')
    await stillTyping(work, 'question')
})

test('T1887 a question during a refused send and a later completion keep the words', async ({ work }) => {
    await reply(work, 'question')
    await work.app.evaluate(({ ipcMain, BrowserWindow }) => {
        const handlers = (ipcMain as any)._invokeHandlers
        const send = handlers.get('chat-send')
        handlers.set('chat-send', (...args: unknown[]) => {
            const changes = [{ sessionId: 'review', state: 'waiting', question: 'Choose one' }]
            for (const w of BrowserWindow.getAllWindows()) w.webContents.send('session-screen-status', { enabled: true, running: true, reset: false, changes })
            return send(...args)
        })
    })
    await box(work).press('Enter')
    await expect(work.page.locator('[data-work-question="review"]')).toBeVisible()
    await expect(work.page.locator(turn).getByRole('status')).toContainText('Blocked by question')
    await stillTyping(work, 'question')
    await status(work, 'done')
    await stillTyping(work, 'question')
})

test('T1887 a shell that exits still leaves the draft open for copying', async ({ work }) => {
    await reply(work)
    await work.app.evaluate(({ ipcMain }) => {
        const handlers = (ipcMain as any)._invokeHandlers
        const peek = handlers.get('peek-sessions')
        handlers.set('peek-sessions', async (...args: unknown[]) => (await peek(...args)).map((r: any) => r.sessionId === 'review' ? { ...r, state: 'exited' } : r))
    })
    await expect(work.page.locator('[data-work-bot="Studio Mac/review"]')).toContainText('Exited', { timeout: 6500 })
    await stillTyping(work)
    await expect(work.page.locator(turn).getByTestId('inbox-reply-send')).toBeDisabled()
    await box(work).press('Escape')
    await work.page.locator(turn).getByTestId('inbox-reply-kept').click()
    await expect(box(work)).toHaveValue('일정')
})

test('T1887 a session leaving the list keeps its draft across closing Work and returning on the same Mac', async ({ work }) => {
    const change = { sessionId, workspaceId: 'demo' }
    await reply(work)
    await emit(work, 'control-api-session', { ...change, type: 'closed' })
    await expect(work.page.locator('[data-board-card="review"]')).toHaveCount(0)
    await stillTyping(work)
    await expect(work.page.locator(turn).getByTestId('inbox-reply-send')).toBeDisabled()
    await box(work).press('Escape')
    await work.page.keyboard.press(process.platform === 'darwin' ? 'Meta+w' : 'Control+w')
    await expect(work.page.locator('[data-board-page][data-active]')).toHaveCount(0)
    await work.page.getByTestId('sidebar-view-menu').click()
    await work.page.locator('[data-view-tab="board"]').click()
    await work.page.locator(turn).getByTestId('inbox-reply-kept').click()
    await expect(box(work)).toHaveValue('일정')
    const session = { id: sessionId, name: 'review', remote: { host: 'studio-mac', via: 'daemon', hostOwned: true, conversation: { agent: 'opencode', id: sessionId } } }
    await emit(work, 'control-api-session', { ...change, type: 'opened', session })
    await expect(work.page.locator(turn).getByTestId('inbox-reply-send')).toBeEnabled()
    await expect(box(work)).toHaveValue('일정')
})

test('T1887 another window reading a request leaves the bell reply above the fold while editing', async ({ work }) => {
    const { page } = work
    await emit(work, 'inbox', [request])
    await reply(work, '답')
    await page.locator('[data-testid="inbox-button"][data-inbox-placement="sidebar"]').click()
    const parent = page.getByTestId('inbox-page')
    await parent.getByTestId('inbox-reply-kept').click()
    const input = parent.getByTestId('inbox-reply-input')
    await input.fill('답')
    await emit(work, 'inbox', [{ ...request, readAt: 100 }])
    await expect(parent.getByTestId('inbox-mark-all-read')).toBeDisabled()
    await expect(input).toBeFocused({ timeout: 1500 })
    await page.keyboard.press('d')
    await expect(input).toHaveValue('답d')
    await input.press('Escape')
    await expect(parent.getByTestId('inbox-read-toggle')).toHaveAttribute('aria-expanded', 'true')
    await parent.getByTestId('inbox-reply-kept').click()
    await expect(input).toHaveValue('답d')
})
