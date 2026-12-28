import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow } from './helpers'

const FORM = `<!doctype html><title>Account form</title>
<style>
body { margin: 0; height: 100vh; display: grid; justify-items: center; align-items: start; background: #f4f5f8; color: #202836; font: 14px system-ui; }
form { width: 232px; margin-top: 152px; background: white; border: 1px solid #dce0eb; border-radius: 12px; padding: 30px; }
h1 { margin: 0 0 20px; font-size: 22px; }
label { display: block; margin-bottom: 18px; }
input, button { box-sizing: border-box; width: 100%; height: 36px; margin-top: 7px; border-radius: 6px; border: 1px solid #bec9df; }
button { margin: 0; background: #2651cc; color: white; }
</style>
<form><h1>Create an account</h1><label>Email<input type="email"></label>
<label>Password<input type="password"></label><button type="button">Create account</button></form>`

const POPUP = `<!doctype html><title>Page Marker popup</title>
<style>
body { margin: 0; background: #202126; color: #f2f4f9; font: 14px system-ui; }
main { box-sizing: border-box; width: 300px; padding: 18px; text-align: center; }
h1 { margin: 0 0 28px; font-size: 15px; }
button { height: 32px; min-width: 140px; border: 1px solid #545b6d; border-radius: 6px; background: none; color: inherit; }
</style>
<main><h1>Page Marker</h1><p>Ready to mark this page</p><button>Mark page</button></main>`

const WIDE_POPUP = `<!doctype html><title>Wide Marker popup</title>
<style>
body { margin: 0; background: #202126; color: #f2f4f9; font: 14px system-ui; }
main { box-sizing: border-box; width: 750px; height: 600px; padding: 28px; }
main.compact { width: 300px; height: 220px; }
main.grown { width: 840px; height: 680px; }
h1 { font-size: 22px; }
section { margin-top: 24px; padding: 18px; border: 1px solid #505666; border-radius: 8px; }
button { margin: 16px 12px 0 0; padding: 8px 12px; color: inherit; background: #343844; border: 1px solid #505666; border-radius: 5px; }
</style>
<main><h1>Wide Marker</h1><section><h2>Page notes</h2><p>This test extension uses a wide popup for its annotation panel.</p>
<button id="compact">Compact view</button><button id="details">Show details</button></section></main>
<script src="wide.js"></script>`

test('T1906 — private extension icons, popup placement and dismissal', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clim-ext-toolbar-'))
    const home = path.join(root, '.climanager')
    const source = path.join(root, 'source')
    fs.mkdirSync(source)
    const server = http.createServer((_, response) => {
        response.setHeader('Content-Type', 'text/html')
        response.end(FORM)
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
    const ctx = await launchAppWithWorkspaces([{ id: 'ext', name: 'Extensions test', path: root, sessions: [] }], {
        noTerminals: true,
        settings: { showHomeWorkspace: false, portFilter: { enabled: true, minPort: 1, maxPort: 1 }, controlApi: { enabled: true, port: 0 } },
        env: {
            HOME: root, CLIMANAGER_HOME: home,
            CLAUDE_CONFIG_DIR: path.join(root, '.claude'), CODEX_HOME: path.join(root, '.codex'),
            CLIMANAGER_TEST_EXTENSION_FOLDER: source
        }
    })
    const { app, page } = ctx
    const shots = process.env.T1906_SHOTS
    const address = page.locator('[data-browser-address]')
    const menu = page.getByRole('button', { name: 'Extensions', exact: true })
    const icons = page.locator('[data-browser-extension-icon]')
    const icon = page.getByRole('button', { name: 'Page Marker', exact: true })
    const browserView = page.locator('webview:visible')
    const ordinary = page.locator('[data-browser-tab]').first()
    const selected = page.locator('[data-browser-tab][aria-selected="true"]')
    const discovery = path.join(home, 'control-api.json')
    const restActive = async (): Promise<string | null> => {
        const local = JSON.parse(fs.readFileSync(discovery, 'utf8')) as { url: string; token: string }
        const response = await fetch(local.url + '/v1/browser/tabs', { headers: { Authorization: 'Bearer ' + local.token } })
        expect(response.status).toBe(200)
        return (await response.json()).activeId
    }
    const expectSelection = async (id: string, isPrivate: boolean) => {
        await expect.poll(async () => {
            const [rowIds, guestIds, main, rest] = await Promise.all([
                selected.evaluateAll(rows => rows.map(row => row.getAttribute('data-browser-tab'))),
                browserView.evaluateAll(guests => guests.map(guest => guest.getAttribute('data-browser-webview'))),
                page.evaluate(async () => (await window.api.browser.state()).ok?.activeId),
                restActive()
            ])
            return { rowIds, guestIds, main, rest }
        }, { message: 'Selected tab row, visible guest, main state and REST activeId agree' }).toEqual({
            rowIds: [id], guestIds: [id], main: id, rest: isPrivate ? null : id
        })
    }
    const popupPage = () => app.windows().find(candidate => candidate.url().startsWith('chrome-extension:'))
    const size = async (width: number) => {
        await resizeMainWindow(app, width, 800)
        await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width)
    }
    const install = async (name: string, popup = true, html = POPUP) => {
        fs.writeFileSync(path.join(source, 'manifest.json'), JSON.stringify({
            name, version: '1', manifest_version: 3,
            action: { default_icon: 'icon.png', ...(popup && { default_popup: 'popup.html' }) }
        }))
        fs.copyFileSync(path.resolve(__dirname, '../../build/icons/32x32.png'), path.join(source, 'icon.png'))
        fs.writeFileSync(path.join(source, 'popup.html'), html.replaceAll('Page Marker', name))
        const newTab = await page.evaluate(async () => {
            const browser = window.api.browser
            const previous = (await browser.state()).ok!.tabs.map(tab => tab.id)
            const review = (await browser.extensions('choose')).ok!.review!
            const result = await browser.extensions('enable', review.id)
            if (result.error) throw Error(result.error)
            return (await browser.state()).ok!.tabs.find(tab => !previous.includes(tab.id))!.id
        })
        const openedTab = page.locator(`[data-browser-tab="${newTab}"]`)
        await expect(openedTab).toHaveAttribute('aria-selected', 'true')
        await expectSelection(newTab, true)
        return newTab
    }
    const navigate = async () => {
        await address.fill(url)
        await address.press('Enter')
        await expect.poll(() => browserView.evaluate(view =>
            (view as HTMLElement & { getURL(): string }).getURL())).toBe(url + '/')
        await expect.poll(() => app.evaluate(({ webContents }) =>
            webContents.getAllWebContents().find(guest => guest.getType() === 'webview' && guest.getURL().startsWith('http'))?.executeJavaScript('document.querySelectorAll("input").length')
        )).toBe(2)
        await address.blur()
    }
    const capture = async (name: string, width: number) => {
        if (!shots) return
        const png = await app.evaluate(async ({ BrowserWindow }, width) => {
            const host = BrowserWindow.getAllWindows().find(window => !window.getParentWindow())!
            return (await host.webContents.capturePage()).resize({ width }).toPNG().toString('base64')
        }, width)
        fs.writeFileSync(path.join(shots, `${name}-${width}.png`), Buffer.from(png, 'base64'))
    }

    try {
        await expect.poll(() => fs.existsSync(discovery)).toBe(true)
        await size(1200)
        await page.locator('[data-browser-button]').click()
        const ordinaryId = (await ordinary.getAttribute('data-browser-tab'))!
        await expectSelection(ordinaryId, false)
        await expect(icons).toHaveCount(0)
        await install('Page Marker')
        await expect(page.locator('[data-browser-private-lock]')).toBeVisible()
        await navigate()
        if (process.env.T1906_BASELINE) {
            for (const width of [1200, 900]) {
                await size(width)
                await capture('before', width)
            }
        }
        await expect(icon).toBeVisible({ timeout: 3000 })
        await expect(icon).toHaveAttribute('title', 'Page Marker')
        await expect.poll(() => icon.locator('img').evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(32)
        for (const width of [1200, 900]) {
            await size(width)
            const addressBounds = (await address.boundingBox())!
            const iconBounds = (await icon.boundingBox())!
            expect(addressBounds.width).toBeGreaterThanOrEqual(200)
            expect(addressBounds.x + addressBounds.width).toBeLessThanOrEqual(iconBounds.x)
            expect(iconBounds.x + iconBounds.width).toBeLessThanOrEqual((await menu.boundingBox())!.x)
            await icon.press('Enter')
            await expect.poll(() => popupPage()?.url()).toMatch(/\/popup\.html$/)
            const popup = popupPage()!
            await expect(popup.getByRole('button', { name: 'Mark page' })).toBeVisible()
            const geometry = await app.evaluate(async ({ BrowserWindow, webContents }, target) => {
                const host = BrowserWindow.getAllWindows().find(window => !window.getParentWindow())!
                const child = host.getChildWindows().find(window => window.webContents.getURL().endsWith('/popup.html'))!
                const guest = webContents.getAllWebContents().find(contents => contents.getURL() === target + '/')!
                const inputs = await guest.executeJavaScript('Array.from(document.querySelectorAll("input"), input => input.getBoundingClientRect().toJSON())')
                return { host: host.getContentBounds(), child: child.getBounds(), content: child.getContentBounds(), inputs }
            }, url)
            expect(geometry.content.width).toBe(300)
            const x = geometry.child.x - geometry.host.x
            const y = geometry.child.y - geometry.host.y
            const viewport = (await browserView.boundingBox())!
            expect(x).toBeLessThanOrEqual(iconBounds.x + iconBounds.width)
            expect(x + geometry.child.width).toBeGreaterThan(iconBounds.x)
            expect(y).toBeGreaterThanOrEqual(iconBounds.y + iconBounds.height)
            for (const field of geometry.inputs) {
                expect(y + geometry.child.height).toBeLessThanOrEqual(viewport.y + field.y)
            }
            await capture('after', width)
            if (shots) {
                await popup.screenshot({ path: path.join(shots, `popup-${width}.png`), scale: 'css' })
                fs.writeFileSync(path.join(shots, `popup-${width}.json`), JSON.stringify({ ...geometry, addressWidth: addressBounds.width }))
            }
            await app.evaluate(({ BrowserWindow }) => {
                const child = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith('/popup.html'))!
                child.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
            })
            await expect.poll(() => popup.isClosed()).toBe(true)
            await expect(icon).toBeFocused()
        }
        await icon.click()
        await expect.poll(() => popupPage()?.url()).toMatch(/\/popup\.html$/)
        await app.evaluate(async ({ webContents }, target) => {
            const guest = webContents.getAllWebContents().find(contents => contents.getURL() === target + '/')!
            const point = await guest.executeJavaScript('document.querySelector("input[type=password]").getBoundingClientRect().toJSON()')
            const x = Math.round(point.x + point.width / 2)
            const y = Math.round(point.y + point.height / 2)
            guest.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 })
            guest.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 })
        }, url)
        await expect.poll(() => Boolean(popupPage())).toBe(false)
        await icon.click()
        await expect.poll(() => popupPage()?.url()).toMatch(/\/popup\.html$/)
        await page.evaluate(id => window.api.browser.select(id), ordinaryId)
        await expect.poll(() => Boolean(popupPage())).toBe(false)
        await expect(icons).toHaveCount(0)
        await expectSelection(ordinaryId, false)

        await install('Without popup', false)
        await install('Second Marker')
        await install('Third Marker')
        const fourthId = await install('Z Fourth Marker')
        await expect(page.locator('[data-browser-private-lock]')).toBeVisible()
        await expect(icons).toHaveCount(3)
        expect((await address.boundingBox())!.width).toBeGreaterThanOrEqual(200)
        await expect(page.getByRole('button', { name: 'Z Fourth Marker', exact: true })).toHaveCount(0)
        await menu.click()
        await page.getByRole('button', { name: /Z Fourth Marker.*On in private tabs/ }).click()
        await page.getByRole('button', { name: 'Open Z Fourth Marker popup' }).click()
        await expect.poll(() => popupPage()?.url()).toMatch(/\/popup\.html$/)
        await expect(popupPage()!).toHaveTitle('Z Fourth Marker popup')
        const overflowSettings = await app.evaluate(({ BrowserWindow }) => {
            const child = BrowserWindow.getAllWindows().find(window => window.webContents.getTitle() === 'Z Fourth Marker popup')!
            return child.webContents.executeJavaScript('chrome.action.getUserSettings()')
        })
        expect(overflowSettings).toEqual({ isOnToolbar: false })
        await app.evaluate(({ BrowserWindow }) => {
            BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith('/popup.html'))?.destroy()
        })
        await page.getByRole('button', { name: /^Page Marker.*On in private tabs/ }).click()
        await page.getByRole('button', { name: 'Disable', exact: true }).click()
        await expect(page.getByText('Saved data kept.', { exact: false })).toBeVisible()
        await menu.press('Escape')
        await expect(icon).toHaveCount(0)
        await expect(page.getByRole('button', { name: 'Z Fourth Marker', exact: true })).toBeVisible()
        await expectSelection(fourthId, true)

        await test.step('wide and growing popup stays below the icon and inside the app', async () => {
            fs.writeFileSync(path.join(source, 'child.html'), '<title>Wide Marker separate window</title>')
            fs.writeFileSync(path.join(source, 'wide.js'), `
                const panel = document.querySelector('main')
                document.querySelector('#compact').onclick = () => { panel.className = 'compact' }
                document.querySelector('#details').onclick = () => setTimeout(() => { panel.className = 'grown' }, 100)
            `)
            const wideId = await install('A Wide Marker', true, WIDE_POPUP)
            await navigate()
            const wideIcon = page.getByRole('button', { name: 'A Wide Marker', exact: true })
            const geometry = () => app.evaluate(({ BrowserWindow }) => {
                const host = BrowserWindow.getAllWindows().find(window => !window.getParentWindow())!
                const popup = host.getChildWindows().find(window => window.webContents.getURL().endsWith('/popup.html'))
                if (!popup) return
                return {
                    host: host.getContentBounds(), zoom: host.webContents.getZoomFactor(),
                    window: popup.getBounds(), content: popup.getContentBounds()
                }
            })
            for (const { width, zoom } of [{ width: 1200, zoom: 1 }, { width: 900, zoom: 1 }, { width: 640, zoom: 1 }, { width: 900, zoom: 1.1 }]) {
                await size(width)
                if (zoom !== 1) {
                    await app.evaluate(({ BrowserWindow }, factor) => {
                        BrowserWindow.getAllWindows().find(window => !window.getParentWindow())!.webContents.setZoomFactor(factor)
                    }, zoom)
                    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBeLessThan(width)
                }
                await wideIcon.scrollIntoViewIfNeeded()
                const anchor = await wideIcon.evaluate(element => {
                    const { right, bottom } = element.getBoundingClientRect()
                    return { right, bottom }
                })
                await wideIcon.click()
                await expect.poll(() => popupPage()?.url()).toMatch(/\/popup\.html$/)
                await expect(popupPage()!.getByRole('heading', { name: 'Wide Marker' })).toBeVisible()
                await expect.poll(async () => {
                    const current = (await geometry())!
                    const right = current.window.x + current.window.width - current.host.x
                    return current.content.width - Math.min(750, right)
                }).toBeGreaterThanOrEqual(0)
                const current = (await geometry())!
                const right = current.window.x + current.window.width - current.host.x
                expect(current.content.height).toBe(600)
                expect(current.content.width).toBeLessThanOrEqual(Math.min(800, right))
                expect(right).toBeGreaterThanOrEqual(Math.min(width - 4, Math.round(anchor.right * current.zoom)))
                expect(right).toBeLessThanOrEqual(width)
                expect(current.window.x).toBeGreaterThanOrEqual(current.host.x)
                expect(current.window.y).toBe(current.host.y + Math.round(anchor.bottom * current.zoom) + 4)
                expect(current.window.y + current.window.height).toBeLessThanOrEqual(current.host.y + current.host.height)
                const popup = popupPage()!
                if (shots && width !== 640 && zoom === 1) {
                    await capture('wide-app', width)
                    await popup.screenshot({ path: path.join(shots, `wide-content-${width}.png`), scale: 'css' })
                    fs.writeFileSync(path.join(shots, `wide-${width}.json`), JSON.stringify(current))
                }
                await popup.getByRole('button', { name: 'Compact view' }).click()
                await expect.poll(async () => (await geometry())?.content.height).toBe(220)
                await expect.poll(async () => (await geometry())?.content.width).toBe(300)
                await popup.getByRole('button', { name: 'Show details' }).click()
                await expect.poll(async () => (await geometry())?.content.width).toBe(Math.min(800, right))
                const grown = (await geometry())!
                expect(grown.content.height).toBe(600)
                expect(grown.window.x + grown.window.width).toBe(current.window.x + current.window.width)
                expect(grown.window.x).toBeLessThanOrEqual(current.window.x)
                if (zoom === 1) {
                    await app.evaluate(({ BrowserWindow }) => {
                        BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith('/popup.html'))!
                            .webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
                    })
                    await expect.poll(() => popup.isClosed()).toBe(true)
                }
            }
            const child = await app.evaluate(async ({ BrowserWindow }) => {
                const popup = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith('/popup.html'))!
                const opened = await popup.webContents.executeJavaScript('chrome.windows.create({url: chrome.runtime.getURL("child.html")})')
                popup.emit('blur')
                const child = BrowserWindow.fromId(opened.id)!
                return { popupClosed: popup.isDestroyed(), title: child.webContents.getTitle() }
            })
            expect(child).toEqual({ popupClosed: true, title: 'Wide Marker separate window' })
            await expectSelection(wideId, true)
        })
    } finally {
        await closeApp(ctx)
        await new Promise<void>(resolve => server.close(() => resolve()))
        fs.rmSync(root, { recursive: true, force: true })
    }
})
