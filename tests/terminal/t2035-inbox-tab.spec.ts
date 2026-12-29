import { expect, test } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, REPO_ROOT, resizeMainWindow, termText, waitForBufferText } from './helpers'

const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
const agent = 't2035-editor'
const shell = 't2035-shell'
const conversation = '00000000-0000-4000-8000-000000002035'
const mock = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const requests = [
    'Please check the garden guide before I share the draft. The new cover shows the greenhouse in spring. Would you prefer this version or the winter illustration with the old oak tree?',
    'Ready to run the preview.',
    'Keep the short introduction?',
    'Sign in to the photo library.',
    'Review the autumn calendar.',
    'Which paper size should I use?',
    'Check the new caption.',
    'The proofs have arrived.',
    'Is the index complete?'
]

test('T2035 Inbox keeps the request beside its session, sends once and preserves the draft', async () => {
    test.setTimeout(90000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-tab-'))
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const transcript = path.join(home, 'claude', 'projects', project.replace(/[^A-Za-z0-9]/g, '-'), conversation + '.jsonl')
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.writeFileSync(transcript, '')
    const inbox = requests.map((text, i) => {
        const at = Date.now() - 60000 * (i + 1)
        return { id: 'r' + i, sessionId: i % 2 ? shell : agent, kind: ['review','other','question','login'][i % 4],
            text, at, createdAt: at, client: 'test', readAt: i > 5 ? at : undefined, url: i === 0 ? 'https://example.com/guide' : undefined }
    })
    const ctx = await launchAppWithWorkspaces([{ id: 'garden', name: 'Garden Press', path: project, sessions: [
        { id: agent, name: 'Garden guide', cliSessionId: conversation, cliToolName: 'claude', cliCommand: `node ${mock} --transcript ${transcript} --work-ms 300` },
        { id: shell, name: 'Print studio' }
    ] }], { settings: { showHomeWorkspace: false }, config: { inbox }, env: { CLIMANAGER_HOME: home, CLAUDE_CONFIG_DIR: path.join(home, 'claude') } })
    const { app, page } = ctx
    try {
        await waitForBufferText(page, agent, 'Claude Code (mock)', 20000)
        await resizeMainWindow(app, 1200, 800)
        const bell = page.getByTestId('inbox-button')
        const tab = page.locator('[data-page-tab="app:inbox"]')
        const panel = page.locator('[data-inbox-page] [data-session-peek]')
        const input = panel.getByTestId('chat-composer')
        const row = (i: number) => page.locator(`[data-inbox-request="r${i}"]`)
        await expect(bell).toHaveAttribute('data-unread', '6')
        await app.evaluate(({ ipcMain }) => {
            const viewed: string[] = []
            Object.assign(globalThis, { viewed })
            ipcMain.on('on-screen-sessions', (_, ids: string[]) => viewed.push(...ids))
        })
        await bell.click()
        const shots = process.env.T2035_SHOTS
        for (const width of [1200, 900, 640]) {
            await resizeMainWindow(app, width, 800)
            await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width)
            await expect(input).toBeVisible()
            if (width !== 640) {
                await expect(row(0)).toBeVisible()
                await expect.poll(async () => {
                    const list = await row(0).boundingBox()
                    const chat = await panel.boundingBox()
                    return !!list && !!chat && list.x + list.width <= chat.x
                }).toBe(true)
            } else {
                await expect(row(0)).toHaveCount(0)
                await expect(page.getByTestId('inbox-show-list')).toBeVisible()
            }
            if (shots) {
                await page.waitForTimeout(450)
                await page.screenshot({ path: path.join(shots, `inbox-after-${width}.png`) })
            }
            if (width === 640) {
                await page.getByTestId('inbox-show-list').click()
                await expect(page.locator('[data-inbox-list-drawer]')).toBeVisible()
                if (shots) await page.screenshot({ path: path.join(shots, 'inbox-after-640-list.png') })
                await expect(row(0)).toBeFocused()
                await page.keyboard.press('ArrowDown')
                await expect(row(1)).toBeFocused()
                await page.keyboard.press('ArrowUp')
                await page.keyboard.press('Enter')
                await expect(row(0)).toHaveCount(0)
            }
        }
        await resizeMainWindow(app, 1200, 800)
        await expect(panel.getByTestId('chat-thread-panel-close')).toHaveCount(0)
        await expect(panel.getByTestId('chat-thread-panel-resize')).toHaveCount(0)
        await expect(tab).toHaveAttribute('aria-selected', 'true')
        await row(0).click()
        await expect(panel).toHaveAttribute('data-session-peek', agent)
        await input.focus()
        const cdp = await page.context().newCDPSession(page)
        try {
            for (const key of ['Enter', 'Escape']) {
                await cdp.send('Input.imeSetComposition', { text: '봄', selectionStart: 1, selectionEnd: 1 })
                await page.keyboard.press(key)
                await expect(input).toBeFocused()
                await expect(tab).toHaveAttribute('aria-selected', 'true')
            }
            await cdp.send('Input.insertText', { text: '봄' })
        } finally {
            await cdp.detach()
        }
        await input.fill('Keep the spring cover')
        await input.press('Enter')
        await waitForBufferText(page, agent, 'ANSWER[1]: Keep the spring cover', 10000)
        await expect(bell).toHaveAttribute('data-unread', '6')
        await input.fill('Add the winter cover later')
        const emit = (rows: object[]) => app.evaluate(({ BrowserWindow }, list) => {
            for (const win of BrowserWindow.getAllWindows()) win.webContents.send('inbox', list)
        }, rows)
        await emit([{ ...inbox[1], id: 'new' }, ...inbox])
        await expect(bell).toHaveAttribute('data-unread', '7')
        await expect(input).toBeFocused()
        await expect(input).toHaveValue('Add the winter cover later')
        await expect(row(0)).toHaveAttribute('aria-pressed', 'true')
        await emit(inbox)
        await expect(bell).toHaveAttribute('data-unread', '6')
        if (shots) await page.screenshot({ path: path.join(shots, 'inbox-after-draft.png') })
        await input.press(mod + '+f')
        await expect(panel.getByTestId('chat-find-input')).toBeFocused()
        await page.keyboard.press('Escape')
        await expect(input).toBeFocused()
        await row(0).focus()
        await page.keyboard.press('ArrowDown')
        await expect(panel.locator('[data-session-peek-tail]')).toBeVisible()
        await expect(panel.locator('.shell-line input')).toBeVisible()
        await expect(panel.locator('.xterm')).toHaveCount(0)
        await page.keyboard.press('ArrowUp')
        await expect(input).toHaveValue('Add the winter cover later')
        await row(0).press(mod + '+f')
        const find = page.getByRole('textbox', { name: 'Find in inbox' })
        await expect(find).toBeFocused()
        await find.fill('preview   PRINT')
        await expect(page.locator('[data-inbox-request]')).toHaveCount(1)
        await expect(row(1)).toBeVisible()
        await find.fill('Print studio')
        await expect(row(0)).toHaveCount(0)
        await expect(input).toHaveValue('Add the winter cover later')
        expect(await app.evaluate(() => (globalThis as unknown as { viewed: string[] }).viewed)).toEqual([])
        await find.press('Escape')
        await expect(find).toHaveValue('')
        await bell.click()
        await expect(panel).toHaveCount(0)
        await tab.click()
        await expect(input).toHaveValue('Add the winter cover later')
        await page.locator('[data-page-tab-close="app:inbox"]').click()
        await bell.click()
        await expect(input).toHaveValue('Add the winter cover later')
        expect((await termText(page, agent)).match(/ANSWER\[\d+\]/g)).toEqual(['ANSWER[1]'])
        await expect(bell).toHaveAttribute('data-unread', '6')
        await row(1).click()
        await expect(panel).toHaveAttribute('data-session-peek', shell)
        await panel.focus()
        await page.keyboard.press(mod + '+w')
        await expect(page.locator(`[data-session-item="${shell}"]`)).toHaveCount(0)
        await expect(bell).toHaveAttribute('data-unread', '3')
        await expect(row(2)).toHaveAttribute('aria-pressed', 'true')
        await expect(panel).toHaveAttribute('data-session-peek', agent)
        await expect(input).toHaveValue('Add the winter cover later')
        await expect(tab).toHaveAttribute('aria-selected', 'true')
        await expect(page.locator(`[data-session-item="${agent}"]`).first()).toBeVisible()
        expect(ctx.pageErrors).toEqual([])
    } finally {
        await closeApp(ctx)
        fs.rmSync(home, { recursive: true, force: true })
    }
})

test('T2035 remote attempts survive the tab and never replace a newer choice', async () => {
    test.setTimeout(60000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-owner-'))
    const ctx = await launchAppWithWorkspaces([{ id: 'art', name: 'Illustrations', path: home,
        sessions: [{ id: shell, name: 'Sketches' }] }], { settings: { showHomeWorkspace: false }, env: { CLIMANAGER_HOME: home } })
    const { app, page } = ctx
    try {
        await resizeMainWindow(app, 1200, 800)
        const owner = { id: 'other', name: 'Orchard', direct: true, reachable: true, hostIds: [], older: false, asOf: null }
        const local = { id: 'local', sessionId: shell, text: 'Ready?', kind: 'question', at: Date.now() }
        const far = { ...local, id: 'far', sessionId: 'missing', sessionName: '봄 그림'.normalize('NFD'), owner }
        const closed = { ...local, id: 'closed', sessionId: 'gone' }
        const emit = (rows: object[]) => app.evaluate(({ BrowserWindow }, list) => {
            for (const win of BrowserWindow.getAllWindows()) win.webContents.send('inbox', list)
        }, rows)
        await app.evaluate(({ ipcMain }) => {
            let n = 0
            ipcMain.removeHandler('resources-macs')
            ipcMain.handle('resources-macs', () => ({ here: 'Meadow', others: [] }))
            ipcMain.removeHandler('shared-inbox-open')
            ipcMain.handle('shared-inbox-open', async (_, mac, id) => {
                if (mac !== 'other' || id !== 'missing') throw Error('Wrong destination')
                if (++n > 1) return { ok: true, value: id }
                await new Promise(resolve => setTimeout(resolve, 500))
                return { ok: false, message: 'Orchard is offline.' }
            })
        })
        const bell = page.getByTestId('inbox-button')
        await expect(bell).toBeVisible()
        await emit([far, local, closed])
        await expect(bell).toHaveAttribute('data-unread', '3')
        await bell.click()
        const open = page.getByRole('button', { name: 'Open it here' })
        const problem = page.getByTestId('inbox-owner-problem')
        const panel = page.locator('[data-inbox-page] [data-session-peek]')
        const find = page.getByRole('textbox', { name: 'Find in inbox' })
        await expect(find).toHaveCount(0)
        await emit([far, local, closed, ...Array.from({ length: 6 }, (_, i) => ({ ...local, id: 'extra-' + i }))])
        await find.fill('그림')
        await expect(page.locator('[data-inbox-request="far"]')).toBeVisible()
        await find.fill('ready orchard 봄')
        await expect(page.locator('[data-inbox-request]')).toHaveCount(1)
        await expect(page.locator('[data-inbox-request="far"]')).toBeVisible()
        await find.fill('meadow sketches')
        await expect(page.locator('[data-inbox-request="local"]')).toBeVisible()
        await expect(page.locator('[data-inbox-request="far"]')).toHaveCount(0)
        await find.fill('orchard')
        await expect(page.locator('[data-inbox-request]')).toHaveCount(1)
        await expect(page.locator('[data-inbox-request="far"]')).toBeVisible()
        await find.press('Escape')
        await emit([far, local, closed])
        await expect(find).toHaveCount(0)
        await open.click()
        await expect(open).toBeDisabled()
        await page.locator('[data-page-tab-close="app:inbox"]').click()
        await bell.click()
        await expect(problem).toHaveText('Orchard is offline.')
        await open.click()
        await page.locator('[data-inbox-request="local"]').click()
        await expect(panel).toHaveAttribute('data-session-peek', shell)
        await emit([far, closed, { ...local, readAt: Date.now() }])
        await expect(bell).toHaveAttribute('data-unread', '2')
        await expect(panel).toHaveAttribute('data-session-peek', shell)
        await emit([far, closed])
        await expect(page.getByText('This session is closed')).toBeVisible()
        await expect(panel).toHaveCount(0)
        await page.locator('[data-inbox-request="far"]').click()
        await expect(problem).toContainText('did not come up here', { timeout: 8000 })
        await expect(open).toBeEnabled()
        await expect(bell).toHaveAttribute('data-unread', '2')
        expect(ctx.pageErrors).toEqual([])
    } finally {
        await closeApp(ctx)
        fs.rmSync(home, { recursive: true, force: true })
    }
})
