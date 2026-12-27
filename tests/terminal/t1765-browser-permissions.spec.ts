import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { closeApp, launchAppWithWorkspaces } from './helpers'
import { PRIVATE_BROWSER_PARTITION } from '../../src/shared/browser'

async function openFixture(manifest: object, files: Record<string, string> = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clim-site-access-'))
    const source = path.join(root, 'fixture')
    fs.mkdirSync(source)
    const data = {
        name: 'Local fixture', version: '1', manifest_version: 3,
        action: { default_popup: 'popup.html' }, ...manifest
    }
    fs.writeFileSync(path.join(source, 'manifest.json'), JSON.stringify(data))
    fs.writeFileSync(path.join(source, 'popup.html'), '<title>Local fixture popup</title>')
    for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(source, name), content)
    const server = http.createServer((request, response) => {
        response.setHeader('Content-Type', 'text/html')
        const frame = request.url === '/form' ? '<iframe src="/child"></iframe>' : ''
        response.end(`<!doctype html><title>Site ${request.url}</title><link rel="icon" href="/icon.png"><input type="password">${frame}`)
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as AddressInfo).port
    const allowed = 'http://127.0.0.1:' + port
    const other = 'http://localhost:' + port
    const ctx = await launchAppWithWorkspaces([{ id: 'ext', name: 'Site access', path: root, sessions: [] }], {
        noTerminals: true, settings: { showHomeWorkspace: false },
        env: {
            HOME: root, CLIMANAGER_HOME: path.join(root, 'clim'), CLAUDE_CONFIG_DIR: path.join(root, '.claude'),
            CODEX_HOME: path.join(root, '.codex'), CLIMANAGER_TEST_EXTENSION_FOLDER: source
        }
    })
    const { app, page } = ctx
    const close = async () => {
        await closeApp(ctx)
        server.close()
        fs.rmSync(root, { recursive: true, force: true })
    }
    const install = async () => {
        await page.locator('[data-browser-button]').click()
        const result = await page.evaluate(async () => {
            const browser = window.api.browser
            const chosen = await browser.extensions('choose')
            const id = chosen.ok!.review!.id
            const enabled = await browser.extensions('enable', id)
            const state = (await browser.state()).ok!
            const installed = (await browser.extensions('list')).ok!.installed
            return { id, error: enabled.error, installed, tabs: state.tabs.filter(t => t.isPrivate).length }
        })
        expect(result.error).toBeFalsy()
        expect(result.tabs).toBe(1)
        expect(result.installed).toMatchObject([{ enabled: true }])
        const opened = await page.evaluate(id => window.api.browser.extensions('popup', id), result.id)
        expect(opened.error).toBeFalsy()
    }
    const popup = (code: string) => app.evaluate(({ webContents }, js) =>
        webContents.getAllWebContents().find(w => w.getTitle() === 'Local fixture popup')!.executeJavaScript(js), code)
    const visit = async (url: string) => {
        await page.evaluate(async url => {
            const browser = window.api.browser
            const id = (await browser.state()).ok!.activeId!
            await browser.navigate(id, url)
        }, url)
        await expect.poll(() => page.evaluate(async () =>
            (await window.api.browser.state()).ok!.tabs.find(t => t.isPrivate)?.title
        )).toBe('Site ' + new URL(url).pathname)
    }
    return { app, install, close, popup, visit, allowed, other }
}

test('T1765 — a storage-only popup has no insertCSS and receives no page details', async () => {
    const fixture = await openFixture({ permissions: ['storage'] })
    try {
        await fixture.install()
        await fixture.visit(fixture.other + '/private')
        const { popup } = fixture
        expect.soft(await popup('typeof chrome.tabs.insertCSS')).toEqual('undefined')
        const result = await popup(`(async () => {
            const tabs = await chrome.tabs.query({})
            const tabId = tabs[0].id
            let frames
            try { frames = await chrome.webNavigation.getAllFrames({tabId}) } catch {}
            return { tabs, frames, windows: await chrome.windows.getAll({populate: true}) }
        })()`)
        expect(result.tabs).toHaveLength(1)
        expect(JSON.stringify(result)).not.toMatch(/private|localhost|favIconUrl|"title"|"url"/)
    } finally {
        await fixture.close()
    }
})

test('T1765 — host access filters tabs, frames, cookies and events on every navigation', async () => {
    const fixture = await openFixture({
        permissions: ['cookies', 'webNavigation', 'storage'], host_permissions: ['http://127.0.0.1/*'],
        optional_host_permissions: ['http://localhost/*'], background: { service_worker: 'worker.js' }
    }, {
        'worker.js': `
            const note = key => chrome.storage.local.set({ [key]: true })
            chrome.tabs.onUpdated.addListener((_id, change, tab) => {
                if (/localhost|hidden/.test(JSON.stringify({ change, tab }))) note('deniedTab')
                if (tab.title === 'Site /visible') note('visibleTab')
            })
            chrome.cookies.onChanged.addListener(({cookie}) => note(cookie.name))
            chrome.webNavigation.onCommitted.addListener(nav => {
                if (nav.url?.includes('localhost')) note('deniedNavigation')
                if (nav.url?.endsWith('/visible')) note('visibleNavigation')
            })
            note('ready')
        `
    })
    const { app, install, visit, popup, allowed, other } = fixture
    try {
        await install()
        await expect.poll(() => popup('chrome.storage.local.get("ready").then(data => data.ready)')).toBe(true)
        await popup(`self.changes = []
            chrome.tabs.onUpdated.addListener((id, change, tab) => changes.push({ change, tab }))
            chrome.cookies.onChanged.addListener(({cookie}) => changes.push({ name: cookie.name }))
            chrome.webNavigation.onCommitted.addListener(nav => changes.push({ nav }))
            void 0`)
        await visit(other + '/hidden')
        const hidden = await popup(`(async () => {
            const [tab] = await chrome.tabs.query({})
            const frames = await chrome.webNavigation.getAllFrames({tabId: tab.id})
            const windows = await chrome.windows.getAll({populate: true})
            return { tab, frames, windows }
        })()`)
        expect.soft(JSON.stringify(hidden)).not.toMatch(/hidden|localhost|favIconUrl|"title"|"url"/)
        const matches = await popup(`Promise.all([
            { title: 'Site /hidden' }, { title: 'Site /unrelated' },
            { url: 'http://localhost/*' }, { url: 'https://example.test/*' }
        ].map(async filter => (await chrome.tabs.query(filter)).length))`)
        expect.soft(matches[0]).toBe(matches[1])
        expect.soft(matches[2]).toBe(matches[3])
        await app.evaluate(async ({ session }, { name, other, allowed }) => {
            const jar = session.fromPartition(name).cookies
            await jar.set({ url: other, name: 'forbidden', value: 'fixture', httpOnly: true })
            await jar.set({ url: allowed, name: 'permitted', value: 'fixture', httpOnly: true })
        }, { name: PRIVATE_BROWSER_PARTITION, other, allowed })
        const result = await popup(`(async () => {
            const allowed = ${JSON.stringify(allowed)}
            const other = ${JSON.stringify(other)}
            const jar = chrome.cookies
            const attempt = async fn => { try { return await fn() } catch { return null } }
            const all = await jar.getAll({})
            const outside = await attempt(() => jar.get({url: other, name: 'forbidden'}))
            await attempt(() => jar.remove({url: other, name: 'forbidden'}))
            await attempt(() => jar.set({url: other, name: 'unapproved', value: 'fixture'}))
            const partitionKey = { topLevelSite: 'https://unapproved.test' }
            const partitioned = await attempt(() => jar.get({url: allowed, name: 'permitted', partitionKey}))
            const filtered = await attempt(() => jar.getAll({partitionKey}))
            await attempt(() => jar.set({url: allowed, name: 'partitioned', value: 'fixture', partitionKey}))
            await attempt(() => jar.remove({url: allowed, name: 'permitted', partitionKey}))
            await jar.set({url: allowed, name: 'roundtrip', value: 'fixture'})
            const written = await jar.get({url: allowed, name: 'roundtrip'})
            await jar.remove({url: allowed, name: 'roundtrip'})
            return { names: all.map(c => c.name), outside: !!outside, partitioned: !!partitioned, filtered: filtered?.length ?? 0, written: written?.name }
        })()`)
        expect.soft(result).toEqual({ names: ['permitted'], outside: false, partitioned: false, filtered: 0, written: 'roundtrip' })
        const names = await app.evaluate(async ({ session }, name) =>
            (await session.fromPartition(name).cookies.get({})).map(c => c.name).sort(), PRIVATE_BROWSER_PARTITION)
        expect.soft(names).toEqual(['forbidden', 'permitted'])
        await visit(allowed + '/visible')
        await expect.poll(() => popup('changes.some(e => e.tab?.title === "Site /visible")')).toBe(true)
        const events = await popup('JSON.stringify(changes)')
        expect.soft(events).not.toMatch(/localhost|hidden|forbidden|unapproved|partitioned/)
        expect(events).toContain('permitted')
        expect(await popup('changes.some(e => e.nav?.url?.endsWith("/visible"))')).toBe(true)
        expect(await popup('chrome.tabs.query({}).then(([t]) => t.url)')).toBe(allowed + '/visible')
        await expect.poll(() => popup('chrome.storage.local.get(null)')).toMatchObject({
            visibleTab: true, permitted: true, visibleNavigation: true
        })
        const stored = await popup('chrome.storage.local.get(null)')
        for (const field of ['deniedTab', 'deniedNavigation', 'forbidden']) expect(stored).not.toHaveProperty(field)
    } finally {
        await fixture.close()
    }
})

test('T1765 — a reviewed popup fills a local form and its iframe through the active tab', async () => {
    const fixture = await openFixture({
        permissions: [
            'alarms', 'contextMenus', 'downloads', 'idle', 'management', 'nativeMessaging',
            'notifications', 'privacy', 'scripting', 'storage', 'tabs', 'webNavigation',
            'webRequest', 'webRequestAuthProvider', 'declarativeNetRequestWithHostAccess'
        ],
        host_permissions: ['<all_urls>'],
        content_scripts: [{ matches: ['<all_urls>'], all_frames: true, js: ['form.js'] }]
    }, {
        'form.js': `
            chrome.runtime.onMessage.addListener((message, sender, respond) => {
                if (message.type !== 'fill' || sender.id !== chrome.runtime.id) return
                const field = document.querySelector('input')
                field.value = message.sample
                if (window === top) respond(field.value.length)
            })
            document.body.dataset.ready = 'yes'
        `
    })
    try {
        await fixture.install()
        await fixture.popup(`self.cookieChanges = 0
            chrome.cookies?.onChanged.addListener(() => cookieChanges++)
            void 0`)
        await fixture.app.evaluate(({ session }, { partition, url }) =>
            session.fromPartition(partition).cookies.set({ url, name: 'test', value: 'fixture' }),
        { partition: PRIVATE_BROWSER_PARTITION, url: fixture.allowed })
        expect(await fixture.popup(`(async () => {
            try { return (await chrome.cookies.getAll({})).length } catch { return 0 }
        })()`)).toBe(0)
        await fixture.visit(fixture.allowed + '/form')
        const lengths = () => fixture.app.evaluate(({ session, webContents }, partition) => {
            const guest = webContents.getAllWebContents().find(w => w.getType() === 'webview' && w.session === session.fromPartition(partition))!
            return guest.executeJavaScript(`[document, document.querySelector('iframe')?.contentDocument].map(doc =>
                doc?.body?.dataset.ready === 'yes' ? doc.querySelector('input').value.length : null)`)
        }, PRIVATE_BROWSER_PARTITION)
        await expect.poll(lengths).toEqual([0, 0])
        const sample = 'synthetic-value'
        const result = await fixture.popup(`(async () => {
            const [tab] = await chrome.tabs.query({active: true, currentWindow: true})
            const frames = await chrome.webNavigation.getAllFrames({ tabId: tab.id })
            const length = await chrome.tabs.sendMessage(tab.id, {type: 'fill', sample: ${JSON.stringify(sample)}})
            return { url: tab.url, title: tab.title, frames: frames.map(f => f.url).sort(), length }
        })()`)
        expect(result).toEqual({
            url: fixture.allowed + '/form', title: 'Site /form',
            frames: [fixture.allowed + '/child', fixture.allowed + '/form'], length: sample.length
        })
        await expect.poll(lengths).toEqual([sample.length, sample.length])
        expect(await fixture.popup('cookieChanges')).toBe(0)
    } finally {
        await fixture.close()
    }
})

test('T1765 — cookies keep the top-level site boundary when names coincide', async () => {
    const fixture = await openFixture({
        permissions: ['cookies'], host_permissions: ['https://a.example.test/*', 'https://top.test/*']
    })
    const { popup, app } = fixture
    try {
        await fixture.install()
        await popup(`self.seen = []
            chrome.cookies.onChanged.addListener(({cookie, removed}) => {
                seen.push([cookie.name, cookie.partitionKey?.topLevelSite ?? 'default', removed])
            })
            void 0`)
        const partitionSites = (seed: boolean) => app.evaluate(async ({ session, WebContentsView }, { partition, seed }) => {
            const view = new WebContentsView({ webPreferences: { session: session.fromPartition(partition), sandbox: true } })
            const wc = view.webContents
            try {
                wc.debugger.attach()
                if (seed) {
                    await wc.debugger.sendCommand('Network.setCookie', {
                        url: 'https://a.example.test/', name: 'example', secure: true, path: '/', value: 'other',
                        partitionKey: { topLevelSite: 'https://other.test', hasCrossSiteAncestor: true }
                    })
                }
                const { cookies } = await wc.debugger.sendCommand('Network.getAllCookies')
                return cookies.map((cookie: { partitionKey?: { topLevelSite: string } }) =>
                    cookie.partitionKey?.topLevelSite ?? 'default').sort()
            } finally {
                wc.close()
            }
        }, { partition: PRIVATE_BROWSER_PARTITION, seed })
        expect(await partitionSites(true)).toEqual(['https://other.test'])
        const reads = await popup(`(async () => {
            const jar = chrome.cookies
            const base = { url: 'https://a.example.test/', name: 'example' }
            const partitionKey = { topLevelSite: 'https://top.test', hasCrossSiteAncestor: true }
            const scoped = { ...base, partitionKey }
            const denied = { ...base, partitionKey: { ...partitionKey, topLevelSite: 'https://other.test' } }
            const attempt = async fn => { try { return await fn() } catch { return null } }
            await jar.set({ ...base, secure: true, value: 'regular' })
            await jar.set({ ...scoped, secure: true, value: 'partitioned' })
            const outside = await attempt(() => jar.get(denied))
            await attempt(() => jar.remove(denied))
            const sites = cookies => cookies.map(cookie => cookie.partitionKey?.topLevelSite ?? 'default')
            return {
                outside: !!outside,
                regular: (await jar.get(base))?.value === 'regular',
                scoped: (await jar.get(scoped))?.value === 'partitioned',
                unpartitioned: sites(await jar.getAll({})),
                filtered: sites(await jar.getAll({ partitionKey }))
            }
        })()`)
        expect(reads).toEqual({
            outside: false, regular: true, scoped: true, unpartitioned: ['default'], filtered: ['https://top.test']
        })
        expect(await partitionSites(false)).toEqual(['default', 'https://other.test', 'https://top.test'])
        await expect.poll(() => popup('seen')).toContainEqual(['example', 'https://top.test', false])
        await popup(`chrome.cookies.remove({
            url: 'https://a.example.test/', name: 'example',
            partitionKey: { topLevelSite: 'https://top.test', hasCrossSiteAncestor: true }
        })`)
        await expect.poll(() => popup('seen')).toContainEqual(['example', 'https://top.test', true])
        expect(await popup('seen.some(([,site]) => site === "https://other.test")')).toBe(false)
        expect(await partitionSites(false)).toEqual(['default', 'https://other.test'])
    } finally {
        await fixture.close()
    }
})

test('T1765 — the cookie reader leaves no browser view behind between requests', async () => {
    const fixture = await openFixture({ permissions: ['cookies'], host_permissions: ['http://127.0.0.1/*'] })
    try {
        await fixture.install()
        const read = () => fixture.popup('chrome.cookies.getAll({}).then(Array.isArray)')
        expect(await read()).toBe(true)
        const count = () => fixture.app.evaluate(({ session, webContents }, name) => {
            const partition = session.fromPartition(name)
            return webContents.getAllWebContents().filter(w => w.session === partition && w.getType() !== 'webview' && !w.getURL()).length
        }, PRIVATE_BROWSER_PARTITION)
        await expect.poll(count, { timeout: 1500 }).toBe(0)
        expect(await read()).toBe(true)
        await expect.poll(count, { timeout: 1500 }).toBe(0)
    } finally {
        await fixture.close()
    }
})
