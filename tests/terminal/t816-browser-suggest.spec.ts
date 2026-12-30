import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import http from 'http'
import os from 'os'
import path from 'path'
import type { AddressInfo } from 'net'
import { launchAppWithWorkspaces, closeApp, resizeMainWindow, type LaunchResult } from './helpers'

/**
 * T816 — fb-1222 c9df3270 «미리보기 있으면 좋을듯함» (the person took: suggestions under the address box). Two pages opened by
 * hand come back under the address box of a new tab, by title or address; ↓ Enter and a click open them; Enter with
 * nothing picked still opens what was typed; a page that failed to load is not offered; Esc closes the list first and the
 * words next, and on a blank tab leaves the page as before; Clear history empties the list and the file. A page first opened
 * as a popup is kept once; the picked row is a page, not a place in the list (#465 review).
 *
 * Fails on origin/main: no list. `T816_SHOTS=<dir>` + `T816_LABEL` leave 1200×800 screens (the first before any new selector).
 */

const SHOTS = process.env.T816_SHOTS
const LABEL = process.env.T816_LABEL ?? 'after'
const TITLES: Record<string, string> = { '/cart': '장바구니 — 결제', '/docs': 'API 문서', '/typed': 'Typed page' }

let ctx: LaunchResult | null = null
let server: http.Server | null = null
const temps: string[] = []
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
    server = null
    for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

const address = (page: Page) => page.locator('[data-browser-address]')
const list = (page: Page) => page.locator('[data-browser-suggestions]')
const visits = (page: Page) => page.locator('[data-browser-suggestion="visit"]')
const activeTitle = (page: Page) => page.locator('[data-browser-tab][data-active="true"] [data-browser-tab-title]')

test('visited pages come back under the address box', async () => {
    test.setTimeout(120_000)
    server = http.createServer((req, res) => {
        const title = TITLES[(req.url ?? '').split('?')[0]]
        res.statusCode = title ? 200 : 404
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        res.end(`<!doctype html><title>${title ?? 'Not found'}</title><h1>${title ?? 'Not found'}</h1>`)
    })
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t816-'))
    fs.writeFileSync(path.join(dir, '.zshrc'), '')
    temps.push(dir)
    ctx = await launchAppWithWorkspaces([{ id: 'ws-t816', name: 'T816', path: dir, sessions: [{ id: 's-t816', name: 'T816 shell' }] }], { settings: { showHomeWorkspace: false }, env: { HOME: dir, CLIMANAGER_HOME: path.join(dir, '.climanager'), CLAUDE_CONFIG_DIR: path.join(dir, '.claude'), CODEX_HOME: path.join(dir, '.codex') } })
    const { page, app, userDataDir } = ctx
    await resizeMainWindow(app, 1200, 800)
    await page.locator('[data-browser-button]').click()
    await expect(address(page)).toBeFocused()
    const open = async (route: string, title: string): Promise<void> => {
        await address(page).fill(`${base}${route}`)
        await address(page).press('Enter')
        await expect(activeTitle(page)).toHaveText(title, { timeout: 20_000 })
    }
    await open('/cart?item=1', TITLES['/cart'])
    await open('/docs', TITLES['/docs'])
    await open('/missing', 'Not found')
    await address(page).fill('http://127.0.0.1:9/')
    await address(page).press('Enter')
    await page.waitForTimeout(1000)
    await page.locator('[data-browser-new-tab]').click()
    await expect(address(page)).toBeFocused()
    await address(page).pressSequentially('결제')
    if (SHOTS) {
        fs.mkdirSync(SHOTS, { recursive: true })
        await page.waitForTimeout(600)
        await page.screenshot({ path: path.join(SHOTS, `c9df3270-address-${LABEL}.png`) })
    }
    await expect(visits(page)).toHaveCount(1)
    await expect(visits(page).first()).toContainText('장바구니 — 결제')
    await address(page).fill('127.0.0.1')
    await expect(visits(page)).toHaveCount(2)
    expect((await visits(page).evaluateAll((rows) => rows.map((row) => (row as HTMLElement).dataset.url))).sort()).toEqual([`${base}/cart?item=1`, `${base}/docs`])
    const over = await visits(page).first().evaluate((el) => {
        const r = el.getBoundingClientRect()
        const hit = document.elementFromPoint(r.left + 20, r.top + r.height / 2)
        return el.contains(hit)
    })
    expect(over).toBe(true)

    await address(page).fill('문서')
    await expect(visits(page)).toHaveCount(1)
    await address(page).press('ArrowDown')
    await expect(visits(page).first()).toHaveAttribute('aria-selected', 'true')
    await address(page).press('Enter')
    await expect(activeTitle(page)).toHaveText(TITLES['/docs'], { timeout: 20_000 })
    await expect(list(page)).toHaveCount(0)

    await address(page).fill(`${base}/typed`)
    await address(page).press('Enter')
    await expect(activeTitle(page)).toHaveText('Typed page', { timeout: 20_000 })

    await address(page).fill('장바구니')
    await visits(page).first().click()
    await expect(activeTitle(page)).toHaveText(TITLES['/cart'], { timeout: 20_000 })

    await address(page).fill('장바')
    await expect(list(page)).toBeVisible()
    await address(page).press('Escape')
    await expect(list(page)).toHaveCount(0)
    await expect(address(page)).toHaveValue('장바')
    await address(page).press('Escape')
    await expect(address(page)).toHaveValue(`${base}/cart?item=1`)
    await expect(page.locator('[data-browser-page][data-active="true"]')).toBeVisible()

    const file = path.join(userDataDir, 'browser-visits.json')
    await expect.poll(() => fs.existsSync(file) && (JSON.parse(fs.readFileSync(file, 'utf8')) as unknown[]).length, { timeout: 5000 }).toBe(3)
    expect(fs.statSync(file).mode & 0o777).toBe(0o600)
    await page.locator('[data-browser-new-tab]').click()
    await expect(list(page)).toBeVisible()
    await page.locator('[data-browser-clear-visits]').click()
    await expect(visits(page)).toHaveCount(0)
    expect(fs.existsSync(file)).toBe(false)
    await address(page).press('Escape')
    await address(page).press('Escape')
    await expect(page.locator('[data-browser-page][data-active="true"]')).toHaveCount(0)
})

async function openBrowserWith(titles: Record<string, string>, body = ''): Promise<{ page: Page; base: string; file: string; go: (route: string, title: string) => Promise<void> }> {
    server = http.createServer((req, res) => {
        const title = titles[(req.url ?? '').split('?')[0]]
        res.statusCode = title ? 200 : 404
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        res.end(`<!doctype html><title>${title ?? 'Not found'}</title>${body}`)
    })
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t816-'))
    fs.writeFileSync(path.join(dir, '.zshrc'), '')
    temps.push(dir)
    ctx = await launchAppWithWorkspaces([{ id: 'ws-t816', name: 'T816', path: dir, sessions: [{ id: 's-t816', name: 'T816 shell' }] }], { settings: { showHomeWorkspace: false }, env: { HOME: dir, CLIMANAGER_HOME: path.join(dir, '.climanager'), CLAUDE_CONFIG_DIR: path.join(dir, '.claude'), CODEX_HOME: path.join(dir, '.codex') } })
    const { page } = ctx
    await resizeMainWindow(ctx.app, 1200, 800)
    await page.locator('[data-browser-button]').click()
    const go = async (route: string, title: string): Promise<void> => {
        await address(page).fill(`${base}${route}`)
        await address(page).press('Enter')
        await expect(activeTitle(page)).toHaveText(title, { timeout: 20_000 })
    }
    return { page, base, file: path.join(ctx.userDataDir, 'browser-visits.json'), go }
}

test('a page first opened as a popup is remembered once; one that failed is not', async () => {
    test.setTimeout(120_000)
    const link = (id: string, href: string, top: number): string => `<a id="${id}" style="position:fixed;top:${top}px;left:20px" href="${href}" target="_blank">${id}</a>`
    const { page, base, file, go } = await openBrowserWith({ '/home': 'Home', '/popup': 'Popup page', '/verify': 'Verify' }, link('good', '/popup', 20) + link('gone', '/gone', 60) + link('signin', '/verify?x=4928', 100))
    await go('/home', 'Home')
    const homeTab = page.locator('[data-browser-tab]').filter({ hasText: 'Home' })
    for (const [id, top, title] of [['good', 28, 'Popup page'], ['gone', 68, 'Not found'], ['signin', 108, 'Verify']] as const) {
        await homeTab.click()
        await expect(activeTitle(page)).toHaveText('Home')
        // The previous link can stay hovered until the restored guest receives the pointer.
        const guest = page.locator('[data-browser-webview]:visible').first()
        const view = (await guest.boundingBox())!
        await expect.poll(async () => {
            await page.mouse.move(view.x + 29, view.y + top)
            await page.mouse.move(view.x + 30, view.y + top)
            return guest.evaluate(el => (el as Electron.WebviewTag).executeJavaScript('document.querySelector("a:hover")?.id'))
        }).toBe(id)
        await page.mouse.click(view.x + 30, view.y + top)
        await expect(activeTitle(page)).toHaveText(title, { timeout: 20_000 })
    }
    const saved = (): { url: string; title: string; count: number }[] => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : []
    await expect.poll(() => saved().map(({ url, title, count }) => [url, title, count]).sort(), { timeout: 5000 }).toEqual([[`${base}/home`, 'Home', 1], [`${base}/popup`, 'Popup page', 1]])
    await page.waitForTimeout(1200)
    expect(saved()).toHaveLength(2)
})

test('the picked row stays the picked page when the list changes under it', async () => {
    test.setTimeout(120_000)
    const { page, base } = await openBrowserWith({ '/first': 'First page', '/second': 'Second page', '/late': 'Late page', '/typed': 'Typed page' })
    await ctx!.app.evaluate(({ ipcMain }) => {
        const held = globalThis as unknown as { __t816: Record<string, (urls: string[]) => void> }
        held.__t816 = {}
        ipcMain.removeHandler('browser-suggest')
        ipcMain.handle('browser-suggest', (_event, query: string) => new Promise((resolve) => {
            held.__t816[query] = (urls) => resolve({ ok: urls.map((url, i) => ({ url, title: url.split('/').at(-1), count: 9 - i, at: 1 })) })
        }))
    })
    const answer = async (query: string, routes: string[]): Promise<void> => {
        await expect.poll(() => ctx!.app.evaluate((_electron, asked) => asked in (globalThis as unknown as { __t816: Record<string, unknown> }).__t816, query)).toBe(true)
        await ctx!.app.evaluate((_electron, { asked, urls }) => (globalThis as unknown as { __t816: Record<string, (list: string[]) => void> }).__t816[asked](urls), { asked: query, urls: routes.map((route) => `${base}${route}`) })
    }
    const shown = (): Promise<(string | undefined)[]> => visits(page).evaluateAll((rows) => rows.map((row) => (row as HTMLElement).dataset.url))
    const picked = page.locator('[data-browser-suggestion][aria-selected="true"]')

    await address(page).fill('p')
    await answer('p', ['/first', '/second'])
    await expect.poll(shown).toEqual([`${base}/first`, `${base}/second`])
    await address(page).press('ArrowDown')
    await expect(picked).toHaveAttribute('data-url', `${base}/first`)
    await address(page).fill('pa')
    await expect(picked).toHaveCount(0)
    await address(page).press('ArrowDown')
    await expect(picked).toHaveAttribute('data-url', `${base}/first`)
    await answer('pa', ['/second', '/first'])
    await expect.poll(shown).toEqual([`${base}/second`, `${base}/first`])
    await expect.soft(picked).toHaveAttribute('data-url', `${base}/first`)
    await address(page).press('Enter')
    await expect.soft(activeTitle(page)).toHaveText('First page', { timeout: 10_000 })

    await address(page).fill('l')
    await address(page).fill(`${base}/typed`)
    await answer(`${base}/typed`, ['/second'])
    await expect.poll(shown).toEqual([`${base}/second`])
    await address(page).press('ArrowDown')
    await answer('l', ['/late'])
    await page.waitForTimeout(300)
    expect(await shown()).toEqual([`${base}/second`])
    await address(page).fill(`${base}/typed?`)
    await address(page).press('ArrowDown')
    await answer(`${base}/typed?`, ['/late'])
    await expect.poll(shown).toEqual([`${base}/late`])
    await expect.soft(picked).toHaveCount(0)
    await address(page).press('Enter')
    await expect.soft(activeTitle(page)).toHaveText('Typed page', { timeout: 10_000 })
})

test('a page that comes back broken does not rename the visit', async () => {
    test.setTimeout(120_000)
    const titles: Record<string, string> = { '/report': 'Quarterly report', '/other': 'Other page' }
    const { page, base, file, go } = await openBrowserWith(titles)
    const saved = (): [string, string, number][] => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) as { url: string; title: string; count: number }[] : []).map(({ url, title, count }) => [url, title, count] as [string, string, number]).sort()
    await go('/report', 'Quarterly report')
    await go('/other', 'Other page')
    const kept: [string, string, number][] = [[`${base}/other`, 'Other page', 1], [`${base}/report`, 'Quarterly report', 1]]
    await expect.poll(saved, { timeout: 5000 }).toEqual(kept)
    delete titles['/report']
    await go('/report', 'Not found')
    await page.waitForTimeout(1500)
    expect.soft(saved()).toEqual(kept)
    server!.closeAllConnections()
    await new Promise<void>((resolve) => server!.close(() => resolve()))
    server = null
    await address(page).fill(`${base}/other`)
    await address(page).press('Enter')
    await page.waitForTimeout(2000)
    expect.soft(saved()).toEqual(kept)
})
