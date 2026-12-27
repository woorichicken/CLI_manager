import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import http from 'node:http'
import WebSocket from 'ws'
import os from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow } from './helpers'
import { BROWSER_PARTITION, BROWSER_TAB_LIMIT, PRIVATE_BROWSER_PARTITION as privatePartition } from '../../src/shared/browser'
import { BrowserService } from '../../src/main/browser/BrowserService'


test('T1765–T1769 — extensions stay in private tabs alongside an agent', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clim-ext-'))
    const chrome = path.join(root, 'test-extensions')
    const extension = path.join(chrome, 'a'.repeat(32))
    const source = path.join(extension, '1.2_0')
    const home = path.join(root, '.climanager')
    const server = http.createServer((request, response) => {
        if (request.url === '/worker.js') {
            response.setHeader('Content-Type', 'text/javascript')
            response.end('self.onmessage = e => e.source.postMessage([typeof self.electron, typeof self.chrome?.tabs, typeof self.chrome?.notifications])')
            return
        }
        response.setHeader('Content-Type', 'text/html')
        response.end(`<!DOCTYPE html><title>Local test page</title><body style="background:#f6f7fb;color:#272838;font:16px system-ui;padding:60px">
            <h1>Local test page</h1><p id="status">No marker</p><input type="password" aria-label="Test field">
            <button onclick="document.body.dataset.clicked='yes'">Test</button></body>`)
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/no-visit'
    fs.mkdirSync(source, { recursive: true })
    const manifest = {
        name: 'Page Marker', version: '1.2', manifest_version: 3, permissions: ['storage', 'nativeMessaging', 'notifications', 'downloads', 'privacy', 'tabs'],
        optional_permissions: ['alarms'], background: { service_worker: 'worker.js' },
        content_scripts: [{ matches: ['http://127.0.0.1/*'], js: ['mark.js'] }],
        action: { default_popup: 'popup.html', default_icon: 'icon.png' }
    }
    const writeManifest = (changes = {}) => fs.writeFileSync(path.join(source, 'manifest.json'), JSON.stringify({ ...manifest, ...changes }))
    writeManifest()
    for (const letter of 'bcdefghi') {
        const other = path.join(chrome, letter.repeat(32), '1.0_0')
        fs.mkdirSync(other, { recursive: true })
        fs.writeFileSync(path.join(other, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'Test ' + letter, version: '1.0' }))
    }
    const old = path.join(extension, '1.1_0')
    fs.mkdirSync(old)
    fs.writeFileSync(path.join(old, 'manifest.json'), JSON.stringify({ ...manifest, version: '1.1' }))
    fs.writeFileSync(path.join(source, 'worker.js'), 'chrome.notifications.onClicked.addListener(() => {})')
    fs.writeFileSync(path.join(source, 'mark.js'), 'document.querySelector("#status").textContent = "Marked by the extension"')
    fs.writeFileSync(path.join(source, 'popup.html'), '<title>Marker popup</title><h1>Page Marker</h1>')
    fs.copyFileSync(path.resolve(__dirname, '../../build/icons/32x32.png'), path.join(source, 'icon.png'))
    const ctx = await launchAppWithWorkspaces([{ id: 'ext', name: 'Extensions test', path: root, sessions: [] }], {
        noTerminals: true,
        settings: { showHomeWorkspace: false, portFilter: { enabled: true, minPort: 1, maxPort: 1 }, controlApi: { enabled: true, port: 0 } },
        env: { HOME: root, CLIMANAGER_HOME: home, CLAUDE_CONFIG_DIR: path.join(root, '.claude'), CODEX_HOME: path.join(root, '.codex'), CLIMANAGER_TEST_EXTENSION_FOLDER: source, CLIMANAGER_TEST_CHROME_EXTENSIONS: chrome }
    })
    const { app, page, userDataDir } = ctx
    const shots = process.env.T1765_SHOTS
    const shot = async (name: string) => {
        if (shots) await page.screenshot({ scale: 'css', path: path.join(shots, 'ext5-' + name + '.png') })
    }
    const panelShots = async (name: string) => {
        if (!shots) return
        for (const width of [900, 1200]) {
            await resizeMainWindow(app, width, 800)
            await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width)
            await expect(panel).toBeInViewport()
            await shot(name + '-' + width)
        }
    }
    const discovery = path.join(home, 'control-api.json')
    const api = async (method: string, route: string, body?: object) => {
        const local = JSON.parse(fs.readFileSync(discovery, 'utf8'))
        return fetch(local.url + '/v1/browser/tabs' + route, {
            method, headers: { Authorization: 'Bearer ' + local.token, 'Content-Type': 'application/json' },
            body: body ? JSON.stringify(body) : undefined
        })
    }
    const menu = page.getByRole('button', { name: 'Extensions', exact: true })
    const choose = page.getByRole('button', { name: 'Choose folder' })
    const enable = page.getByRole('button', { name: 'Enable', exact: true })
    const panel = page.locator('[data-browser-extensions-panel]')
    const loaded = () => app.evaluate(({ session }, partition) => session.fromPartition(partition).extensions.getAllExtensions().length, privatePartition)
    const marker = (partition = privatePartition) => app.evaluate(({ session, webContents }, name) =>
        webContents.getAllWebContents().find(w => w.getType() === 'webview' && w.session === session.fromPartition(name) && w.getURL().startsWith('http'))?.executeJavaScript('document.querySelector("#status")?.textContent'), partition)
    let ordinary = ''
    let client: WebSocket | undefined
    try {
        await resizeMainWindow(app, 1200, 800)
        await page.locator('[data-browser-button]').click()
        await expect.poll(() => fs.existsSync(discovery)).toBe(true)
        await test.step('T1765 — default off, inspect without execution, reject unsafe folders', async () => {
            expect(await loaded()).toBe(0)
            if (process.env.T1765_BASELINE) {
                await page.locator('[data-browser-address]').blur()
                await expect(page.locator('[data-browser-suggestions]')).toHaveCount(0)
                await shot('before')
            }
            await expect(menu).toBeVisible({ timeout: 3000 })
            await menu.click()
            await expect(panel.locator('[data-preview-mark]')).toBeVisible()
            await shot('menu')
            fs.symlinkSync(path.join(source, 'mark.js'), path.join(source, 'link'))
            await choose.click()
            await expect(panel.getByRole('alert')).toContainText('links')
            fs.unlinkSync(path.join(source, 'link'))
            writeManifest({ permissions: ['debugger'] })
            await choose.click()
            await expect(panel).toContainText('debugger')
            await expect(enable).toBeDisabled()
            await panel.getByText('Cancel', { exact: true }).click()
            writeManifest()
            await choose.click()
            await expect(panel).toContainText('Page Marker')
            for (const permission of ['storage', 'alarms', 'http://127.0.0.1/*']) await expect(panel).toContainText(permission)
            await expect(panel).toContainText('Mac app connections are blocked')
            await expect(enable).toBeEnabled()
            await expect(panel).toContainText('Folder · ')
            await expect(panel).toContainText(path.basename(source))
            await expect(panel.getByText(/^[a-p]{32}$/)).toBeVisible()
            await panelShots('review')
            expect(await loaded()).toBe(0)
        })
        await test.step('T1765 — enable alongside a live regular CDP tab', async () => {
            ordinary = (await (await api('GET', '')).json()).tabs[0].id
            const lease = await api('POST', '/' + ordinary + '/cdp', {})
            expect(lease.status).toBe(200)
            client = new WebSocket((await lease.json()).endpoint)
            await new Promise<void>((resolve, reject) => {
                client!.once('open', resolve)
                client!.once('error', reject)
            })
            await panel.getByText('Cancel', { exact: true }).click()
            await panel.getByRole('button', { name: 'From Chrome' }).click()
            await expect(panel.getByRole('button', { name: /Page Marker.*1.2/ })).toBeVisible()
            await expect(panel).not.toContainText('v1.1')
            const find = panel.getByRole('textbox', { name: 'Find extensions' })
            await expect(find).toBeVisible()
            await page.keyboard.press(process.platform === 'darwin' ? 'Meta+f' : 'Control+f')
            await expect(find).toBeFocused()
            await find.fill('marker')
            await expect(panel.getByRole('status')).toHaveText('1 / 9')
            await shot('chrome')
            await find.press('Escape')
            await expect(find).toHaveValue('')
            await expect(panel).toBeVisible()
            await panel.getByRole('button', { name: /Page Marker.*1.2/ }).click()
            await expect(enable).toBeEnabled()
            await expect(panel).toContainText('Chrome · Default')
            const reviewedId = await panel.getByText(/^[a-p]{32}$/).innerText()
            fs.renameSync(source, source + '-gone')
            await enable.click()
            await expect(page.locator('[data-browser-private-lock]')).toBeVisible()
            await expect(page.locator('[data-browser-tab] [data-private-tab-lock]')).toHaveCount(1)
            expect(await loaded()).toBe(1)
            expect(await app.evaluate(({ session }, name) =>
                session.fromPartition(name).extensions.getAllExtensions()[0].id, privatePartition)).toBe(reviewedId)
            expect(fs.readdirSync(path.join(userDataDir, 'browser-extension-review'))).toEqual([])
            expect(client.readyState).toBe(WebSocket.OPEN)
            const list = await (await api('GET', '')).json()
            expect(list.tabs.map((t: { id: string }) => t.id)).toEqual([ordinary])
            expect(list.activeId).not.toBe((await page.evaluate(() => window.api.browser.state())).ok?.activeId)
            const normal = url.replace('no-visit', 'ordinary')
            expect((await api('POST', '/' + ordinary + '/navigate', { url: normal })).status).toBe(200)
            await expect.poll(() => marker(BROWSER_PARTITION)).toBe('No marker')
            const response = await (await api('GET', '/' + ordinary + '/snapshot')).json()
            expect(response.text).toContain('No marker')
            expect(response.text).not.toContain('Marked by the extension')
            expect((await api('POST', '/' + ordinary + '/press', { key: 'Tab' })).status).toBe(200)
            const result = new Promise<string>((resolve, reject) => {
                const timeout = setTimeout(() => reject(Error('No CDP response')), 4000)
                client!.on('message', bytes => {
                    const reply = JSON.parse(bytes.toString())
                    if (reply.id !== 16) return
                    clearTimeout(timeout)
                    resolve(reply.result.result.value)
                })
            })
            client.send(JSON.stringify({ id: 16, method: 'Runtime.evaluate', params: { expression: 'document.querySelector("#status").textContent', returnByValue: true } }))
            expect(await result).toBe('No marker')
            if (await panel.isVisible()) await menu.click()
        })
        const id = await page.evaluate(async () => (await window.api.browser.state()).ok!.activeId!)
        expect(id).not.toBe(ordinary)
        await test.step('T1765 — inject in the webview only, sandbox the declared popup', async () => {
            const address = page.locator('[data-browser-address]')
            await address.fill(url)
            await address.press('Enter')
            await expect.poll(() => marker()).toBe('Marked by the extension')
            await expect(page.locator('[data-browser-logins]')).toBeHidden()
            expect(await page.evaluate(async id => (await window.api.browser.loginHint(id)).ok, id)).toBeNull()
            const isolated = await app.evaluate(async ({ webContents, session }, name) => {
                const guests = webContents.getAllWebContents().filter(w => w.getType() === 'webview')
                const personal = guests.find(w => w.session === session.fromPartition(name))!
                const ordinary = guests.find(w => w.session !== personal.session)!
                await personal.executeJavaScript('localStorage.setItem("probe", "private")')
                await ordinary.executeJavaScript('localStorage.setItem("probe", "ordinary")')
                return {
                    separate: await personal.executeJavaScript('localStorage.getItem("probe") === "private"'),
                    privateGuest: personal.id,
                    ordinaryGuest: ordinary.id
                }
            }, privatePartition)
            expect(isolated.separate).toBe(true)
            expect(await page.evaluate(async args => (await window.api.browser.attach(args.id, args.guest)).ok, { id: ordinary, guest: isolated.privateGuest })).toBe(false)
            expect(await page.evaluate(async args => (await window.api.browser.attach(args.id, args.guest)).ok, { id, guest: isolated.ordinaryGuest })).toBe(false)
            await shot('private')
            await resizeMainWindow(app, 900, 800)
            await expect(menu).toBeInViewport()
            await shot('private-900')
            await resizeMainWindow(app, 1200, 800)
            await menu.click()
            await expect(panel.locator('img')).toBeVisible()
            expect(await panel.locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0)
            await panelShots('enabled')
            await panel.getByRole('button', { name: 'Clear private site data' }).click()
            await expect(panel).toContainText('sign you out')
            await panelShots('clear')
            await panel.getByRole('button', { name: 'Cancel' }).click()
            await panel.getByRole('button', { name: 'Clear private site data' }).click()
            await panel.getByRole('button', { name: 'Clear site data' }).click()
            await expect(panel).toContainText('Private site data cleared')
            await expect.poll(() => app.evaluate(({ webContents }, ids) => Promise.all(ids.map(id =>
                webContents.fromId(id)!.executeJavaScript('localStorage.getItem("probe")')
            )), [isolated.privateGuest, isolated.ordinaryGuest])).toEqual([null, 'ordinary'])
            await panel.getByRole('button', { name: 'Open Page Marker popup' }).click()
            await expect.poll(() => app.evaluate(({ webContents }) => webContents.getAllWebContents().some(w => w.getTitle() === 'Marker popup'))).toBe(true)
            if (shots) {
                const popup = app.windows().find(w => w.url().startsWith('chrome-extension://'))
                expect(popup).toBeDefined()
                await popup!.screenshot({ scale: 'css', path: path.join(shots, 'ext5-popup.png') })
            }
            const checks = await app.evaluate(async ({ webContents, session }, partition) => {
                const ses = session.fromPartition(partition)
                const popup = webContents.getAllWebContents().find(w => w.getTitle() === 'Marker popup')!
                const guest = webContents.getAllWebContents().find(w => w.getType() === 'webview' && w.session === ses)!
                return {
                    popup: popup.session === ses && popup.getURL().startsWith('chrome-extension://'),
                    page: guest.session === ses,
                    other: webContents.getAllWebContents().filter(w => w.session !== ses).every(w => w.session.extensions.getAllExtensions().length === 0),
                    globals: await Promise.all([popup, guest].map(w => w.executeJavaScript('typeof window.api + "/" + typeof require'))),
                    worker: Object.values(ses.serviceWorkers.getAllRunning()).some(w => w.scriptUrl.startsWith('chrome-extension://'))
                }
            }, privatePartition)
            const boundaries = await app.evaluate(async ({ webContents, session }, partition) => {
                const ses = session.fromPartition(partition)
                const popup = webContents.getAllWebContents().find(w => w.getTitle() === 'Marker popup')!
                const guests = webContents.getAllWebContents().filter(w => w.getType() === 'webview')
                const onWeb = await Promise.all(guests.map(guest => guest.executeJavaScript(
                    'typeof window.electron + "/" + typeof window.api + "/" + typeof window.chrome?.tabs?.create + "/" + typeof window.chrome?.notifications'
                )))
                const webWorker = await guests.find(w => w.session === ses)!.executeJavaScript(`(async () => {
                    await navigator.serviceWorker.register('/worker.js')
                    const reg = await navigator.serviceWorker.ready
                    return new Promise(resolve => {
                        navigator.serviceWorker.onmessage = e => resolve(e.data)
                        reg.active.postMessage('test')
                        setTimeout(() => resolve(null), 3000)
                    })
                })()`)
                const schemes = ['climanager-doc', 'climanager-plugin'].map(scheme => [
                    session.defaultSession.protocol.isProtocolHandled(scheme), ses.protocol.isProtocolHandled(scheme)
                ])
                const onExtension = await popup.executeJavaScript(`(async () => {
                    const fails = async fn => { try { await fn(); return false } catch { return true } }
                    const callbackDenied = await new Promise(resolve => {
                        const pending = chrome.storage.managed.get(null, value => resolve(!!chrome.runtime.lastError && value === undefined))
                        pending?.catch(() => resolve(false))
                        setTimeout(() => resolve(false), 1200)
                    })
                    const port = chrome.runtime.connectNative('org.example.unavailable')
                    const denied = await new Promise(resolve => {
                        port.onDisconnect.addListener(() => resolve(true))
                        setTimeout(() => resolve(false), 1500)
                    })
                    return [typeof chrome.notifications.onClicked.addListener, typeof chrome.windows.getAll, denied,
                        await fails(() => chrome.runtime.sendNativeMessage('org.example.unavailable', {})),
                        await fails(() => chrome.downloads.download({})),
                        await fails(() => chrome.privacy.services.passwordSavingEnabled.set({value:false})),
                        await fails(() => chrome.storage.sync.set({test:1})),
                        await fails(() => chrome.storage.managed.set({test:1})),
                        await fails(() => chrome.notifications.create('example', {})),
                        callbackDenied && !chrome.runtime.lastError]
                })()`)
                const isolated = [session.defaultSession, ...webContents.getAllWebContents().map(w => w.session)]
                    .every(other => other === ses || !other.getPreloadScripts().some(script => script.id.startsWith('crx-')))
                return { onWeb, onExtension, isolated, webWorker, schemes, scripts: ses.getPreloadScripts().filter(script => script.id.startsWith('crx-')).map(s => s.type).sort() }
            }, privatePartition)
            expect(boundaries.onWeb).toEqual(Array(2).fill('undefined/undefined/undefined/undefined'))
            expect(boundaries.onExtension).toEqual(['function', 'function', true, true, true, true, true, true, true, true])
            expect(boundaries.isolated).toBe(true)
            expect(boundaries.webWorker).toEqual(['undefined', 'undefined', 'undefined'])
            expect(boundaries.schemes).toEqual([[true, false], [true, false]])
            expect(boundaries.scripts).toEqual(['frame', 'service-worker'])
            const openedByExtension = await app.evaluate(async ({ webContents, session }, args) => {
                const popup = webContents.getAllWebContents().find(w => w.getTitle() === 'Marker popup')!
                const address = args.url.replace('/no-visit', '/from-extension')
                const tab = await popup.executeJavaScript('chrome.tabs.create({active:false,url:' + JSON.stringify(address) + '})')
                const guest = webContents.fromId(tab.id)
                return { id: tab.id, privateGuest: guest?.session === session.fromPartition(args.partition) }
            }, { url, partition: privatePartition })
            expect(openedByExtension.privateGuest).toBe(true)
            const extra = (await page.evaluate(() => window.api.browser.state())).ok!.tabs.find(tab => tab.url.endsWith('/from-extension'))
            expect(extra?.isPrivate).toBe(true)
            expect((await (await api('GET', '')).json()).tabs).toHaveLength(1)
            await page.evaluate(id => window.api.browser.close(id), extra!.id)
            const createdWindow = await app.evaluate(async ({ webContents }, url) => {
                const popup = webContents.getAllWebContents().find(w => w.getTitle() === 'Marker popup')!
                return popup.executeJavaScript('chrome.windows.create({url:' + JSON.stringify(url) + '}).then(window => !!window.id)')
            }, url.replace('no-visit', 'from-window'))
            expect(createdWindow).toBe(true)
            const created = (await page.evaluate(() => window.api.browser.state())).ok!.tabs.find(tab => tab.url.endsWith('/from-window'))
            expect(created?.isPrivate).toBe(true)
            await page.locator('[data-browser-tab="' + id + '"]').click()
            await page.evaluate(id => window.api.browser.close(id), created!.id)
            await expect(page.locator('[data-browser-private-lock]')).toBeVisible()
            expect(checks).toEqual({ popup: true, page: true, other: true, globals: ['undefined/undefined', 'undefined/undefined'], worker: true })
        })
        await test.step('T1768 — no agent, Pick, feedback captures or new visits after a synthetic fill', async () => {
            await app.evaluate(({ webContents, session }, partition) => webContents.getAllWebContents().find(w => w.getType() === 'webview' && w.session === session.fromPartition(partition))!.executeJavaScript('document.querySelector("input").value = "synthetic-marker"; void 0'), privatePartition)
            for (const [method, route, body] of [
                ['DELETE', '/' + id], ['DELETE', '/' + id + '/claim'], ['GET', '/' + id + '/snapshot'], ['GET', '/' + id + '/screenshot'],
                ['POST', '/' + id + '/cdp', {}], ['POST', '/' + id + '/press', { key: 'Enter' }],
                ['POST', '/' + id + '/click', { ref: '@e1' }], ['POST', '/' + id + '/navigate', { url: 'chrome-extension://example/page.html' }]
            ] as const) {
                const response = await api(method, route, body)
                expect(response.status, route).toBe(404)
                expect(await response.text()).toContain('tab_not_found')
            }
            const opened = await api('POST', '', { url: 'about:blank' })
            expect(opened.status).toBe(201)
            const agentTab = await opened.json()
            expect((await (await api('GET', '')).json()).tabs.map((t: { id: string }) => t.id)).toEqual([ordinary, agentTab.id])
            expect((await api('DELETE', '/' + agentTab.id)).ok).toBe(true)
            const local = JSON.parse(fs.readFileSync(discovery, 'utf8'))
            for (const name of ['browser_tabs', 'browser_cdp', 'browser_snapshot']) {
                const response = await fetch(local.mcpUrl, {
                    method: 'POST',
                    headers: { Authorization: 'Bearer ' + local.token, 'Content-Type': 'application/json' },
                    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { tab_id: id } } })
                })
                const { result } = await response.json()
                if (name === 'browser_tabs') {
                    expect(JSON.parse(result.content[0].text).tabs.map((tab: { id: string }) => tab.id)).toEqual([ordinary])
                    expect(result.content[0].text).not.toContain(id)
                    continue
                }
                expect(result.isError).toBe(true)
                expect(result.content[0].text).toContain('tab_not_found')
            }
            await expect(page.locator('[data-browser-pick]')).toBeHidden()
            expect(await page.evaluate(async id => (await window.api.browser.pick(id)).error, id)).toBeTruthy()
            expect(await page.evaluate(() => window.api.capturePluginFeedback({ x: 0, y: 0, width: 10, height: 10 }))).toBeNull()
            for (const address of ['file:///example.html', 'chrome-extension://example/page.html']) {
                expect(await page.evaluate(async args => (await window.api.browser.navigate(args.id, args.address)).error, { id, address })).toBeTruthy()
            }
            expect(await page.evaluate(async () => (await window.api.browser.suggest('no-visit')).ok)).toEqual([])
            for (const name of ['browser-picks', 'browser-shots']) expect(fs.existsSync(path.join(userDataDir, name))).toBe(false)
            await expect.poll(() => fs.existsSync(path.join(userDataDir, 'browser-visits.json'))).toBe(true)
            const visits = fs.readFileSync(path.join(userDataDir, 'browser-visits.json'), 'utf8')
            expect(visits).toContain('/ordinary')
            expect(visits).not.toContain('no-visit')
            const logs = path.join(userDataDir, 'app-log')
            expect(fs.existsSync(logs)).toBe(true)
            expect(fs.readdirSync(logs).length).toBeGreaterThan(0)
            for (const file of fs.readdirSync(logs)) expect(fs.readFileSync(path.join(logs, file), 'utf8')).not.toMatch(/synthetic-marker|no-visit/)
        })
        await test.step('T1769 — disable, reload, reuse the pinned copy, remove, stay protected', async () => {
            if (await panel.isVisible()) await menu.click()
            expect((await api('DELETE', '/' + ordinary + '/claim')).status).toBe(200)
            await expect.poll(() => client?.readyState).toBe(WebSocket.CLOSED)
            await page.locator('[data-browser-tab="' + ordinary + '"]').click()
            await expect(page.locator('[data-browser-logins]')).toBeVisible()
            await expect(page.locator('[data-browser-pick]')).toBeEnabled()
            await expect.poll(() => page.evaluate(async () => Boolean(await window.api.capturePluginFeedback({ x: 0, y: 0, width: 10, height: 10 })))).toBe(true)
            await shot('ordinary')
            await page.locator('[data-browser-tab="' + id + '"]').click()
            await menu.click()
            await panel.getByText('Disable', { exact: true }).click()
            await expect.poll(loaded).toBe(0)
            await expect.poll(() => app.evaluate(({ webContents }) => webContents.getAllWebContents().some(w => w.getTitle() === 'Marker popup'))).toBe(false)
            await page.evaluate(id => window.api.browser.history(id, 'reload'), id)
            await expect.poll(() => marker()).toBe('No marker')
            await panel.getByText('Review', { exact: true }).click()
            await enable.click()
            await expect.poll(loaded).toBe(1)
            await expect(page.locator('[data-browser-tab] [data-private-tab-lock]')).toHaveCount(2)
            await expect(page.locator('[data-browser-tab="' + id + '"]')).toHaveAttribute('aria-selected', 'false')
            await expect(page.locator('[data-browser-address]')).toBeFocused()
            await expect(panel).toBeHidden()
            await menu.click()
            await panel.getByText('Remove', { exact: true }).click()
            await expect(panel).toContainText('restart')
            await panelShots('remove')
            await panel.getByRole('button', { name: 'Cancel' }).click()
            expect(await loaded()).toBe(1)
            await panel.getByText('Remove', { exact: true }).click()
            await panel.getByRole('button', { name: 'Remove extension' }).click()
            await expect.poll(loaded).toBe(0)
            await expect(panel).not.toContainText('Page Marker')
            expect(fs.readdirSync(path.join(userDataDir, 'browser-extensions'))).toEqual([])
            expect((await api('GET', '/' + id + '/snapshot')).status).toBe(404)
        })
    } finally {
        client?.terminate()
        await closeApp(ctx)
        server.close()
        fs.rmSync(root, { recursive: true, force: true })
    }
})

test('T1769 — restore the reviewed copy only, ask again on permission or version change', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clim-ext-restore-'))
    const source = path.join(root, 'source')
    fs.mkdirSync(source)
    const manifest = { name: 'Local sample', manifest_version: 3, version: '1', permissions: ['storage'] }
    fs.writeFileSync(path.join(source, 'manifest.json'), JSON.stringify(manifest))
    const stored = path.join(root, 'saved')
    fs.mkdirSync(stored)
    const run = async (mode: 'install' | 'restore' | 'relocate' | 'version' | 'permissions') => {
        const ctx = await launchAppWithWorkspaces([{ id: 'ext', name: 'Restore test', path: root, sessions: [] }], {
            noTerminals: true, settings: { showHomeWorkspace: false },
            env: { ...(mode === 'relocate' ? {} : { CLIMANGER_TEST_USERDATA: stored }), HOME: root, CLIMANAGER_HOME: path.join(root, 'clim'), CLAUDE_CONFIG_DIR: path.join(root, '.claude'), CODEX_HOME: path.join(root, '.codex'), CLIMANAGER_TEST_EXTENSION_FOLDER: source },
            beforeLaunch: async dir => {
                if (mode === 'relocate') {
                    for (const file of ['browser-extensions', 'browser-extensions-enabled.json']) {
                        fs.cpSync(path.join(stored, file), path.join(dir, file), { recursive: true })
                    }
                    return
                }
                fs.copyFileSync(path.join(dir, 'config.json'), path.join(stored, 'config.json'))
                if (mode === 'install' || mode === 'restore') return
                const extensions = path.join(stored, 'browser-extensions')
                const file = path.join(extensions, fs.readdirSync(extensions)[0], 'manifest.json')
                fs.writeFileSync(file, JSON.stringify({ ...manifest, ...(mode === 'version' ? { version: '2' } : { permissions: ['storage', 'tabs'] }) }))
            }
        })
        try {
            const { page, app } = ctx
            await page.locator('[data-browser-button]').click()
            await page.getByRole('button', { name: 'Extensions', exact: true }).click()
            const panel = page.locator('[data-browser-extensions-panel]')
            if (mode === 'install') {
                await panel.getByRole('button', { name: 'Choose folder' }).click()
                await panel.getByRole('button', { name: 'Enable', exact: true }).click()
                await expect(page.locator('[data-browser-private-lock]')).toBeVisible()
            } else if (mode === 'restore') {
                await expect(panel.getByText('Disable', { exact: true })).toBeVisible()
                await panel.getByRole('button', { name: 'New private tab' }).click()
                await expect(page.locator('[data-browser-private-lock]')).toBeVisible()
            } else {
                await expect(panel.getByText('Review', { exact: true })).toBeVisible()
                if (mode === 'relocate') {
                    await panel.getByText('Review', { exact: true }).click()
                    await expect(panel).toContainText('ID changed')
                    await expect(panel.getByRole('button', { name: 'Enable', exact: true })).toBeDisabled()
                }
                if (mode === 'permissions') {
                    await panel.getByText('Review', { exact: true }).click()
                    await expect(panel).toContainText('tabs')
                    const extensions = path.join(stored, 'browser-extensions')
                    const file = path.join(extensions, fs.readdirSync(extensions)[0], 'manifest.json')
                    fs.writeFileSync(file, JSON.stringify({ ...manifest, permissions: ['storage', 'tabs', 'alarms'] }))
                    await panel.getByRole('button', { name: 'Enable', exact: true }).click()
                    await expect(panel.getByRole('alert')).toContainText('changed')
                }
            }
            const count = await app.evaluate(({ session }, name) => session.fromPartition(name).extensions.getAllExtensions().length, privatePartition)
            expect(count).toBe(mode === 'install' || mode === 'restore' ? 1 : 0)
        } finally {
            await closeApp(ctx)
        }
    }
    try {
        await run('install')
        await run('restore')
        await run('relocate')
        await run('version')
        await run('permissions')
    } finally {
        fs.rmSync(root, { recursive: true, force: true })
    }
})

test('T1765 — private tabs do not reduce the ordinary quota or accept agent claims', () => {
    const service = new BrowserService({
        send: () => undefined, dataDir: os.tmpdir(), sessionName: () => undefined,
        isBrowserSession: () => false, hostContents: () => null
    })
    const opener = { kind: 'person' } as const
    const hidden = service.open({ url: 'about:blank', opener, isPrivate: true })
    expect(service.agentState()).toEqual({ tabs: [], activeId: null })
    expect(() => service.claim(hidden.id, { key: 'api:test', label: 'test', sessionId: null })).toThrow(/No browser tab/)
    expect(() => service.open({ url: 'about:blank', opener: { kind: 'api', client: 'test' }, isPrivate: true })).toThrow()
    for (let i = 0; i < BROWSER_TAB_LIMIT; i++) service.open({ url: 'about:blank', opener })
    expect(service.agentState().tabs).toHaveLength(BROWSER_TAB_LIMIT)
    expect(() => service.open({ url: 'about:blank', opener })).toThrow(/at most/)
})
