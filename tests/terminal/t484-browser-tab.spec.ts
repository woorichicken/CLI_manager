import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import http from 'http'
import os from 'os'
import path from 'path'
import type { AddressInfo } from 'net'
import { launchAppWithWorkspaces, closeApp, type LaunchResult } from './helpers'

/**
 * T484 — the in-app Browser tab (decision 0026, after Orca's per-worktree browser). A local http server stands in for a
 * dev server. Judged at the ends: the page's own title (what its script could reach), main's cookie stores, the files
 * a screenshot writes, the Control API's answers and the session's saved Chat draft.
 */

const SHOTS = process.env.T484_SHOTS
const LABEL = process.env.T484_LABEL ?? 'after'

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.screenshot({ path: path.join(SHOTS, `${LABEL}-${name}.png`) })
}

const PAGE = `<!doctype html><html><head><title>pending</title></head><body style="margin:0;font:16px sans-serif">
<button id="big" style="position:fixed;left:20px;top:20px;width:200px;height:80px;background:#2563eb;color:#fff">Pay now</button>
<div style="position:fixed;left:20px;top:120px">
  <input id="name" placeholder="Your name"> <button id="add" onclick="document.getElementById('out').textContent='Hello ' + document.getElementById('name').value">Add</button>
  <p id="out">nobody yet</p>
  <a id="popup" href="/second" target="_blank">open second</a>
  <a id="file" href="file:///etc/hosts">local file</a>
  <a id="app-scheme" href="climanager-doc://doc/t484/x.html">app scheme</a>
  <a id="custom-scheme" href="t484-nowhere://open">custom scheme</a>
</div>
<script>
  document.cookie = 't484=browser-only; path=/';
  document.title = 'T484 page api:' + typeof window.api + ' require:' + typeof require + ' process:' + typeof process;
</script></body></html>`

async function startServer(): Promise<{ url: string; close: () => Promise<void> }> {
    const server = http.createServer((req, res) => {
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        if (req.url?.startsWith('/second')) res.end('<!doctype html><title>Second page</title><p>second</p>')
        else res.end(PAGE)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as AddressInfo
    return { url: `http://127.0.0.1:${port}/`, close: () => new Promise((resolve) => server.close(() => resolve())) }
}

async function controlApi(home: string, caller?: string): Promise<(method: string, route: string, body?: object) => Promise<{ status: number; json: any }>> {
    const file = path.join(home, 'control-api.json')
    await expect.poll(() => fs.existsSync(file), { timeout: 15_000 }).toBe(true)
    const discovery = JSON.parse(fs.readFileSync(file, 'utf-8')) as { url: string; token: string }
    return async (method, route, body) => {
        const headers: Record<string, string> = { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't484' }
        if (caller) headers['X-Caller-Session'] = caller
        const res = await fetch(discovery.url + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
        const text = await res.text()
        return { status: res.status, json: text ? JSON.parse(text) : null }
    }
}

const tabChips = (page: Page) => page.locator('[data-browser-tab]')
const browserPageTabs = (page: Page) => page.locator('[data-page-tab^="app:browser:"]')

test.describe('T484 in-app Browser tab', () => {
    let ctx: LaunchResult | undefined
    let server: { url: string; close: () => Promise<void> } | undefined
    const temps: string[] = []
    const temp = (prefix: string): string => {
        const made = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
        temps.push(made)
        return made
    }
    test.afterEach(async () => {
        if (ctx) await closeApp(ctx)
        ctx = undefined
        await server?.close()
        server = undefined
        for (const made of temps.splice(0)) fs.rmSync(made, { recursive: true, force: true })
    })

    test('person: header button → address → the page loads in its own sandboxed, separate-cookie tab', async () => {
        test.setTimeout(120_000)
        server = await startServer()
        const folder = temp('climanager-t484-ws-')
        ctx = await launchAppWithWorkspaces([{ id: 'ws-t484', name: 'T484 project', path: folder, sessions: [{ id: 's-t484-shell', name: 'T484 shell' }] }], {
            settings: { showHomeWorkspace: false }
        })
        const { page, app } = ctx
        await page.setViewportSize({ width: 1280, height: 860 })

        // the header button opens a blank page as a tab of its own in the main tab row
        await page.locator('[data-browser-button]').click()
        await expect(page.locator('[data-browser-page][data-active="true"]')).toBeVisible()
        await expect(browserPageTabs(page)).toHaveCount(1)
        await expect(tabChips(page).first().locator('[data-browser-tab-title]')).toHaveText('New tab')
        await expect(tabChips(page).first()).toHaveAttribute('data-active', 'true')
        // a blank page says what to do, and the address takes the typing
        await expect(page.locator('[data-browser-empty]')).toBeVisible()
        await expect(page.locator('[data-browser-address]')).toBeFocused()
        await expect(page.locator('[data-browser-toolbar] button[aria-label="Back"]')).toBeDisabled()
        // an address it will not open says why, under the field
        await page.locator('[data-browser-address]').fill('file:///etc/hosts')
        await page.locator('[data-browser-address]').press('Enter')
        await expect(page.locator('[data-browser-address-error]')).toContainText('Only http and https')
        await shot(page, 'empty')

        await page.locator('[data-browser-address]').fill(server.url.replace('http://', ''))
        await page.locator('[data-browser-address]').press('Enter')
        // the page's own script wrote what it could reach: nothing of the app, no Node
        await expect(tabChips(page).first().locator('[data-browser-tab-title]')).toHaveText('T484 page api:undefined require:undefined process:undefined', { timeout: 20_000 })
        // the person's own tab says nothing about who opened it (the tab's tooltip does); the page draws on white, as in any browser
        await expect(page.locator('[data-browser-tab-meta]')).toHaveCount(0)
        await expect(tabChips(page).first()).toHaveAttribute('title', /by you/)
        await expect(page.locator('[data-browser-empty]')).toHaveCount(0)
        await expect(page.locator(`[data-browser-webview="${await tabChips(page).first().getAttribute('data-browser-tab')}"]`)).toHaveCSS('background-color', 'rgb(255, 255, 255)')
        await expect(tabChips(page).first()).toHaveAttribute('data-opened-by', 'person')
        await shot(page, 'loaded')

        // a double-click names the tab; an empty name gives the page title back
        await tabChips(page).first().dblclick()
        const nameField = page.locator('input[aria-label="Tab name"]')
        await expect(nameField).toBeFocused()
        await nameField.fill('Checkout flow')
        await shot(page, 'rename')
        await nameField.press('Enter')
        await expect(tabChips(page).first().locator('[data-browser-tab-title]')).toHaveText('Checkout flow')
        expect(await app.evaluate(async ({ BrowserWindow }) => {
            const tabs = await BrowserWindow.getAllWindows()[0].webContents.executeJavaScript('window.api.browser.state().then((r) => r.ok.tabs.map((t) => t.name))')
            return tabs
        })).toEqual(['Checkout flow'])
        await tabChips(page).first().dblclick()
        await nameField.fill('')
        await nameField.press('Enter')
        await expect(tabChips(page).first().locator('[data-browser-tab-title]')).toHaveText('T484 page api:undefined require:undefined process:undefined')

        // its cookie lives in the Browser's store only
        const cookies = await app.evaluate(async ({ session }) => ({
            browser: (await session.fromPartition('persist:climanager-browser').cookies.get({})).map((c) => c.name),
            app: (await session.defaultSession.cookies.get({})).map((c) => c.name)
        }))
        expect(cookies.browser).toContain('t484')
        expect(cookies.app).not.toContain('t484')

        // the guest really is sandboxed with no preload, whatever the window asked for
        const guest = await app.evaluate(({ webContents }) => {
            const found = webContents.getAllWebContents().find((c) => c.getType() === 'webview')
            if (!found) return null
            const prefs = (found as unknown as { getLastWebPreferences?: () => Record<string, unknown> }).getLastWebPreferences?.() ?? {}
            return { sandbox: prefs.sandbox, nodeIntegration: prefs.nodeIntegration, contextIsolation: prefs.contextIsolation, preload: prefs.preload ?? null }
        })
        expect(guest).toEqual({ sandbox: true, nodeIntegration: false, contextIsolation: true, preload: null })

        // a page cannot attach a webview of its own kind: a second <webview> outside our partition is refused by main
        const refused = await page.evaluate(async () => {
            const element = document.createElement('webview') as HTMLElement & { src: string }
            element.setAttribute('partition', 'persist:somewhere-else')
            element.setAttribute('src', 'about:blank')
            document.body.appendChild(element)
            await new Promise((resolve) => setTimeout(resolve, 1500))
            const id = (element as unknown as { getWebContentsId?: () => number }).getWebContentsId
            let attached = true
            try { id?.call(element) } catch { attached = false }
            element.remove()
            return attached
        })
        expect(refused).toBe(false)

        // in our partition too: a non-http(s) src is refused, and a preload the element asks for is dropped
        const ours = await page.evaluate(async () => {
            const tryAttach = async (src: string, preload?: string): Promise<boolean> => {
                const element = document.createElement('webview') as HTMLElement
                element.setAttribute('partition', 'persist:climanager-browser')
                element.setAttribute('data-t484-probe', src)
                if (preload) element.setAttribute('preload', preload)
                element.setAttribute('src', src)
                document.body.appendChild(element)
                await new Promise((resolve) => setTimeout(resolve, 1500))
                let attached = true
                try { (element as unknown as { getWebContentsId: () => number }).getWebContentsId() } catch { attached = false }
                return attached
            }
            return { file: await tryAttach('file:///etc/hosts'), preloaded: await tryAttach('about:blank', 'file:///tmp/t484-preload.js') }
        })
        expect(ours.file).toBe(false)
        expect(ours.preloaded).toBe(true)
        const probe = await app.evaluate(({ webContents }) => {
            const found = webContents.getAllWebContents().find((c) => c.getType() === 'webview' && c.getURL() === 'about:blank')
            const prefs = (found as unknown as { getLastWebPreferences?: () => Record<string, unknown> })?.getLastWebPreferences?.() ?? {}
            return { found: Boolean(found), preload: prefs.preload ?? null, sandbox: prefs.sandbox }
        })
        expect(probe).toEqual({ found: true, preload: null, sandbox: true })
        await page.evaluate(() => document.querySelectorAll('[data-t484-probe]').forEach((element) => element.remove()))

        // a page asking for a permission is told no (only clipboard writes and fullscreen are allowed)
        const permission = await app.evaluate(async ({ webContents }) => {
            const found = webContents.getAllWebContents().find((c) => c.getType() === 'webview' && c.getURL().startsWith('http'))
            return found?.executeJavaScript(`Promise.all([Notification.requestPermission(), navigator.permissions.query({ name: 'geolocation' }).then((p) => p.state)])`, true)
        })
        expect(permission).toEqual(['denied', 'denied'])

        // target=_blank becomes a second tab in the strip, not a window
        // Playwright lists each <webview> as a page too: count Electron's windows
        const windowCount = (): Promise<number> => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
        const windowsBefore = await windowCount()
        await app.evaluate(async ({ webContents }) => {
            const found = webContents.getAllWebContents().find((c) => c.getType() === 'webview')
            await found?.executeJavaScript(`document.getElementById('popup').click()`, true)
        })
        await expect(tabChips(page)).toHaveCount(2, { timeout: 10_000 })
        await expect(tabChips(page).nth(1).locator('[data-browser-tab-title]')).toHaveText('Second page', { timeout: 15_000 })
        await shot(page, 'two-tabs')
        if (SHOTS) {
            await page.setViewportSize({ width: 900, height: 700 })
            await shot(page, 'two-tabs-900')
            await page.setViewportSize({ width: 1280, height: 860 })
        }
        expect(await windowCount()).toBe(windowsBefore)

        // links out of http(s) do not navigate. Chromium refuses file: and the app's scheme here by itself; a scheme it would
        // hand to the OS reaches main's will-navigate, which must turn it down (seen by a listener added after the guard)
        await tabChips(page).first().click()
        await app.evaluate(({ webContents }) => {
            const found = webContents.getAllWebContents().find((c) => c.getType() === 'webview' && c.getURL().endsWith('/'))
            const seen: Array<{ url: string; prevented: boolean }> = []
            ;(globalThis as unknown as { t484Navigations: typeof seen }).t484Navigations = seen
            found?.on('will-navigate', (event) => { seen.push({ url: event.url, prevented: event.defaultPrevented }) })
        })
        for (const link of ['file', 'app-scheme', 'custom-scheme']) {
            await app.evaluate(async ({ webContents }, id) => {
                const found = webContents.getAllWebContents().find((c) => c.getType() === 'webview' && c.getURL().endsWith('/'))
                await found?.executeJavaScript(`document.getElementById('${id}').click()`, true)
            }, link)
        }
        await expect.poll(() => app.evaluate(() => (globalThis as unknown as { t484Navigations: Array<{ url: string }> }).t484Navigations.map((entry) => entry.url)), { timeout: 10_000 })
            .toContain('t484-nowhere://open')
        const seen = await app.evaluate(() => (globalThis as unknown as { t484Navigations: Array<{ url: string; prevented: boolean }> }).t484Navigations)
        expect(seen.filter((entry) => !entry.url.startsWith('http')).every((entry) => entry.prevented)).toBe(true)
        const urls = await app.evaluate(({ webContents }) => webContents.getAllWebContents().filter((c) => c.getType() === 'webview').map((c) => c.getURL()))
        expect(urls.filter((url) => !url.startsWith('http'))).toEqual([])

        // Esc from the page sends it back; the tab row keeps it
        await page.locator('[data-browser-page]').focus()
        await page.keyboard.press('Escape')
        await expect(page.locator('[data-browser-page][data-active="true"]')).toHaveCount(0)
        await expect(browserPageTabs(page)).toHaveCount(2)

        // the tab's menu: Copy address puts it on the clipboard; Close tab closes that page and stays closed
        const clipboardBefore = await app.evaluate(({ clipboard }) => clipboard.readText())
        try {
            await tabChips(page).last().click({ button: 'right' })
            await expect(page.locator('[data-browser-tab-menu] [role="menuitem"]')).toHaveText(['Rename…', 'Copy address', 'Reload', 'Close tab'])
            await expect(page.locator('[data-browser-tab-menu] [role="menuitem"]').first()).toBeFocused()
            await page.keyboard.press('ArrowUp')
            await expect(page.locator('[data-browser-tab-menu] [role="menuitem"]').last()).toBeFocused()
            await page.locator('[data-browser-tab-menu] [role="menuitem"]', { hasText: 'Copy address' }).click()
            await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe(server.url + 'second')
        } finally {
            await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), clipboardBefore)
        }
        await tabChips(page).last().click({ button: 'right' })
        await page.keyboard.press('Escape')
        await expect(page.locator('[data-browser-tab-menu]')).toHaveCount(0)
        await tabChips(page).last().click({ button: 'right' })
        await page.locator('[data-browser-tab-menu] [role="menuitem"]', { hasText: 'Close tab' }).click()
        await expect(browserPageTabs(page)).toHaveCount(1)
        await page.waitForTimeout(500)
        await expect(browserPageTabs(page)).toHaveCount(1)
        await expect.poll(() => app.evaluate(({ webContents }) => webContents.getAllWebContents().filter((c) => c.getType() === 'webview' && !c.isDestroyed()).length)).toBe(1)
    })

    test('agent: any session uses any tab, one at a time — the holder releases, idles out, or the person takes it back', async () => {
        test.setTimeout(150_000)
        server = await startServer()
        const apiHome = temp('climanager-t484-api-')
        const folder = temp('climanager-t484-ws-')
        ctx = await launchAppWithWorkspaces([{
            id: 'ws-t484', name: 'T484 project', path: folder,
            sessions: [{ id: 's-t484-agent', name: 'T484 agent' }, { id: 's-t484-other', name: 'T484 other' }]
        }], {
            settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 } },
            env: { CLIMANAGER_HOME: apiHome, CLIMANAGER_TEST_BROWSER_CLAIM_MS: '1500' }
        })
        const { page, userDataDir } = ctx
        await page.setViewportSize({ width: 1280, height: 860 })
        const agent = await controlApi(apiHome, 's-t484-agent')
        const other = await controlApi(apiHome, 's-t484-other')
        const anonymous = await controlApi(apiHome)

        // the page is closed: opening a tab puts the Browser in the tab row, in the back
        const opened = await agent('POST', '/v1/browser/tabs', { url: server.url, tags: ['qa'] })
        expect(opened.status).toBe(201)
        expect(opened.json).toMatchObject({ sessionId: 's-t484-agent', openedByLabel: 'T484 agent', tags: ['qa'], yours: true, inUse: { by: 'T484 agent', sessionId: 's-t484-agent', cdp: false } })
        const tabId = opened.json.id as string
        await expect(page.locator(`[data-page-tab="app:browser:${tabId}"]`)).toHaveCount(1)
        await expect(page.locator('[data-browser-page][data-active="true"]')).toHaveCount(0)

        // snapshot (waits for the tab to load in the back) → fill → click → the page changed
        await expect.poll(async () => (await agent('GET', `/v1/browser/tabs/${tabId}/snapshot`)).json?.title, { timeout: 20_000 }).toContain('T484 page')
        const snap = (await agent('GET', `/v1/browser/tabs/${tabId}/snapshot`)).json
        const input = snap.elements.find((element: { tag: string; name: string }) => element.tag === 'input')
        const add = snap.elements.find((element: { tag: string; name: string }) => element.name === 'Add')
        expect(input?.ref).toMatch(/^@e\d+$/)
        expect(add?.ref).toMatch(/^@e\d+$/)
        expect((await agent('POST', `/v1/browser/tabs/${tabId}/fill`, { ref: input.ref, text: 'Robin' })).status).toBe(200)
        expect((await agent('POST', `/v1/browser/tabs/${tabId}/click`, { ref: add.ref })).status).toBe(200)
        await expect.poll(async () => (await agent('GET', `/v1/browser/tabs/${tabId}/snapshot`)).json.text, { timeout: 10_000 }).toContain('Hello Robin')

        // while it is in use, another session and a caller without one wait (409 tab_in_use); no file: either way
        const refusedOther = await other('POST', `/v1/browser/tabs/${tabId}/click`, { ref: add.ref })
        expect(refusedOther.status).toBe(409)
        expect(refusedOther.json.error?.code ?? refusedOther.json.code).toBe('tab_in_use')
        expect((await anonymous('GET', `/v1/browser/tabs/${tabId}/snapshot`)).status).toBe(409)
        expect((await other('POST', `/v1/browser/tabs/${tabId}/tags`, { tags: ['theirs'] })).status).toBe(409)
        expect((await agent('POST', `/v1/browser/tabs/${tabId}/navigate`, { url: 'file:///etc/hosts' })).status).toBe(400)
        expect((await other('DELETE', `/v1/browser/tabs/${tabId}/claim`)).status).toBe(409)

        // the tab row shows who opened it and who is using it
        await page.locator(`[data-page-tab="app:browser:${tabId}"]`).click()
        const chip = page.locator(`[data-browser-tab="${tabId}"]`)
        await expect(page.locator('[data-browser-tab-meta]')).toHaveText('by T484 agent · #qa')
        // while an agent holds it the page says so, the address is read-only, and the strip takes it back
        await expect(page.locator('[data-browser-in-use-strip]')).toContainText('T484 agent is using this tab')
        await expect(page.locator('[data-browser-address]')).toHaveAttribute('readonly', '')
        await expect(page.locator('[data-browser-address]')).toHaveValue(server.url)
        await expect(page.locator('[data-browser-pick]')).toBeDisabled()
        await expect(page.locator('[data-browser-session]')).toBeDisabled()
        const heldBox = await page.locator(`[data-browser-webview="${tabId}"]`).boundingBox()

        // an agent names its tab in the person's row; another session cannot rename a tab it does not hold
        const named = await agent('POST', `/v1/browser/tabs/${tabId}/name`, { name: 'QA  login\n page' })
        expect(named.status).toBe(200)
        expect(named.json.name).toBe('QA login page')
        await expect(chip.locator('[data-browser-tab-title]')).toHaveText('QA login page')
        expect((await other('POST', `/v1/browser/tabs/${tabId}/name`, { name: 'mine now' })).status).toBe(409)
        expect((await agent('POST', `/v1/browser/tabs/${tabId}/name`, { name: 42 })).status).toBe(400)
        await expect(chip).toHaveAttribute('data-session', 's-t484-agent')
        await expect(chip).toHaveAttribute('data-in-use', 'T484 agent')
        await shot(page, 'agent-tab')

        // screenshot: a PNG on this Mac, 0600
        const picture = await agent('GET', `/v1/browser/tabs/${tabId}/screenshot`)
        expect(picture.status).toBe(200)
        expect(picture.json.path.startsWith(userDataDir)).toBe(true)
        expect(fs.statSync(picture.json.path).mode & 0o777).toBe(0o600)
        expect(fs.readFileSync(picture.json.path).subarray(1, 4).toString()).toBe('PNG')

        const gone = http.createServer((_request, response) => { response.writeHead(204).end() })
        await new Promise<void>((resolve) => gone.listen(0, '127.0.0.1', resolve))
        const closedPort = (gone.address() as { port: number }).port
        const empty = await agent('POST', `/v1/browser/tabs/${tabId}/navigate`, { url: `http://127.0.0.1:${closedPort}/` })
        expect(empty.status).toBe(200)
        expect(empty.json.url).toBe(opened.json.url)
        gone.closeAllConnections()
        await new Promise((resolve) => gone.close(resolve))
        const refused = await agent('POST', `/v1/browser/tabs/${tabId}/navigate`, { url: `http://127.0.0.1:${closedPort}/` })
        expect(refused.status).toBe(409)
        expect(JSON.stringify(refused.json)).toContain('page_not_loaded')
        expect(JSON.stringify(refused.json)).toContain('ERR_CONNECTION_REFUSED')
        const back = await agent('POST', `/v1/browser/tabs/${tabId}/navigate`, { url: server.url })
        expect(back.status).toBe(200)
        expect(back.json.url).toBe(opened.json.url)

        // the holder lets go → the other session may use it, and now holds it
        expect((await agent('DELETE', `/v1/browser/tabs/${tabId}/claim`)).status).toBe(200)
        await expect(chip).not.toHaveAttribute('data-in-use', /.+/)
        const otherSnap = await other('GET', `/v1/browser/tabs/${tabId}/snapshot`)
        expect(otherSnap.status).toBe(200)
        expect(otherSnap.json.tab).toMatchObject({ yours: true, inUse: { by: 'T484 other' } })
        await expect(chip).toHaveAttribute('data-in-use', 'T484 other')
        expect((await agent('GET', `/v1/browser/tabs/${tabId}/snapshot`)).status).toBe(409)

        // the person takes it back with the badge — sooner than the 1.5 s idle limit could have
        expect((await other('GET', `/v1/browser/tabs/${tabId}/snapshot`)).status).toBe(200)
        await chip.locator('[data-browser-tab-release]').click()
        await expect(chip).not.toHaveAttribute('data-in-use', /.+/, { timeout: 1_000 })
        expect((await agent('GET', `/v1/browser/tabs/${tabId}/snapshot`)).status).toBe(200)
        // …or with the strip under the toolbar
        await expect(page.locator('[data-browser-in-use-strip]')).toContainText('T484 agent')
        await page.locator('[data-browser-take-back]').click()
        await expect(chip).not.toHaveAttribute('data-in-use', /.+/, { timeout: 1_000 })
        await expect(page.locator('[data-browser-in-use-strip]')).toHaveCount(0)
        // the strip lay over the page: the page kept its size, so an agent's coordinates did not move
        expect(await page.locator(`[data-browser-webview="${tabId}"]`).boundingBox()).toEqual(heldBox)

        // an idle holder (no CDP client) lets go by itself (1.5 s in this test, 60 s in the app)
        await expect.poll(async () => (await other('GET', `/v1/browser/tabs/${tabId}/snapshot`)).status, { timeout: 10_000 }).toBe(200)

        // the person's own tab: any session may use it too
        await page.locator('[data-browser-new-tab]').click()
        await page.locator('[data-browser-address]').fill(server.url + 'second')
        await page.locator('[data-browser-address]').press('Enter')
        await expect.poll(async () => (await agent('GET', '/v1/browser/tabs')).json.tabs.length, { timeout: 15_000 }).toBe(2)
        const list = (await agent('GET', '/v1/browser/tabs')).json
        const mine = list.tabs.find((tab: { id: string }) => tab.id !== tabId)
        expect(mine).toMatchObject({ openedBy: { kind: 'person' }, sessionId: null, yours: false, inUse: null })
        await expect.poll(async () => (await agent('GET', `/v1/browser/tabs/${mine.id}/snapshot`)).json?.title, { timeout: 15_000 }).toBe('Second page')

        // close: not while another session uses it; then gone from the API and the strip
        expect((await other('GET', `/v1/browser/tabs/${tabId}/snapshot`)).status).toBe(200)
        expect((await agent('DELETE', `/v1/browser/tabs/${tabId}`)).status).toBe(409)
        await expect.poll(async () => (await agent('DELETE', `/v1/browser/tabs/${tabId}`)).status, { timeout: 10_000 }).toBe(200)
        await expect(page.locator(`[data-browser-tab="${tabId}"]`)).toHaveCount(0)
        expect((await agent('GET', `/v1/browser/tabs/${tabId}/snapshot`)).status).toBe(404)
    })

    test('pick: point at an element → its description lands in the session’s input box, not sent', async () => {
        test.setTimeout(120_000)
        server = await startServer()
        const folder = temp('climanager-t484-ws-')
        ctx = await launchAppWithWorkspaces([{
            id: 'ws-t484', name: 'T484 project', path: folder,
            sessions: [{ id: 's-t484-shell', name: 'T484 shell' }, { id: 's-t484-claude', name: 'T484 claude', cliToolName: 'claude' }]
        }], { settings: { showHomeWorkspace: false } })
        const { page, userDataDir } = ctx
        await page.setViewportSize({ width: 1280, height: 860 })

        await page.locator('[data-browser-button]').click()
        await page.locator('[data-browser-address]').fill(server.url)
        await page.locator('[data-browser-address]').press('Enter')
        await expect(tabChips(page).first().locator('[data-browser-tab-title]')).toContainText('T484 page', { timeout: 20_000 })

        // Esc ends a pick with nothing chosen
        await page.locator('[data-browser-pick]').click()
        await expect(page.locator('[data-browser-picking]')).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(page.locator('[data-browser-picking]')).toHaveCount(0, { timeout: 5_000 })
        await expect(page.locator('[data-browser-pick-sheet]')).toHaveCount(0)

        await page.locator('[data-browser-pick]').click()
        await expect(page.locator('[data-browser-picking]')).toBeVisible()
        const box = await page.locator(`[data-browser-webview]`).first().boundingBox()
        expect(box).not.toBeNull()
        await page.waitForTimeout(300)
        await page.mouse.move(box!.x + 100, box!.y + 55)
        await page.mouse.move(box!.x + 120, box!.y + 60)
        await page.mouse.click(box!.x + 120, box!.y + 60)
        const sheet = page.locator('[data-browser-pick-sheet]')
        await expect(sheet).toBeVisible({ timeout: 10_000 })
        await expect(sheet).toContainText('Pay now')
        // only agent sessions are offered
        await expect(sheet.locator('[data-browser-pick-session] option')).toHaveText(['T484 claude'])
        await sheet.locator('[data-browser-pick-comment]').fill('Make it fit on a phone')
        // Copy puts the same words on the clipboard, to paste anywhere (the clipboard is put back after)
        const clipboardBefore = await ctx.app.evaluate(({ clipboard }) => clipboard.readText())
        try {
            await sheet.locator('[data-browser-pick-copy]').click()
            await expect(sheet.locator('[data-browser-pick-copy]')).toHaveAttribute('data-copied', 'done')
            await shot(page, 'pick-copied')
            const copied = await ctx.app.evaluate(({ clipboard }) => clipboard.readText())
            expect(copied).toContain('Element: button "Pay now"')
            expect(copied).toContain('> Make it fit on a phone')
        } finally {
            await ctx.app.evaluate(({ clipboard }, text) => clipboard.writeText(text), clipboardBefore)
        }
        await expect(sheet).toBeVisible()
        await shot(page, 'pick-sheet')
        await sheet.locator('[data-browser-pick-insert]').click()

        // the session is on screen and its Chat draft holds the pick — nothing was sent
        await expect(page.locator('[data-browser-page][data-active="true"]')).toHaveCount(0)
        // the page behind is not drawn over the session: a webview showing itself stays visible in a hidden parent
        await expect(page.locator('[data-browser-webview]').first()).toHaveCSS('visibility', 'hidden')
        await expect(page.locator('[data-browser-webview]').first()).toHaveCSS('opacity', '0')
        const onTop = await page.evaluate(() => {
            const composer = document.querySelector('[data-testid="chat-view"][data-session-id="s-t484-claude"]')!.getBoundingClientRect()
            return document.elementFromPoint(composer.left + composer.width / 2, composer.top + 140)?.closest('[data-browser-webview]') ? 'webview' : 'session'
        })
        expect(onTop).toBe('session')
        const draft = await page.evaluate(() => (JSON.parse(localStorage.getItem('chat-drafts') ?? '{}') as Record<string, string>)['s-t484-claude'] ?? '')
        expect(draft).toContain(`From the in-app browser — ${server.url}`)
        expect(draft).toContain('Element: button "Pay now"')
        expect(draft).toContain('#big')
        expect(draft).toContain('> Make it fit on a phone')
        const screenshotLine = draft.split('\n').find((line) => line.startsWith('Screenshot: '))
        expect(screenshotLine).toBeTruthy()
        const picked = screenshotLine!.slice('Screenshot: '.length)
        expect(picked.startsWith(path.join(userDataDir, 'browser-picks') + path.sep)).toBe(true)
        expect(fs.statSync(picked).mode & 0o777).toBe(0o600)
        await shot(page, 'after-insert')
    })
})
