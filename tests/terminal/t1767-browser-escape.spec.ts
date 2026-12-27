import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import WebSocket from 'ws'
import { chat, conversation, mockAgent, resize, showChat, writeClaude } from './fixtures/starred'
import { chooseSidebarView, closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'

const SESSION = '17670000-0000-4000-8000-000000000001'
const PRIMARY = process.platform === 'darwin' ? 'Meta' : 'Control'
const pageTab = '[data-browser-page][data-active="true"]'
const browserTab = '[data-page-tab^="app:browser:"]'

function localPage(html: string | ((req: http.IncomingMessage) => string)) {
    return http.createServer((req, res) => {
        res.setHeader('Content-Type', 'text/html;charset=utf-8')
        res.end(typeof html === 'string' ? html : html(req))
    })
}

async function listen(server: http.Server): Promise<string> {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

function guest<T>(app: ElectronApplication, code: string): Promise<T> {
    return app.evaluate(({ webContents }, source) => {
        const current = webContents.getAllWebContents().find((entry) => entry.getType() === 'webview' && entry.getURL().endsWith('/preview'))
        return current?.executeJavaScript(source)
    }, code) as Promise<T>
}

async function escapeInGuest(app: ElectronApplication) {
    await app.evaluate(({ webContents }) => {
        const current = webContents.getAllWebContents().find((entry) => entry.getType() === 'webview' && entry.getURL().endsWith('/preview'))
        current?.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
        current?.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
    })
}

async function shotOfReturn(app: ElectronApplication, page: Page) {
    const folder = process.env.BROWSER_R2_SHOTS
    if (!folder) return
    for (const width of [1200, 900]) {
        await resize(app, width, 800)
        await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width)
        await page.screenshot({
            path: path.join(folder, `links-r2-back-${width}.png`),
            scale: 'css',
            mask: [page.getByText('Active Ports:', { exact: true }).locator('../..')],
            maskColor: '#1e1e20'
        })
    }
}

test('T1767 Browser Escape leaves page controls alone and returns to the same Chat with the Browser tab kept', async () => {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clim-t1767-')))
    const frame = localPage('<button id="frame">Cross-origin frame</button><script>document.addEventListener("keydown", e => { if (e.key === "Escape") parent.postMessage("frame kept Esc", "*") })</script>')
    const frameUrl = await listen(frame)
    const site = localPage(`<!doctype html><title>Project preview</title>
        <h1>Project preview</h1>
        <button id="plain">Preview button</button><button id="owned">Page Escape</button>
        <input id="field" value="Page text"><div id="editor" contenteditable="true">Editable text</div>
        <dialog id="dialog"><button id="inside">Dialog focus</button></dialog>
        <div id="custom-modal" aria-modal="true" hidden>Custom modal</div>
        <div id="custom-dialog" role="dialog" hidden>Custom dialog</div>
        <div id="custom-popover" popover="manual">Popover</div>
        <div id="custom-menu" role="menu" hidden>Custom menu</div>
        <div id="custom-list" role="listbox" hidden>Custom list</div>
        <div id="cookie-banner" role="dialog" hidden>Cookie notice</div>
        <div role="dialog" style="visibility:hidden">Hidden dialog</div>
        <div role="menu" style="position:fixed;left:-1500px">Off-screen menu</div>
        <iframe id="outside" src="${frameUrl}/frame"></iframe>
        <script>
        document.getElementById('owned').addEventListener('keydown', e => {
            if (e.key === 'Escape') e.preventDefault()
        })
        document.addEventListener('keydown', e => {
            const id = document.body.dataset.dismissOnEscape
            if (e.key !== 'Escape' || !id) return
            const overlay = document.getElementById(id)
            if (overlay.hasAttribute('popover')) overlay.hidePopover()
            else overlay.hidden = true
            delete document.body.dataset.dismissOnEscape
        })
        window.addEventListener('message', e => {
            if (e.origin === ${JSON.stringify(frameUrl)} && e.data === 'frame kept Esc') document.body.dataset.frameEscaped = 'yes'
        })
        </script>`)
    const url = (await listen(site)) + '/preview'
    let ctx: LaunchResult | undefined
    try {
        const claude = path.join(home, 'claude')
        const conversationId = conversation(7)
        const lines = Array.from({ length: 22 }, (_, index) =>
            index === 5 ? `See [project preview](${url}) for the change.` : `Project note ${index} `.repeat(14))
        const transcript = writeClaude(claude, home, conversationId, lines)
        ctx = await launchAppWithWorkspaces([{
            id: 't1767', name: 'Project workspace', path: home, sessions: [{
                id: SESSION, name: 'Project Chat', cliSessionId: conversationId, cliToolName: 'claude',
                cliCommand: mockAgent(path.join(home, 'bin'), transcript)
            }]
        }], {
            env: { HOME: home, CLIMANAGER_HOME: path.join(home, 'clim'), CLAUDE_CONFIG_DIR: claude, CODEX_HOME: path.join(home, 'codex') },
            settings: { showHomeWorkspace: false, showBots: false, controlApi: { enabled: true, port: 0 } }
        })
        const { app, page } = ctx
        await resize(app, 1200, 800)
        await chooseSidebarView(page, 'list')
        await showChat(page, SESSION)
        const composer = chat(page).getByTestId('chat-composer')
        await composer.fill('Keep this draft')
        const link = chat(page).getByRole('link', { name: 'project preview' })
        await link.scrollIntoViewIfNeeded()
        const scrollTop = () => chat(page).locator('.chat-scroll').evaluate((element) => element.scrollTop)
        const before = await scrollTop()

        await link.click({ modifiers: [PRIMARY] })
        const tab = page.locator(browserTab)
        await expect(tab).toHaveAttribute('data-active', 'true')
        await expect(tab).toContainText('Project preview')
        await page.keyboard.press('Escape')
        await expect(page.locator(pageTab)).toHaveCount(0)
        await expect(composer).toBeFocused()
        await expect(composer).toHaveValue('Keep this draft')
        expect(await scrollTop()).toBeCloseTo(before, 0)

        await tab.click()
        await expect(tab).toHaveAttribute('data-active', 'true')
        const login = page.locator('[data-browser-logins]')
        await login.click()
        await expect(page.locator('[data-browser-logins-panel]')).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(page.locator('[data-browser-logins-panel]')).toHaveCount(0)
        await expect(tab).toHaveAttribute('data-active', 'true')
        const address = page.locator('[data-browser-address]')
        await address.fill('127.0.0.1')
        await expect(page.locator('[role=listbox]')).toBeVisible()
        await address.press('Escape')
        await expect(page.locator('[role=listbox]')).toHaveCount(0)
        await expect(tab).toHaveAttribute('data-active', 'true')

        const viewport = page.locator('[data-browser-viewport]')
        const bounds = (await viewport.boundingBox())!
        await page.mouse.click(bounds.x + 35, bounds.y + 10)
        await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe('WEBVIEW')
        await escapeInGuest(app)
        await expect(page.locator(pageTab)).toHaveCount(0)
        await expect(composer).toBeFocused()
        await tab.click()
        await page.mouse.click(bounds.x + 35, bounds.y + 10)
        const focusGuest = (id: string) => guest(app, `document.getElementById(${JSON.stringify(id)}).focus()`)
        const staysOpen = async () => {
            await expect(tab).toHaveAttribute('data-active', 'true')
            await expect(page.locator(pageTab)).toBeVisible()
        }
        const focused = () => guest<string>(app, 'document.activeElement.id')
        await focusGuest('owned')
        await escapeInGuest(app)
        await staysOpen()
        for (const id of ['field', 'editor']) {
            await focusGuest(id)
            await escapeInGuest(app)
            await expect.poll(focused).not.toBe(id)
            await staysOpen()
        }
        await guest(app, 'document.getElementById("dialog").showModal()')
        await escapeInGuest(app)
        await expect.poll(() => guest(app, 'document.getElementById("dialog").open')).toBe(false)
        await staysOpen()
        for (const overlay of ['custom-modal', 'custom-dialog', 'custom-popover', 'custom-menu', 'custom-list']) {
            await focusGuest('plain')
            await guest(app, `(() => {
                const layer = document.getElementById(${JSON.stringify(overlay)})
                document.body.dataset.dismissOnEscape = layer.id
                if (layer.hasAttribute('popover')) layer.showPopover()
                else layer.hidden = false
            })()`)
            await escapeInGuest(app)
            await expect.poll(() => guest(app, `document.body.dataset.dismissOnEscape ?? null`)).toBeNull()
            await guest(app, 'new Promise(resolve => setTimeout(resolve, 40))')
            await staysOpen()
        }
        await guest(app, 'document.getElementById("cookie-banner").hidden = false')
        await escapeInGuest(app)
        await guest(app, 'new Promise(resolve => setTimeout(resolve, 40))')
        await staysOpen()
        await escapeInGuest(app)
        await expect(page.locator(pageTab)).toHaveCount(0)
        await expect(composer).toBeFocused()
        await tab.click()
        await page.mouse.click(bounds.x + 35, bounds.y + 10)
        await guest(app, 'document.getElementById("cookie-banner").hidden = true')
        await focusGuest('outside')
        await escapeInGuest(app)
        await expect.poll(() => guest(app, 'document.body.dataset.frameEscaped')).toBe('yes')
        await staysOpen()
        expect(await focused()).toBe('outside')
        await focusGuest('plain')

        await page.locator('[data-browser-pick]').click()
        await expect(page.locator('[data-browser-picking]')).toBeVisible()
        await page.locator('[data-browser-webview]').focus()
        await escapeInGuest(app)
        await expect(page.locator('[data-browser-picking]')).toHaveCount(0)
        await staysOpen()

        const discoveryPath = path.join(home, 'clim', 'control-api.json')
        await expect.poll(() => fs.existsSync(discoveryPath)).toBe(true)
        const discovery = JSON.parse(fs.readFileSync(discoveryPath, 'utf8')) as { url: string; token: string }
        const id = (await tab.getAttribute('data-page-tab'))!.split(':').at(-1)!
        const call = (method: string, suffix: string, body?: object) => fetch(`${discovery.url}/v1/browser/tabs/${id}${suffix}`, {
            method, headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Caller-Session': SESSION },
            body: body && JSON.stringify(body)
        })
        expect((await call('POST', '/press', { key: 'Escape' })).ok).toBe(true)
        await staysOpen()
        const endpoint = await (await call('POST', '/cdp')).json() as { endpoint: string }
        const socket = new WebSocket(endpoint.endpoint)
        try {
            await new Promise<void>((resolve, reject) => { socket.once('open', () => resolve()); socket.once('error', reject) })
            const response = new Promise<any>((resolve) => socket.once('message', (message) => resolve(JSON.parse(message.toString()))))
            socket.send(JSON.stringify({ id: 1, method: 'Input.dispatchKeyEvent', params: { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 } }))
            expect((await response).error).toBeUndefined()
            await staysOpen()
        } finally {
            socket.close()
        }
        await page.locator('[data-browser-take-back]').click()
        await expect(page.locator('[data-browser-in-use-strip]')).toHaveCount(0)

        await page.mouse.click(bounds.x + 35, bounds.y + 10)
        await focusGuest('plain')
        await guest(app, 'window.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape", bubbles:true}))')
        await staysOpen()
        await escapeInGuest(app)
        await expect(page.locator(pageTab)).toHaveCount(0)
        await expect(tab).toHaveCount(1)
        await expect(composer).toBeFocused()
        await expect(composer).toHaveValue('Keep this draft')
        expect(await scrollTop()).toBeCloseTo(before, 0)
        await shotOfReturn(app, page)
    } finally {
        if (ctx) await closeApp(ctx)
        for (const server of [site, frame]) {
            server.closeAllConnections()
            await new Promise<void>((resolve) => server.close(() => resolve()))
        }
        fs.rmSync(home, { recursive: true, force: true })
    }
})
