import { test, expect } from '@playwright/test'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'

/** T2182 — An address that does not open stays in the Browser's address field and names the tab, so a typo is mended there; the next page that opens takes both. */

const listen = async (server: http.Server): Promise<string> => {
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

test('T2182 a closed port, tried again and then mended', async () => {
    test.setTimeout(120_000)
    let hold = false
    const answer: http.RequestListener = (request, response) => hold ? undefined : response.setHeader('Content-Type', 'text/html').end(`<title>Page ${request.url}</title>ok`)
    const server = http.createServer(answer)
    const open = await listen(server)
    const other = http.createServer(answer)
    const shut = await listen(other)
    await new Promise((done) => other.close(done))
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t2182-'))
    let ctx: LaunchResult | undefined
    try {
        ctx = await launchAppWithWorkspaces([{ id: 'ws', name: 'Project', path: folder, sessions: [{ id: 's', name: 'Shell' }] }], { settings: { showHomeWorkspace: false } })
        const { page } = ctx
        await page.setViewportSize({ width: 1280, height: 860 })
        await page.locator('[data-browser-button]').click()
        const address = page.locator('[data-browser-address]')
        const title = page.locator('[data-browser-tab] [data-browser-tab-title]').first()
        const go = async (to: string): Promise<void> => {
            await address.fill(to)
            await address.press('Enter')
        }
        await go(`${open}/first`)
        await expect(title).toHaveText('Page /first', { timeout: 20_000 })

        await go(`${shut}/typo`)
        await expect(title).toHaveText(`${shut}/typo`)
        await expect(address).toHaveValue(`${shut}/typo`)
        const tab = page.locator('[data-browser-tab]').first()
        await expect(tab).not.toHaveAttribute('title', /first/)
        await page.evaluate(() => {
            const copied: string[] = []
            Object.assign(window, { copied })
            navigator.clipboard.writeText = async (text) => void copied.push(text)
        })
        await tab.click({ button: 'right' })
        await page.getByRole('menuitem', { name: 'Copy address' }).click()
        expect(await page.evaluate(() => (window as unknown as { copied: string[] }).copied)).toEqual([`${shut}/typo`])
        await page.waitForTimeout(500)
        await expect(address).toHaveValue(`${shut}/typo`)

        await new Promise<void>((done) => other.listen(Number(new URL(shut).port), '127.0.0.1', done))
        hold = true
        const stop = page.locator('[data-browser-stop]')
        for (const to of [`${shut}/typo`, `${open}/elsewhere`]) {
            await go(to)
            await expect(stop).toBeVisible()
            await expect(address).toHaveValue(`${shut}/typo`)
            await stop.click()
            await expect(stop).toHaveCount(0)
            await expect(address).toHaveValue(`${shut}/typo`)
            await expect(title).toHaveText(`${shut}/typo`)
        }
        hold = false
        await address.press('Enter')
        await expect(title).toHaveText('Page /typo', { timeout: 20_000 })
        await expect(address).toHaveValue(`${shut}/typo`)

        await go(`${open}/second`)
        await expect(title).toHaveText('Page /second', { timeout: 20_000 })
        await expect(address).toHaveValue(`${open}/second`)

        await go('http://127.0.0.1:9/typo')
        await expect(title).toHaveText('http://127.0.0.1:9/typo')
        await page.getByRole('button', { name: 'Back', exact: true }).click()
        await expect(title).toHaveText('Page /second', { timeout: 20_000 })
        await expect(address).toHaveValue(`${open}/second`)
    } finally {
        if (ctx) await closeApp(ctx)
        server.close()
        other.close()
        fs.rmSync(folder, { recursive: true, force: true })
    }
})

test('T2182 a closed port opened straight in a new tab is tried again by Enter; the window read again shows the page it has', async () => {
    test.setTimeout(120_000)
    const answer: http.RequestListener = (request, response) => response.setHeader('Content-Type', 'text/html').end(`<title>Page ${request.url}</title>ok`)
    const server = http.createServer(answer)
    const url = `${await listen(server)}/dev`
    await new Promise((done) => server.close(done))
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t2182-'))
    let ctx: LaunchResult | undefined
    try {
        ctx = await launchAppWithWorkspaces([{ id: 'ws', name: 'Project', path: folder, sessions: [{ id: 's', name: 'Shell' }] }], { settings: { showHomeWorkspace: false } })
        const { page } = ctx
        await page.setViewportSize({ width: 1280, height: 860 })
        await page.locator('[data-browser-button]').click()
        const address = page.locator('[data-browser-address]')
        const title = page.locator('[data-browser-tab][data-active] [data-browser-tab-title]')
        await page.evaluate((to) => window.api.browser.open(to), url)
        await expect(address).toHaveValue(url)
        await expect(page.locator('[data-browser-stop]')).toHaveCount(0)
        await address.click()
        await page.keyboard.press('Enter')
        await page.waitForTimeout(500)
        await expect(address).not.toHaveAttribute('aria-invalid', 'true')
        await expect(address).toHaveValue(url)

        await new Promise<void>((done) => server.listen(Number(new URL(url).port), '127.0.0.1', done))
        await address.click()
        await page.keyboard.press('Enter')
        await expect(title).toHaveText('Page /dev', { timeout: 20_000 })

        await address.fill('http://127.0.0.1:9/gone')
        await address.press('Enter')
        await expect(title).toHaveText('http://127.0.0.1:9/gone')
        await page.reload()
        await page.locator('[data-browser-button]').click()
        await expect(address).toHaveValue(url, { timeout: 20_000 })
        await expect(title).toHaveText('Page /dev')
    } finally {
        if (ctx) await closeApp(ctx)
        server.close()
        fs.rmSync(folder, { recursive: true, force: true })
    }
})

test('T2182 a page cut off half way that goes on in itself takes the address and the name', async () => {
    test.setTimeout(120_000)
    const server = http.createServer((_, response) => {
        response.writeHead(200, { 'Content-Type': 'text/html', 'Content-Length': '9000' })
        response.write('<title>Half a page</title><p>half</p>')
        setTimeout(() => response.destroy(), 300)
    })
    const url = `${await listen(server)}/cut`
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t2182-'))
    let ctx: LaunchResult | undefined
    try {
        ctx = await launchAppWithWorkspaces([{ id: 'ws', name: 'Project', path: folder, sessions: [{ id: 's', name: 'Shell' }] }], { settings: { showHomeWorkspace: false } })
        const { page } = ctx
        await page.setViewportSize({ width: 1280, height: 860 })
        await page.locator('[data-browser-button]').click()
        const address = page.locator('[data-browser-address]')
        const title = page.locator('[data-browser-tab][data-active] [data-browser-tab-title]')
        await address.fill(url)
        await address.press('Enter')
        await expect(title).toHaveText(url, { timeout: 20_000 })
        await page.evaluate(() => (document.querySelector('webview') as unknown as { executeJavaScript: (code: string) => Promise<unknown> }).executeJavaScript("location.hash = 'next'"))
        await expect(address).toHaveValue(`${url}#next`)
        await expect(title).toHaveText('Half a page')
    } finally {
        if (ctx) await closeApp(ctx)
        server.close()
        fs.rmSync(folder, { recursive: true, force: true })
    }
})
