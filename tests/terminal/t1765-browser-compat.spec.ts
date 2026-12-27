import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { BROWSER_PARTITION, PRIVATE_BROWSER_PARTITION } from '../../src/shared/browser'
import { closeApp, launchAppWithWorkspaces } from './helpers'

async function setup() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clim-compat-'))
    const source = path.join(root, 'source')
    fs.mkdirSync(source)
    const ctx = await launchAppWithWorkspaces([{ id: 'c', name: 'Compat', path: root, sessions: [] }], {
        noTerminals: true, settings: { showHomeWorkspace: false },
        env: {
            HOME: root, CLIMANAGER_HOME: path.join(root, 'clim'), CLAUDE_CONFIG_DIR: path.join(root, '.claude'),
            CODEX_HOME: path.join(root, '.codex'), CLIMANAGER_TEST_EXTENSION_FOLDER: source
        }
    })
    const install = async (name: string, worker?: string) => {
        fs.writeFileSync(path.join(source, 'manifest.json'), JSON.stringify({
            name, manifest_version: 3, version: '1', permissions: ['storage', 'contextMenus'],
            action: { default_popup: 'popup.html' }, ...(worker && { background: { service_worker: 'worker.js' } })
        }))
        fs.writeFileSync(path.join(source, 'popup.html'), '<title>' + name + ' popup</title>')
        fs.writeFileSync(path.join(source, 'child.html'), '<title>' + name + ' child</title>')
        if (worker) fs.writeFileSync(path.join(source, 'worker.js'), worker)
        await ctx.page.evaluate(async () => {
            const run = window.api.browser.extensions
            const id = (await run('choose')).ok!.review!.id
            for (const step of ['enable', 'popup'] as const) {
                const result = await run(step, id)
                if (result.error) throw Error(result.error)
            }
        })
        return (code: string) => ctx.app.evaluate(({ webContents }, { name, code }) =>
            webContents.getAllWebContents().find(w => w.getTitle() === name + ' popup')!.executeJavaScript(code), { name, code })
    }
    const close = async () => {
        await closeApp(ctx)
        fs.rmSync(root, { recursive: true, force: true })
    }
    return { ...ctx, install, close }
}

test('T1765 — action and context menu calls finish in the worker and popup without a toolbar', async () => {
    const fixture = await setup()
    try {
        await fixture.page.locator('[data-browser-button]').click()
        const popup = await fixture.install('Start', `(async () => {
            let ready = false
            try {
                await chrome.action.setBadgeText({text: '1'})
                await chrome.action.setIcon({path: 'x.png'})
                await chrome.contextMenus.removeAll()
                ready = true
            } finally {
                await chrome.storage.local.set({ready})
            }
        })()`)
        const calls = await popup(`(async () => {
            const a = chrome.action
            const m = chrome.contextMenus
            a.onClicked.addListener(() => {})
            m.onClicked.addListener(() => {})
            const invoke = async (api, method, ...args) => {
                const result = api[method](...args)
                if (typeof result?.then !== 'function') throw Error(method + ' did not return a promise')
                await result
                await new Promise((resolve, reject) => {
                    const timer = setTimeout(() => reject(Error(method + ' callback missing')), 1500)
                    api[method](...args, () => {
                        clearTimeout(timer)
                        if (chrome.runtime.lastError) reject(Error(method + ' callback failed'))
                        else resolve()
                    })
                })
            }
            for (const [method, ...args] of [
                ['setBadgeText', {text: '2'}], ['setBadgeBackgroundColor', {color: [12,34,56,255]}],
                ['setIcon', {path: 'x.png'}], ['setTitle', {title: 'Test'}],
                ['setPopup', {popup: 'popup.html'}], ['disable'], ['enable']
            ]) await invoke(a, method, ...args)
            const reads = await Promise.all([a.getBadgeText({}), a.getBadgeBackgroundColor({}), a.getTitle({}), a.getPopup({})])
            const id = await new Promise((resolve, reject) => {
                const timer = setTimeout(() => reject(Error('create callback missing')), 1500)
                const id = m.create({id: 'fixture', title: 'Fixture'}, () => {
                    clearTimeout(timer)
                    if (chrome.runtime.lastError) reject(Error('create failed'))
                    else queueMicrotask(() => resolve(id))
                })
            })
            await invoke(m, 'update', id, {title: 'Updated'})
            await invoke(m, 'remove', id)
            await invoke(m, 'removeAll')
            const fromCallback = await new Promise(resolve => a.getBadgeText({}, resolve))
            await a.disable(1)
            return { id, reads, fromCallback, enabled: [await a.isEnabled(1), await a.isEnabled(2)] }
        })()`)
        expect(calls).toEqual({
            id: 'fixture', reads: ['2', [12, 34, 56, 255], 'Test', 'popup.html'], fromCallback: '2', enabled: [false, true]
        })
        await expect.poll(() => popup("chrome.storage.local.get('ready').then(r => r.ready)")).toBe(true)
    } finally {
        await fixture.close()
    }
})

test('T1765 — updates and removals are limited to private tabs and own extension windows', async () => {
    const { app, page, install, close } = await setup()
    const server = http.createServer((_, response) => response.end('<title>Updated</title>'))
    try {
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
        const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/test'
        await page.locator('[data-browser-button]').click()
        const first = await install('First')
        const second = await install('Second')
        const create = 'chrome.windows.create({url: chrome.runtime.getURL("child.html")}).then(w => w.id)'
        const other = await second(create)
        const own = await first(create)
        const ids = await app.evaluate(({ BrowserWindow, webContents, session }, args) => {
            const guest = (partition: string) => webContents.getAllWebContents().find(w =>
                w.getType() === 'webview' && w.session === session.fromPartition(partition))!
            const child = BrowserWindow.fromId(args.other)!
            const ordinary = guest(args.regular)
            return {
                main: child.getParentWindow()!.id, other: child.id, otherTab: child.webContents.id,
                otherUrl: child.webContents.getURL(), ordinary: ordinary.id, ordinaryUrl: ordinary.getURL(),
                personal: guest(args.private).id
            }
        }, { other, regular: BROWSER_PARTITION, private: PRIVATE_BROWSER_PARTITION })
        const denied = await first(`(async () => {
            const ids = ${JSON.stringify(ids)}
            const { tabs, windows } = chrome
            const rejected = async fn => { try { await fn(); return false } catch { return true } }
            const checks = []
            for (const id of [ids.ordinary, ids.otherTab]) {
                checks.push(await rejected(() => tabs.update(id, {url: 'about:blank'})))
                checks.push(await rejected(() => tabs.remove(id)))
            }
            for (const id of [ids.main, ids.other]) {
                checks.push(await rejected(() => windows.update(id, {state: 'normal'})))
                checks.push(await rejected(() => windows.remove(id)))
            }
            for (const url of [ids.otherUrl, 'file:///example.html']) {
                checks.push(await rejected(() => tabs.update(ids.personal, {url})))
            }
            checks.push(await rejected(() => tabs.remove([ids.personal, ids.otherTab])))
            return checks
        })()`)
        expect(denied).toEqual(Array(11).fill(true))
        const updated = await first(`chrome.tabs.update(${ids.personal}, {url: ${JSON.stringify(url)}}).then(tab => tab.id)`)
        expect(updated).toBe(ids.personal)
        const address = (id: number) => app.evaluate(({ webContents }, id) => webContents.fromId(id)?.getURL(), id)
        await expect.poll(() => address(ids.personal)).toBe(url)
        await first(`chrome.tabs.remove(${ids.personal})`)
        await expect.poll(() => address(ids.personal)).toBeUndefined()
        expect(await first(`chrome.windows.update(${own}, {state: 'normal'}).then(win => win.id)`)).toBe(own)
        await first(`chrome.windows.remove(${own})`)
        await expect.poll(() => app.evaluate(({ BrowserWindow }, id) => !!BrowserWindow.fromId(id), own)).toBe(false)
        expect(await address(ids.ordinary)).toBe(ids.ordinaryUrl)
        expect(await address(ids.otherTab)).toBe(ids.otherUrl)
        expect(await app.evaluate(({ BrowserWindow }, id) => !!BrowserWindow.fromId(id), ids.main)).toBe(true)
    } finally {
        server.close()
        await close()
    }
})
