import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { BrowserService } from '../../src/main/browser/BrowserService'
import { closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'

test('T1765 — an agent cannot replace a private selection during a tab change', () => {
    const browser = new BrowserService({
        send: () => undefined, dataDir: os.tmpdir(), sessionName: () => undefined,
        isBrowserSession: () => false, hostContents: () => null
    })
    const person = { kind: 'person' } as const
    const url = 'about:blank'
    const session = { kind: 'session', sessionId: 'test', name: 'Example' } as const
    const personal = browser.open({ url, opener: person, isPrivate: true })
    browser.open({ url, opener: session, activate: true })
    expect(browser.state().activeId).toBe(personal.id)
    browser.shown(personal.id)
    const ordinary = browser.open({ url, opener: person })
    expect(browser.state().activeId).toBe(ordinary.id)
    browser.open({ url, opener: session, activate: true })
    expect(browser.state().activeId).toBe(ordinary.id)
    browser.shown(ordinary.id)
    const active = browser.open({ url, opener: session, activate: true })
    expect(browser.agentState().activeId).toBe(active.id)
})

test('T1765 — activate keeps keyboard input in the private guest while the new page loads', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'clim-private-focus-'))
    const server = http.createServer((_request, response) => {
        response.setHeader('Content-Type', 'text/html')
        response.end('<!doctype html><input type="password" autofocus style="position:fixed;inset:0;width:100%;height:100%">')
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
    let ctx: LaunchResult | undefined
    try {
        ctx = await launchAppWithWorkspaces([{ id: 'focus', name: 'Typing', path: home, sessions: [] }], {
            noTerminals: true,
            env: { HOME: home, CLIMANAGER_HOME: home, CLAUDE_CONFIG_DIR: path.join(home, 'claude'), CODEX_HOME: path.join(home, 'codex') },
            settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 } }
        })
        const { page, app } = ctx
        const length = (route: string) => app.evaluate(({ webContents }, address) =>
            webContents.getAllWebContents().find(w => w.getType() === 'webview' && w.getURL() === address)
                ?.executeJavaScript('document.querySelector("input")?.value.length'), url + route)
        await page.locator('[data-browser-button]').click()
        await page.getByRole('button', { name: 'Extensions', exact: true }).click()
        await page.getByRole('button', { name: 'New private tab' }).click()
        const lock = page.locator('[data-browser-private-lock]')
        await expect(lock).toBeVisible()
        const address = page.locator('[data-browser-address]')
        await address.fill(url + '/private')
        await address.press('Enter')
        await expect.poll(() => length('/private')).toBe(0)
        const bounds = (await page.locator('[data-browser-viewport]').boundingBox())!
        await page.mouse.click(bounds.x + 40, bounds.y + 40)
        const focused = () => page.evaluate(() => document.activeElement?.getAttribute('data-browser-webview'))
        const privateId = await page.evaluate(async () => (await window.api.browser.state()).ok!.activeId!)
        await expect.poll(focused).toBe(privateId)
        await page.keyboard.press('a')
        await expect.poll(() => length('/private')).toBe(1)

        const local = JSON.parse(fs.readFileSync(path.join(home, 'control-api.json'), 'utf8'))
        const response = await fetch(local.url + '/v1/browser/tabs', {
            method: 'POST', body: JSON.stringify({ url: url + '/ordinary', activate: true }),
            headers: { Authorization: 'Bearer ' + local.token, 'Content-Type': 'application/json' }
        })
        expect(response.status).toBe(201)
        await expect.poll(() => length('/ordinary')).toBe(0)
        await page.keyboard.press('b')
        const tab = await response.json()
        await expect.poll(async () => ({
            activated: tab.active, privateShown: await lock.isVisible(), privateFocus: await focused() === privateId,
            privateLength: await length('/private'), ordinaryLength: await length('/ordinary')
        })).toEqual({ activated: false, privateShown: true, privateFocus: true, privateLength: 2, ordinaryLength: 0 })
        await app.evaluate(({ webContents }, address) => webContents.getAllWebContents()
            .find(w => w.getType() === 'webview' && w.getURL() === 'about:blank')!
            .executeJavaScript('window.open(' + JSON.stringify(address) + '); void 0', true), url + '/popup')
        await expect.poll(() => length('/popup')).toBe(0)
        expect(await page.evaluate(async () => (await window.api.browser.state()).ok!.activeId)).toBe(privateId)
        expect(await focused()).toBe(privateId)
    } finally {
        if (ctx) await closeApp(ctx)
        server.close()
        fs.rmSync(home, { recursive: true, force: true })
    }
})
