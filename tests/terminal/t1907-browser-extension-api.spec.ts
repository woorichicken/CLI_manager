import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { BROWSER_PARTITION, PRIVATE_BROWSER_PARTITION } from '../../src/shared/browser'
import { closeApp, launchAppWithWorkspaces } from './helpers'

test('T1907 — extension settings, permissions, cookie stores and navigation respect private tabs', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clim-extension-api-'))
    const source = path.join(root, 'fixture')
    fs.mkdirSync(source)
    fs.writeFileSync(path.join(source, 'manifest.json'), JSON.stringify({
        name: 'Toolbar API fixture', version: '1', manifest_version: 3,
        permissions: ['cookies'],
        host_permissions: ['http://127.0.0.1/*'],
        optional_host_permissions: ['http://localhost/*'],
        action: { default_popup: 'popup.html' }
    }))
    fs.writeFileSync(path.join(source, 'popup.html'), '<title>Toolbar API popup</title>')
    let secondLoads = 0
    const server = http.createServer((request, response) => {
        if (request.url === '/second') secondLoads++
        response.setHeader('Content-Type', 'text/html')
        response.setHeader('Cache-Control', 'no-store')
        response.end('<title>Fixture</title>')
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
    const ctx = await launchAppWithWorkspaces([{ id: 'toolbar-api', name: 'Toolbar API', path: root, sessions: [] }], {
        noTerminals: true,
        settings: { showHomeWorkspace: false },
        env: {
            HOME: root, CLIMANAGER_HOME: path.join(root, 'clim'), CLAUDE_CONFIG_DIR: path.join(root, '.claude'),
            CODEX_HOME: path.join(root, '.codex'), CLIMANAGER_TEST_EXTENSION_FOLDER: source
        }
    })
    try {
        const { app, page } = ctx
        await page.locator('[data-browser-button]').click()
        await page.evaluate(async () => {
            const run = window.api.browser.extensions
            const choice = await run('choose')
            if (!choice.ok?.review) throw Error(choice.error)
            for (const action of ['enable', 'popup'] as const) {
                const result = await run(action, choice.ok.review.id)
                if (result.error) throw Error(result.error)
            }
        })
        await expect(page.locator('[data-browser-private-lock]')).toBeVisible()
        await page.evaluate(async url => {
            const browser = window.api.browser
            const tab = (await browser.state()).ok!.tabs.find(tab => tab.isPrivate)!
            const result = await browser.navigate(tab.id, url)
            if (result.error) throw Error(result.error)
        }, base + '/first')
        const ids = await app.evaluate(({ session, webContents }, partitions) => {
            const guest = (partition: string) => webContents.getAllWebContents().find(w =>
                w.getType() === 'webview' && w.session === session.fromPartition(partition))!
            return { private: guest(partitions.personal).id, ordinary: guest(partitions.ordinary).id }
        }, { personal: PRIVATE_BROWSER_PARTITION, ordinary: BROWSER_PARTITION })
        const popup = (code: string) => app.evaluate(({ webContents }, js) =>
            webContents.getAllWebContents().find(w => w.getTitle() === 'Toolbar API popup')!.executeJavaScript(js), code)
        const address = () => app.evaluate(({ webContents }, id) => webContents.fromId(id)?.getURL(), ids.private)
        const navigate = async (url: string) => {
            await popup(`chrome.tabs.update(${ids.private}, {url: ${JSON.stringify(url)}})`)
            await expect.poll(address).toBe(url)
        }
        await expect.poll(address).toBe(base + '/first')
        await navigate(base + '/second')
        const result = await popup(`(async () => {
            const { action, cookies, permissions, tabs } = chrome
            const results = {}
            const read = async (name, call) => {
                try { results[name] = await call() }
                catch (error) { results[name] = error.message }
            }
            const optional = { origins: ['http://localhost/*'] }
            await read('settings', () => action.getUserSettings())
            await read('request', () => permissions.request(optional))
            await read('remove', () => permissions.remove({permissions: ['cookies']}))
            await read('optional', () => permissions.contains(optional))
            await read('required', () => permissions.contains({permissions: ['cookies']}))
            await read('stores', () => cookies.getAllCookieStores())
            await read('tabs', async () => (await tabs.getAllInWindow()).map(tab => tab.id))
            await read('callback', () => new Promise(resolve => action.getUserSettings(result => {
                resolve(chrome.runtime.lastError?.message ?? result)
            })))
            return results
        })()`)
        expect(result).toEqual({
            settings: { isOnToolbar: true }, callback: { isOnToolbar: true },
            request: false, remove: false, optional: false, required: true,
            stores: [{ id: '0', tabIds: [ids.private] }], tabs: [ids.private]
        })
        await popup(`chrome.tabs.goBack(${ids.private})`)
        await expect.poll(address).toBe(base + '/first')
        await popup(`chrome.tabs.goForward(${ids.private})`)
        await expect.poll(address).toBe(base + '/second')
        const beforeReload = secondLoads
        await popup('chrome.tabs.reload({bypassCache: true})')
        await expect.poll(() => secondLoads).toBeGreaterThan(beforeReload)
        for (const method of ['reload', 'goBack', 'goForward']) {
            await expect(popup(`chrome.tabs.${method}(${ids.ordinary})`)).rejects.toThrow('Extension request denied')
        }
        await page.locator('[data-browser-tab]').first().click()
        await expect(page.locator('[data-browser-private-lock]')).toHaveCount(0)
        await expect.poll(() => popup('chrome.action.getUserSettings()')).toEqual({ isOnToolbar: false })

        const front = async () => page.evaluate(async () => (await window.api.browser.state()).ok!.activeId)
        const ordinary = await front()
        const backgroundUrl = base + '/background'
        const created = await popup(`chrome.tabs.create({ active: false, url: ${JSON.stringify(backgroundUrl)} })`)
        expect(created.active).toBe(false)
        const background = await page.evaluate(async url => (await window.api.browser.state()).ok!.tabs.find(tab => tab.url === url), backgroundUrl)
        expect(background?.isPrivate).toBe(true)
        expect(await front()).toBe(ordinary)
        await expect(page.locator(`[data-browser-tab="${background!.id}"]`)).toHaveAttribute('aria-selected', 'false')
        const selected = await popup(`chrome.tabs.update(${created.id}, { active: true })`)
        expect(selected.active).toBe(true)
        await expect(page.locator(`[data-browser-tab="${background!.id}"]`)).toHaveAttribute('aria-selected', 'true')
        expect(await front()).toBe(background!.id)
    } finally {
        await closeApp(ctx)
        server.close()
        fs.rmSync(root, { recursive: true, force: true })
    }
})
