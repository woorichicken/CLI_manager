import { expect, test as base } from '@playwright/test'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { conversation, mockAgent, resize, writeClaude } from './fixtures/starred'
import { chooseSidebarView, closeApp, launchAppWithWorkspaces, openLoopTab, type LaunchResult } from './helpers'

const test = base.extend<{ demo: LaunchResult & { home: string; id: string; url: string } }>({
    demo: async ({}, use) => {
        const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clim-t2068-')))
        const server = http.createServer((_, res) => {
            res.setHeader('Content-Type', 'text/html')
            res.end('<title>Project preview</title><h1>Project preview</h1><p>Release notes</p>')
        })
        let ctx: LaunchResult | undefined
        try {
            await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
            const address = server.address()
            if (!address || typeof address === 'string') throw new Error('Missing local server')
            const url = `http://127.0.0.1:${address.port}/preview`
            const claude = path.join(home, 'claude')
            const id = conversation(68)
            const transcript = writeClaude(claude, home, id, [
                'Can I see the release notes?', ...Array.from({ length: 21 }, (_, i) => i === 12 ? `[Project preview](${url})` : i === 20 ? `[Latest preview](${url})` : `Review item ${i + 1}`)
            ])
            const now = Date.now()
            ctx = await launchAppWithWorkspaces([{ id: 'demo', name: 'Demo', path: home, sessions: [
                { id, name: 'Release notes', cliSessionId: id, cliToolName: 'claude', cliCommand: mockAgent(path.join(home, 'bin'), transcript) }
            ] }], { env: { HOME: home, CLIMANAGER_HOME: path.join(home, 'clim'), CLAUDE_CONFIG_DIR: claude, CODEX_HOME: path.join(home, 'codex') }, settings: {
                showHomeWorkspace: false, controlApi: { enabled: true, port: 0 }
            }, config: {
                autocrons: [{ id: 'job', name: 'Preview', enabled: false, schedule: '0 8 * * 0', mode: 'new', template: 'chat', cwd: home,
                    prompt: 'preview', missed: { policy: 'once', withinMinutes: 360 }, createdAt: now, updatedAt: now, createdBy: 'app' }],
                autocronRuns: [{ id: 'run', cronId: 'job', plannedAt: now, at: now, trigger: 'manual', status: 'started', missedCount: 0, sessionId: id }]
            } })
            const { page, app } = ctx
            page.setDefaultTimeout(6500)
            await resize(app, 1440, 900)
            await chooseSidebarView(page, 'folders')
            await use({ ...ctx, id, home, url })
        } finally {
            server.close()
            if (ctx) await closeApp(ctx)
            fs.rmSync(home, { recursive: true, force: true })
        }
    }
})

async function openWork({ page, id }: LaunchResult & { id: string }) {
    await page.getByTestId('sidebar-view-menu').click()
    await page.locator('[data-view-tab="board"]').click()
    const work = page.locator('[data-board-page]')
    await work.locator('[data-work-view="list"]').click()
    await work.locator(`[data-board-card="${id}"]`).first().click()
    const peek = work.locator(`[data-session-peek="${id}"]`)
    const link = peek.getByRole('link', { name: 'Project preview' })
    const browser = page.locator('[data-browser-page][data-active]')
    const webTabs = page.locator('[data-page-tab^="app:browser:"]')
    const open = async () => {
        await link.click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] })
        await expect(browser).toBeVisible()
    }
    return { work, peek, link, browser, webTabs, open }
}

test('T2068 sidebar background and one Escape return to the same Work chat', async ({ demo }) => {
    const { page } = demo
    const { open, browser, peek } = await openWork(demo)
    await open()
    await page.getByTestId('sidebar-workspace-list').click({ position: { x: 30, y: 310 } })
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true)
    await page.keyboard.press('Escape')
    await expect(browser).toHaveCount(0)
    await expect(peek).toBeVisible()
})

test('T2068 Autocron Chat stops checking sessions under Browser', async ({ demo }) => {
    const { page, app } = demo
    await openLoopTab(page)
    await page.getByTestId('loop-tab-autocron').click()
    await page.getByTestId('autocron-view-chat').click()
    const chat = page.getByTestId('autocron-chat')
    const link = chat.getByRole('link', { name: 'Project preview' })
    await expect(link).toBeVisible()
    await app.evaluate(({ ipcMain }) => {
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
        const read = handlers.get('get-workspaces')!
        const counts = globalThis as unknown as { reads: number }
        counts.reads = 0
        handlers.set('get-workspaces', (...args) => {
            counts.reads++
            return read(...args)
        })
    })
    const reads = () => app.evaluate(() => (globalThis as unknown as { reads: number }).reads)
    await expect.poll(reads).toBeGreaterThan(0)
    await link.click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] })
    const browser = page.locator('[data-browser-page][data-active]')
    await expect(browser).toBeVisible()
    const start = await reads()
    await page.waitForTimeout(3300)
    expect(await reads() - start).toBe(0)
    await browser.focus()
    const loop = page.locator('[data-loop-page][data-active]')
    await page.keyboard.down('Escape')
    await expect(loop).toBeVisible()
    await loop.focus()
    await page.keyboard.down('Escape')
    await page.keyboard.up('Escape')
    await expect(loop).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(loop).toHaveCount(0)
})

test('T2068 Inbox survives a held Escape until the next press', async ({ demo, request }) => {
    const { page, home, id } = demo
    const api = JSON.parse(fs.readFileSync(path.join(home, 'clim', 'control-api.json'), 'utf8'))
    const response = await request.post(api.url + '/v1/inbox', {
        headers: { Authorization: `Bearer ${api.token}`, 'X-Client-Name': 't2068' },
        data: { sessionId: id, kind: 'review', text: 'Check the preview' }
    })
    expect(response.ok()).toBe(true)
    await page.getByTestId('inbox-button').first().click()
    const inbox = page.locator('[data-inbox-page][data-active]')
    await inbox.getByRole('link', { name: 'Project preview' }).click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] })
    await page.locator('[data-browser-page][data-active]').focus()
    await page.keyboard.down('Escape')
    await expect(inbox).toBeFocused()
    await page.keyboard.down('Escape')
    await page.keyboard.up('Escape')
    await expect(inbox).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(inbox).toHaveCount(0)
})

test('T2068 pressing the front web tab again wins over a late bot', async ({ demo }) => {
    const { page, app, id } = demo
    const { open, browser, webTabs, peek } = await openWork(demo)
    await open()
    await page.evaluate(() => window.api.createBot('editor'))
    const bot = page.locator('[data-sidebar-bot="editor"] [data-sidebar-bot-row]')
    await expect(bot).toBeVisible()
    await app.evaluate(({ ipcMain }, sessionId) => {
        ipcMain.removeHandler('open-bot')
        ipcMain.handle('open-bot', () => new Promise(resolve => {
            Object.assign(globalThis, { finishOpening: () => resolve({ ok: true, sessionId, status: 'opened' }) })
        }))
    }, id)
    await bot.click()
    await expect(bot).toHaveAttribute('aria-busy', 'true')
    await webTabs.click()
    await app.evaluate(() => (globalThis as unknown as { finishOpening(): void }).finishOpening())
    await expect(bot).not.toHaveAttribute('aria-busy', 'true')
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    await expect(browser).toBeVisible()
    await browser.focus()
    await page.keyboard.press('Escape')
    await expect(peek).toBeVisible()
})

test('T2068 Open in App returns focus to Work when the old link is gone', async ({ demo }) => {
    const { work, link, browser, peek } = await openWork(demo)
    await link.focus()
    await link.click({ button: 'right' })
    const item = demo.page.getByRole('menuitem', { name: 'Open in App' })
    await item.focus()
    await item.press('Enter')
    await expect(browser).toBeVisible()
    await demo.page.locator('[data-browser-button]').click()
    await expect(peek).toBeVisible()
    await expect(work).toBeFocused()
})

test('T2068 an agent opening and closing a foreground tab keeps the Work chat', async ({ demo, request }) => {
    const { page, home, id, url } = demo
    const { open, browser, peek } = await openWork(demo)
    await open()
    const api = JSON.parse(fs.readFileSync(path.join(home, 'clim', 'control-api.json'), 'utf8'))
    const headers = { Authorization: `Bearer ${api.token}`, 'X-Client-Name': 't2068', 'X-Caller-Session': id }
    const tabs = api.url + '/v1/browser/tabs'
    const response = await request.post(tabs, { headers, data: { url, activate: true } })
    expect(response.status()).toBe(201)
    const tab = (await response.json()).id
    const guest = browser.locator(`[data-browser-webview="${tab}"]`)
    await expect(guest).toBeVisible()
    expect((await request.delete(tabs + '/' + tab, { headers })).ok()).toBe(true)
    await expect(guest).toHaveCount(0)
    await browser.focus()
    await page.keyboard.press('Escape')
    await expect(peek).toBeVisible()
})

test('T2068 selecting C then B before the reply leaves B in front', async ({ demo }) => {
    const { page } = demo
    const { open, webTabs } = await openWork(demo)
    await page.evaluate(() => window.api.browser.open('about:blank'))
    await open()
    await expect(webTabs).toHaveCount(2)
    const active = page.locator('[data-browser-tab][data-active]')
    const b = await active.getAttribute('data-browser-tab')
    const selected = await page.evaluate(async () => {
        // Both clicks run in one turn, before the renderer can receive C's state.
        const b = document.querySelector<HTMLElement>('[data-browser-tab][data-active]')!
        document.querySelector<HTMLElement>('[data-browser-tab]:not([data-active])')!.click()
        b.click()
        return (await window.api.browser.state()).ok?.activeId
    })
    expect(selected).toBe(b)
    await expect(active).toHaveAttribute('data-browser-tab', b!)
})

test('T2068 pressing the same Browser tab again keeps the return page', async ({ demo }) => {
    const { open, browser, webTabs, peek } = await openWork(demo)
    await open()
    await webTabs.click()
    await webTabs.dblclick()
    const name = webTabs.locator('[data-session-tab-rename]')
    await name.fill('Preview tab')
    await name.press('Enter')
    await expect(webTabs).toContainText('Preview tab')
    await browser.focus()
    await demo.page.keyboard.press('Escape')
    await expect(peek).toBeVisible()
})

for (const name of ['board', 'map']) {
    test(`T2068 ${name} reopens the same chat with the draft and both scroll positions`, async ({ demo }) => {
        const { page, id, app } = demo
        await page.getByTestId('sidebar-view-menu').click()
        await page.locator(`[data-view-tab="${name}"]`).click()
        const root = page.locator(`[data-${name}-page]`)
        if (name === 'board') await root.locator('[data-work-view="list"]').click()
        await root.locator(name === 'board' ? `[data-board-card="${id}"]` : '[data-map-node]').first().click()
        const panel = root.locator(`[data-session-peek="${id}"]`)
        const input = panel.getByTestId('chat-composer')
        const draft = `Review notes in ${name}`
        await input.fill(draft)
        const scroll = panel.locator('.chat-scroll')
        const top = () => scroll.evaluate(el => el.scrollTop)
        const bottomGap = () => scroll.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)
        await app.evaluate(({ ipcMain }) => {
            const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
            const read = handlers.get('conversation-get')!
            const counts = globalThis as unknown as { reads: number }
            counts.reads = 0
            handlers.set('conversation-get', (...args) => {
                if (!args[3]) counts.reads++
                return read(...args)
            })
        })
        const reads = () => app.evaluate(() => (globalThis as unknown as { reads: number }).reads)
        for (const bottom of [false, true]) {
            const link = panel.getByRole('link', { name: bottom ? 'Latest preview' : 'Project preview' })
            await link.evaluate((el, last) => el.scrollIntoView({ block: last ? 'end' : 'center' }), bottom)
            if (bottom) await scroll.evaluate(el => { el.scrollTop = el.scrollHeight })
            await expect(link).toBeInViewport()
            const before = await top()
            expect(before).toBeGreaterThan(0)
            if (bottom) expect(await bottomGap()).toBeLessThanOrEqual(1)
            else expect(await bottomGap()).toBeGreaterThan(100)
            await link.click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] })
            await page.locator('[data-browser-page][data-active]').focus()
            await expect(panel).toHaveCount(0)
            const start = await reads()
            await app.evaluate(({ BrowserWindow }, sessionId) => {
                BrowserWindow.getAllWindows()[0].webContents.send('conversation-changed', { sessionId, revision: 100 })
            }, id)
            await page.waitForTimeout(300)
            expect(await reads()).toBe(start)
            await page.keyboard.down('Escape')
            await expect(root).toBeFocused()
            await page.keyboard.down('Escape')
            await page.keyboard.up('Escape')
            await expect(link).toBeVisible()
            await expect(input).toHaveValue(draft)
            await expect(root).toBeFocused()
            await expect.poll(reads).toBeGreaterThan(start)
            if (bottom) await expect.poll(bottomGap).toBeLessThanOrEqual(1)
            else await expect.poll(top).toBe(before)
            console.log(name, { bottom, before, after: await top(), gap: await bottomGap() })
        }
        await page.keyboard.press('Escape')
        await expect(panel).toHaveCount(0)
    })
}

test('T2068 a link returns to Work once, with the same chat, scroll and keyboard', async ({ demo }) => {
    const { page, app, url, id } = demo
    const { work, peek, link, browser, webTabs, open } = await openWork(demo)
    const shot = async (name: string) => {
        if (process.env.T2068_SHOTS) await page.screenshot({ path: path.join(process.env.T2068_SHOTS, name + '.png'), scale: 'css',
            mask: [page.getByText('Active Ports:', { exact: true }).locator('../..')], maskColor: '#1e1e20' })
    }
    await link.evaluate(el => el.scrollIntoView({ block: 'center' }))
    const scroll = () => link.evaluate(el => el.closest('.chat-scroll')!.scrollTop)
    const before = await scroll()
    expect(before).toBeGreaterThan(0)
    await link.focus()
    await shot('work')
    expect(await scroll()).toBe(before)
    await open()
    await expect(webTabs).toContainText('Project preview')
    await expect(browser.getByRole('button', { name: 'Back', exact: true })).toBeDisabled()
    await browser.locator('[data-browser-viewport]').click()
    await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe('WEBVIEW')
    await shot('browser')
    await page.evaluate(() => {
        window.addEventListener('keydown', e => { document.body.dataset.repeat = String(e.repeat) }, { capture: true, once: true })
    })
    await app.evaluate(({ webContents }, url) => {
        const guest = webContents.getAllWebContents().find(w => w.getType() === 'webview' && w.getURL() === url)!
        guest.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
    }, url)
    await expect(browser).toHaveCount(0)
    await expect(work).toBeFocused()
    await app.evaluate(({ BrowserWindow }) => {
        const host = BrowserWindow.getAllWindows()[0].webContents
        host.sendInputEvent({ type: 'keyDown', keyCode: 'Escape', modifiers: ['isautorepeat'] })
        host.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
    })
    await expect(page.locator('body')).toHaveAttribute('data-repeat', 'true')
    await expect(peek).toBeVisible()
    await expect.poll(scroll).toBe(before)
    await expect.poll(() => work.evaluate(el => el.contains(document.activeElement))).toBe(true)
    await expect(work).toBeFocused()
    await shot('returned')
    await open()
    await page.locator('[data-page-tab="app:board"]').click()
    await webTabs.last().click()
    await expect(browser).toBeVisible()
    await browser.focus()
    await page.keyboard.press('Escape')
    await expect(browser).toHaveCount(0)
    await expect(work).toBeHidden()
    await page.locator('[data-page-tab="app:board"]').click()
    await work.locator(`[data-board-card="${id}"]`).first().click()
    await open()
    await page.locator('[data-page-tab-close="app:board"]').click()
    await browser.focus()
    await page.keyboard.press('Escape')
    await expect(browser).toHaveCount(0)
    await expect(work).toHaveCount(0)
})

for (const via of ['header', 'Escape', 'Escape before leaving the window']) {
    test(`T2068 returning via ${via} leaves repeated Escape to the session terminal`, async ({ demo }) => {
        const { page, app, id, url } = demo
        await page.locator(`[data-session-item="${id}"]`).first().click()
        await page.getByTestId('view-toggle-terminal').locator('visible=true').first().click()
        const { work, browser, webTabs, open } = await openWork(demo)
        await open()
        const repeatReachesWork = () => work.evaluate(el => el.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Escape', repeat: true, cancelable: true })
        ))
        if (via === 'header') {
            await page.locator('[data-browser-button]').click()
            await expect(work).toBeVisible()
            expect.soft(await repeatReachesWork()).toBe(true)
            await webTabs.click()
            await expect(webTabs).toContainText('Project preview')
            await browser.locator('[data-browser-viewport]').click()
            await app.evaluate(async ({ webContents }, url) => {
                const guest = webContents.getAllWebContents().find(w => w.getType() === 'webview' && w.getURL() === url)!
                await guest.executeJavaScript(`window.addEventListener('keydown', e => {
                    if (e.key === 'Escape') { e.preventDefault(); document.title = 'Handled Escape' }
                })`)
                guest.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
            }, url)
            await expect(webTabs).toContainText('Handled Escape')
            await expect(browser).toBeVisible()
        } else {
            await browser.focus()
            await page.keyboard.down('Escape')
            await expect(work).toBeFocused()
            if (via !== 'Escape') {
                await page.evaluate(() => { window.dispatchEvent(new Event('blur')) })
                expect.soft(await repeatReachesWork()).toBe(true)
            }
        }
        // No keyup reached the app. Observe xterm's actual write after switching away.
        await page.locator(`[data-session-tab="${id}"]`).first().click()
        const input = page.locator(`[data-session-id="${id}"] .xterm-helper-textarea`).first()
        await input.focus()
        await expect(input).toBeFocused()
        await app.evaluate(({ BrowserWindow, ipcMain }, id) => {
            const escapes: string[] = []
            Object.assign(globalThis, { escapes })
            ipcMain.on('terminal-input', (_, target, data) => {
                if (target === id && data === '\x1b') escapes.push(data)
            })
            const host = BrowserWindow.getAllWindows()[0].webContents
            host.sendInputEvent({ type: 'keyDown', keyCode: 'Escape', modifiers: ['isautorepeat'] })
            host.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
        }, id)
        await expect.poll(() => app.evaluate(() => (globalThis as typeof globalThis & { escapes: string[] }).escapes)).toEqual(['\x1b'])
    })
}
