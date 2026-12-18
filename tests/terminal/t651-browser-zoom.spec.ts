import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import http from 'http'
import os from 'os'
import path from 'path'
import type { AddressInfo } from 'net'
import WebSocket from 'ws'
import { launchAppWithWorkspaces, closeApp, type LaunchResult } from './helpers'

/**
 * T651 — Browser tab page zoom (fb-1218 f0b2f6c1 · 5bb5d757). Keys pressed inside a page reach the guest's own
 * `before-input-event` (not the window's — measured while building this), so they go in through the guest; keys with
 * the focus in the toolbar go through the window, as T209. Judged at the ends: the guest's zoom factor, the page's own
 * `devicePixelRatio`, the toolbar's badge, the terminals' font, and where an agent's click lands.
 */

const SHOTS = process.env.T651_SHOTS
const LABEL = process.env.T651_LABEL ?? 'after'
const SESSION = 's-t651-shell'

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.screenshot({ path: path.join(SHOTS, `${name}-${LABEL}.png`) })
}

const PAGE = (title: string): string => `<!doctype html><html><head><title>${title}</title></head><body style="margin:0;height:3000px;font:16px sans-serif">
<h1 style="margin:20px">Zoom me</h1>
<button id="hit" style="position:absolute;left:300px;top:200px;width:120px;height:40px;background:#e11d48;border:0" onclick="document.title='clicked ' + Date.now()">Hit</button>
<div id="map" style="position:absolute;left:20px;top:120px;width:200px;height:150px;background:#ddd"></div>
<script>document.getElementById('map').addEventListener('wheel', (e) => { if (e.ctrlKey) { e.preventDefault(); document.title = 'map took the pinch' } }, { passive: false })</script>
</body></html>`

async function startServer(): Promise<{ port: number; close: () => Promise<void> }> {
    const server = http.createServer((req, res) => {
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        res.end(PAGE(`T651 ${req.url}`))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as AddressInfo
    return { port, close: () => new Promise((resolve) => server.close(() => resolve())) }
}

async function controlApi(home: string, caller: string): Promise<(method: string, route: string, body?: object) => Promise<{ status: number; json: any }>> {
    const file = path.join(home, 'control-api.json')
    await expect.poll(() => fs.existsSync(file), { timeout: 15_000 }).toBe(true)
    const discovery = JSON.parse(fs.readFileSync(file, 'utf-8')) as { url: string; token: string }
    return async (method, route, body) => {
        const headers: Record<string, string> = { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't651', 'X-Caller-Session': caller }
        const res = await fetch(discovery.url + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
        const text = await res.text()
        return { status: res.status, json: text ? JSON.parse(text) : null }
    }
}

/** The guest showing `urlPart`: its zoom factor, or a script's answer in the page. */
function guestZoom(app: ElectronApplication, urlPart: string): Promise<number | null> {
    return app.evaluate(({ webContents }, part) => {
        const guest = webContents.getAllWebContents().find((c) => c.getType() === 'webview' && c.getURL().includes(part))
        return guest ? Math.round(guest.getZoomFactor() * 1000) / 1000 : null
    }, urlPart)
}

function inGuest<T>(app: ElectronApplication, urlPart: string, code: string): Promise<T> {
    return app.evaluate(({ webContents }, [part, script]) => {
        const guest = webContents.getAllWebContents().find((c) => c.getType() === 'webview' && c.getURL().includes(part))
        return guest ? guest.executeJavaScript(script) : null
    }, [urlPart, code] as const) as Promise<T>
}

/** A key into the page itself: the guest's input path, as a real key with the focus inside the page. */
function keyInPage(app: ElectronApplication, urlPart: string, keyCode: string, extra: string[] = []): Promise<void> {
    return app.evaluate(({ webContents }, [part, code, more]) => {
        const guest = webContents.getAllWebContents().find((c) => c.getType() === 'webview' && c.getURL().includes(part as string))
        const modifiers = [process.platform === 'darwin' ? 'meta' : 'control', ...(more as string[])] as Electron.InputEvent['modifiers']
        guest?.sendInputEvent({ type: 'keyDown', keyCode: code as string, modifiers })
        guest?.sendInputEvent({ type: 'keyUp', keyCode: code as string, modifiers })
    }, [urlPart, keyCode, extra] as const)
}

/** The CDP endpoint a session gets for the tab, as an agent would use it: one request, one answer. */
async function cdpCall(endpoint: string, targetId: string, method: string, params: object): Promise<any> {
    const socket = new WebSocket(endpoint)
    await new Promise<void>((resolve, reject) => {
        socket.once('open', () => resolve())
        socket.once('error', reject)
    })
    let next = 1
    const send = (name: string, body: object, sessionId?: string): Promise<any> => new Promise((resolve) => {
        const id = next++
        const onMessage = (data: WebSocket.RawData): void => {
            const message = JSON.parse(data.toString())
            if (message.id !== id) return
            socket.off('message', onMessage)
            resolve(message)
        }
        socket.on('message', onMessage)
        socket.send(JSON.stringify({ id, method: name, params: body, ...(sessionId ? { sessionId } : {}) }))
    })
    try {
        const attached = await send('Target.attachToTarget', { targetId, flatten: true })
        return await send(method, params, attached.result.sessionId)
    } finally {
        socket.close()
    }
}

/** `up` is the wheel's Electron sign: positive scrolls up, which the page reads as a negative deltaY (a pinch outward). */
function wheelInPage(app: ElectronApplication, urlPart: string, at: { x: number; y: number }, up: number, modifier: 'meta' | 'control' | null): Promise<void> {
    return app.evaluate(({ webContents }, [part, point, delta, mod]) => {
        const guest = webContents.getAllWebContents().find((c) => c.getType() === 'webview' && c.getURL().includes(part as string))
        guest?.sendInputEvent({ type: 'mouseWheel', x: (point as { x: number }).x, y: (point as { y: number }).y, deltaX: 0, deltaY: delta as number, modifiers: mod ? [mod as 'meta'] : [] } as Electron.MouseWheelInputEvent)
    }, [urlPart, at, up, modifier] as const)
}

/** A key with the focus in the window (the toolbar): main's `before-input-event` turns it into `terminal-zoom`. */
function keyInWindow(app: ElectronApplication, keyCode: string): Promise<void> {
    return app.evaluate(({ BrowserWindow }, code) => {
        const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().includes('index.html'))
        win?.webContents.sendInputEvent({ type: 'keyDown', keyCode: code, modifiers: ['meta'] })
        win?.webContents.sendInputEvent({ type: 'keyUp', keyCode: code, modifiers: ['meta'] })
    }, keyCode)
}

const fontSize = (page: Page): Promise<number | null> =>
    page.evaluate((id) => (window as unknown as { __termDebug: { fontSize: (id: string) => number | null } }).__termDebug.fontSize(id), SESSION)

/** A blank tab in front, its address field cleared and taking the typing. */
async function openBlankTab(page: Page): Promise<void> {
    const before = await page.locator('[data-page-tab^="app:browser:"]').count()
    await page.locator('[data-browser-new-tab]').click()
    await expect(page.locator('[data-page-tab^="app:browser:"]')).toHaveCount(before + 1)
    await expect(page.locator('[data-browser-empty]')).toBeVisible()
    await expect(page.locator('[data-browser-address]')).toBeFocused()
    await expect(page.locator('[data-browser-address]')).toHaveValue('')
}

const badge = (page: Page) => page.locator('[data-browser-zoom]')

test.describe('T651 Browser tab page zoom', () => {
    let ctx: LaunchResult | undefined
    let server: { port: number; close: () => Promise<void> } | undefined
    const temps: string[] = []
    test.afterEach(async () => {
        if (ctx) await closeApp(ctx)
        ctx = undefined
        await server?.close()
        server = undefined
        for (const made of temps.splice(0)) fs.rmSync(made, { recursive: true, force: true })
    })

    test('⌘+ ⌘- ⌘0, ⌘ wheel and pinch zoom only the tab in front; the tab keeps its zoom; an agent click still lands', async () => {
        test.setTimeout(180_000)
        server = await startServer()
        const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t651-ws-'))
        const apiHome = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t651-api-'))
        temps.push(folder, apiHome)
        ctx = await launchAppWithWorkspaces([{ id: 'ws-t651', name: 'T651 project', path: folder, sessions: [{ id: SESSION, name: 'T651 shell' }] }], {
            settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 } },
            env: { CLIMANAGER_HOME: apiHome }
        })
        const { page, app } = ctx
        await page.setViewportSize({ width: 1280, height: 860 })
        const startFont = await fontSize(page)
        expect(startFont).toBeGreaterThan(0)
        const a = `127.0.0.1:${server.port}/a`
        const b = `localhost:${server.port}/b`
        const a2 = `127.0.0.1:${server.port}/same-host`

        await page.locator('[data-browser-button]').click()
        await page.locator('[data-browser-address]').fill(a)
        await page.locator('[data-browser-address]').press('Enter')
        await expect(page.locator('[data-browser-tab] [data-browser-tab-title]').first()).toHaveText('T651 /a', { timeout: 20_000 })
        await expect(badge(page)).toHaveCount(0)
        const ratio100 = await inGuest<number>(app, '/a', 'devicePixelRatio')

        // keys inside the page: two steps in, one out, ⌘0 back — the page draws larger, the terminals keep their font
        await keyInPage(app, '/a', '=')
        await keyInPage(app, '/a', '=')
        if (SHOTS) {
            await page.waitForTimeout(500)
            await shot(page, 'f0b2f6c1-browser')
        }
        await expect.poll(() => guestZoom(app, '/a')).toBe(1.25)
        await expect(badge(page)).toHaveText('125%')
        await expect.poll(() => inGuest<number>(app, '/a', 'devicePixelRatio')).toBeCloseTo(ratio100 * 1.25, 2)
        expect(await fontSize(page)).toBe(startFont)
        await keyInPage(app, '/a', '-')
        await expect.poll(() => guestZoom(app, '/a')).toBe(1.1)
        await expect(badge(page)).toHaveText('110%')
        await keyInPage(app, '/a', '0')
        await expect.poll(() => guestZoom(app, '/a')).toBe(1)
        await expect(badge(page)).toHaveCount(0)

        // only ⌘ alone (⌘⇧ for +) is the zoom: ⌥⌘= and ⌃⌘- stay the page's
        await inGuest(app, '/a', `window.__keys = []; addEventListener('keydown', (e) => { if (e.metaKey || e.ctrlKey) window.__keys.push(e.key) })`)
        await keyInPage(app, '/a', '=', ['alt'])
        await keyInPage(app, '/a', '-', [process.platform === 'darwin' ? 'control' : 'meta'])
        await expect.poll(() => inGuest<number>(app, '/a', 'window.__keys.length')).toBe(2)
        expect(await guestZoom(app, '/a')).toBe(1)
        await expect(badge(page)).toHaveCount(0)

        // the focus in the toolbar: the window's keys zoom the tab in front, not the terminals
        await page.locator('[data-browser-address]').focus()
        await keyInWindow(app, '=')
        await expect.poll(() => guestZoom(app, '/a')).toBe(1.1)
        expect(await fontSize(page)).toBe(startFont)

        // ⌘ wheel and a pinch (a wheel with ctrl) zoom in and do not scroll; ⌘ wheel the other way zooms out; a plain
        // wheel scrolls; a page that takes its own pinch keeps it
        await wheelInPage(app, '/a', { x: 600, y: 300 }, 100, 'meta')
        await expect.poll(() => guestZoom(app, '/a')).toBeGreaterThan(1.1)
        const afterMetaWheel = (await guestZoom(app, '/a'))!
        await wheelInPage(app, '/a', { x: 600, y: 300 }, 50, 'control')
        await expect.poll(() => guestZoom(app, '/a')).toBeGreaterThan(afterMetaWheel)
        expect(await inGuest<number>(app, '/a', 'scrollY')).toBe(0)
        const zoomedIn = (await guestZoom(app, '/a'))!
        await wheelInPage(app, '/a', { x: 600, y: 300 }, -30, 'meta')
        await expect.poll(() => guestZoom(app, '/a')).toBeLessThan(zoomedIn)
        expect(await inGuest<number>(app, '/a', 'scrollY')).toBe(0)
        const afterPinch = (await guestZoom(app, '/a'))!
        await wheelInPage(app, '/a', { x: 120 * afterPinch, y: 195 * afterPinch }, 80, 'control')
        await expect.poll(() => inGuest<string>(app, '/a', 'document.title')).toBe('map took the pinch')
        expect(await guestZoom(app, '/a')).toBe(afterPinch)
        await wheelInPage(app, '/a', { x: 600, y: 300 }, -200, null)
        await expect.poll(() => inGuest<number>(app, '/a', 'scrollY')).toBeGreaterThan(0)
        expect(await guestZoom(app, '/a')).toBe(afterPinch)
        await inGuest(app, '/a', 'window.scrollTo(0, 0)')

        // the badge says the zoom and sets 100% when pressed
        await expect(badge(page)).toHaveText(`${Math.round(afterPinch * 100)}%`)
        await badge(page).click()
        await expect.poll(() => guestZoom(app, '/a')).toBe(1)
        await expect(badge(page)).toHaveCount(0)

        // each tab keeps its own: 150% on /a, a new tab on another host starts at 100%, /a comes back at 150%
        for (let step = 0; step < 3; step++) await keyInPage(app, '/a', '=')
        await expect.poll(() => guestZoom(app, '/a')).toBe(1.5)
        await openBlankTab(page)
        await page.locator('[data-browser-address]').fill(b)
        await page.locator('[data-browser-address]').press('Enter')
        await expect.poll(() => guestZoom(app, '/b'), { timeout: 20_000 }).toBe(1)
        await expect(badge(page)).toHaveCount(0)
        const pageTabs = page.locator('[data-page-tab^="app:browser:"]')
        await expect(pageTabs).toHaveCount(2)
        await pageTabs.first().click()
        await expect(badge(page)).toHaveText('150%')
        expect(await guestZoom(app, '/a')).toBe(1.5)

        // the same host in a second tab: Chromium shares one zoom per host, so each tab gets its own back when it shows
        await openBlankTab(page)
        await page.locator('[data-browser-address]').fill(a2)
        await page.locator('[data-browser-address]').press('Enter')
        await expect.poll(() => guestZoom(app, '/same-host'), { timeout: 20_000 }).toBe(1)
        await expect(badge(page)).toHaveCount(0)
        await pageTabs.first().click()
        await expect.poll(() => guestZoom(app, '/a')).toBe(1.5)
        await expect(badge(page)).toHaveText('150%')
        // the tab in the back loads a page on that host: the one in front keeps its zoom, as its badge says
        await app.evaluate(({ webContents }) => webContents.getAllWebContents().find((c) => c.getType() === 'webview' && c.getURL().includes('/same-host'))?.reload())
        await expect.poll(() => inGuest<string>(app, '/same-host', 'document.readyState'), { timeout: 20_000 }).toBe('complete')
        await page.waitForTimeout(500)
        expect(await guestZoom(app, '/a')).toBe(1.5)
        await expect(badge(page)).toHaveText('150%')

        // a page load in the tab (another host) keeps the tab's zoom
        await inGuest(app, '/a', `location.href = 'http://${b.replace('/b', '/a-moved')}'`)
        await expect.poll(() => guestZoom(app, '/a-moved'), { timeout: 20_000 }).toBe(1.5)
        await expect(badge(page)).toHaveText('150%')
        expect(await fontSize(page)).toBe(startFont)
        await shot(page, '5bb5d757-browser')

        // an agent's click on a zoomed tab lands on the element (the page measures CSS pixels, input lands in the view's),
        // and a CDP client's Input.dispatchMouseEvent (CSS pixels) lands too
        const agent = await controlApi(apiHome, SESSION)
        const tabId = await pageTabs.first().getAttribute('data-page-tab').then((value) => value!.replace('app:browser:', ''))
        const snap = await agent('GET', `/v1/browser/tabs/${tabId}/snapshot`)
        expect(snap.status).toBe(200)
        const hit = snap.json.elements.find((element: { name: string }) => element.name === 'Hit')
        expect((await agent('POST', `/v1/browser/tabs/${tabId}/click`, { ref: hit.ref })).status).toBe(200)
        await expect.poll(() => inGuest<string>(app, '/a-moved', 'document.title')).toMatch(/^clicked /)
        await inGuest(app, '/a-moved', `document.title = 'before cdp'`)
        const cdp = await app.evaluate(async ({ webContents }) => {
            const guest = webContents.getAllWebContents().find((c) => c.getType() === 'webview' && c.getURL().includes('/a-moved'))!
            guest.debugger.attach('1.3')
            try {
                for (const type of ['mousePressed', 'mouseReleased']) await guest.debugger.sendCommand('Input.dispatchMouseEvent', { type, x: 360, y: 220, button: 'left', clickCount: 1 })
                return await guest.executeJavaScript('document.title')
            } finally {
                guest.debugger.detach()
            }
        })
        expect(cdp).toMatch(/^clicked /)
        expect(await guestZoom(app, '/a-moved')).toBe(1.5)

        // while a session holds the tab, ⌘= in the page is not taken: an agent's own key presses do not move the person's zoom
        await keyInPage(app, '/a-moved', '=')
        await page.waitForTimeout(500)
        expect(await guestZoom(app, '/a-moved')).toBe(1.5)
        await expect(badge(page)).toHaveText('150%')

        // a CDP screenshot clipped to the button (CSS pixels) is the button on a zoomed page, not what lies at those view pixels
        const endpoint = await agent('POST', `/v1/browser/tabs/${tabId}/cdp`)
        expect(endpoint.status).toBe(200)
        const picture = await cdpCall(endpoint.json.endpoint, `climanager-tab-${tabId}`, 'Page.captureScreenshot', { clip: { x: 300, y: 200, width: 120, height: 40, scale: 1 } })
        const sample = await app.evaluate(({ nativeImage }, data) => {
            const image = nativeImage.createFromBuffer(Buffer.from(data, 'base64'))
            const { width, height } = image.getSize()
            const bitmap = image.toBitmap()
            const at = (Math.floor(height / 2) * width + Math.floor(width / 10)) * 4
            return { width, height, rgb: [bitmap[at + 2], bitmap[at + 1], bitmap[at]] }
        }, picture.result.data as string)
        expect(sample.width / sample.height).toBeCloseTo(3, 1)
        expect(sample.rgb[0]).toBeGreaterThan(200)
        expect(sample.rgb[1]).toBeLessThan(60)
        expect(sample.rgb[2]).toBeLessThan(110)
        await expect(page.locator('[data-browser-page][data-active="true"]')).toBeVisible()
    })
})
