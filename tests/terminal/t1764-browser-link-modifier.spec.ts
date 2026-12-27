import { expect, test, type Page } from '@playwright/test'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { chat, conversation, mockAgent, resize, showChat, writeClaude } from './fixtures/starred'
import { chooseSidebarView, closeApp, launchAppWithWorkspaces, termText, writeToTerminal } from './helpers'

const CHAT = '17640000-0000-4000-8000-000000000001'
const SHELL = '17640000-0000-4000-8000-000000000002'
const PRIMARY = process.platform === 'darwin' ? 'Meta' : 'Control'
const HINT = `${process.platform === 'darwin' ? '⌘' : 'Ctrl'}+click to open in the Browser tab · Esc comes back`

async function capture(page: Page, surface: string, width: number) {
    const folder = process.env.BROWSER_R2_SHOTS ?? process.env.BROWSER_1227_SHOTS
    if (folder) {
        const label = process.env.BROWSER_R2_SHOTS ? 'r2' : process.env.BROWSER_1227_LABEL ?? 'after'
        await page.screenshot({ path: path.join(folder, `links-${label}-${surface}-${width}.png`), scale: 'css', mask: [page.getByText('Active Ports:', { exact: true }).locator('../..')], maskColor: '#1e1e20' })
    }
}

for (const surface of ['Chat', 'terminal'] as const) {
    test(`T1764 ${surface}: plain click goes outside; ${PRIMARY}+click opens one tab in front`, async () => {
        const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clim-t1764-')))
        const server = http.createServer((_req, res) => {
            res.setHeader('Content-Type', 'text/html')
            res.end('<!doctype html><title>Project preview</title><h1>Project preview</h1>')
        })
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
        const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/preview`
        let ctx: Awaited<ReturnType<typeof launchAppWithWorkspaces>> | undefined
        try {
            const claude = path.join(home, 'claude')
            const transcript = writeClaude(claude, home, conversation(4), ['Where is the preview?', `Open [the project preview](${url}) or [email the team](mailto:team@example.test).`])
            ctx = await launchAppWithWorkspaces([{
                id: 't1764', name: 'Browser link demo', path: home,
                sessions: [
                    { id: CHAT, name: 'Project Chat', cliSessionId: conversation(4), cliToolName: 'claude', cliCommand: mockAgent(path.join(home, 'bin'), transcript) },
                    { id: SHELL, name: 'Project Terminal' }
                ]
            }], { env: { HOME: home, CLIMANAGER_HOME: path.join(home, 'clim'), CLAUDE_CONFIG_DIR: claude, CODEX_HOME: path.join(home, 'codex') }, settings: { showHomeWorkspace: false } })
            const { app, page } = ctx
            await app.evaluate(({ shell }) => {
                const external: string[] = []
                Object.assign(globalThis, { t1764External: external })
                shell.openExternal = async (url) => { external.push(url) }
            })
            const openedOutside = () => app.evaluate(() => (globalThis as typeof globalThis & { t1764External: string[] }).t1764External)
            await resize(app, 1200, 800)
            await chooseSidebarView(page, 'list')
            const link = chat(page).getByRole('link', { name: 'the project preview' })
            const rowPoint = async (offset = 12) => page.evaluate(({ url, offset }) => {
                const row = Array.from(document.querySelectorAll<HTMLElement>('.xterm-rows > div'))
                    .find((el) => el.offsetHeight && el.textContent?.startsWith(`Preview: ${url}`))
                if (!row) throw new Error('Preview URL does not have a rendered terminal row')
                const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT)
                for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                    const length = node.textContent!.length
                    if (offset < length) {
                        const range = document.createRange()
                        range.setStart(node, offset)
                        range.setEnd(node, offset + 1)
                        const rect = range.getBoundingClientRect()
                        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
                    }
                    offset -= length
                }
                throw new Error('The link is outside the rendered terminal row')
            }, { url, offset })
            if (surface === 'Chat') await showChat(page, CHAT)
            else {
                await page.locator(`[data-session-item="${SHELL}"]`).first().click()
                await writeToTerminal(page, SHELL, `PROMPT='demo> '; clear; printf 'Preview: %s\\n' '${url}'\n`)
                await expect.poll(() => termText(page, SHELL)).toContain(`Preview: ${url}`)
            }
            for (const width of [1200, 900]) {
                await resize(app, width, 800)
                await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width)
                await page.mouse.move(2, 100)
                if (surface === 'Chat') {
                    await link.hover()
                    if (process.env.BROWSER_1227_LABEL !== 'before') await expect.soft(link).toHaveAttribute('data-browser-link-hint', HINT, { timeout: 1500 })
                    if (process.env.BROWSER_R2_SHOTS) {
                        expect(await link.evaluate((element) => {
                            const hint = getComputedStyle(element, '::after')
                            const x = element.getBoundingClientRect().left + parseFloat(hint.left)
                            const scroller = element.closest('.chat-scroll')!.getBoundingClientRect()
                            return x >= scroller.left - 1 && x + parseFloat(hint.width) < Math.min(scroller.right, window.innerWidth)
                        })).toBe(true)
                    }
                } else {
                    const offLink = await rowPoint(3)
                    await page.mouse.move(offLink.x, offLink.y)
                    const { x, y } = await rowPoint()
                    await page.mouse.move(x, y)
                    if (process.env.BROWSER_1227_LABEL !== 'before') await expect.soft(page.getByRole('tooltip').filter({ hasText: HINT })).toBeVisible({ timeout: 1500 })
                    if (process.env.BROWSER_R2_SHOTS) {
                        const hint = await page.getByRole('tooltip').filter({ hasText: HINT }).boundingBox()
                        expect(hint!.x + hint!.width).toBeLessThan(width)
                    }
                }
                await capture(page, surface.toLowerCase(), width)
            }
            await resize(app, 1200, 800)
            await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(1200)
            const tabs = page.locator('[data-page-tab^="app:browser:"]')
            const clickLink = async (count = 1) => {
                if (surface === 'Chat') {
                    if (count === 2) await link.dblclick()
                    else await link.click()
                } else {
                    const offLink = await rowPoint(3)
                    const { x, y } = await rowPoint()
                    await page.mouse.move(offLink.x, offLink.y)
                    await page.mouse.move(x, y)
                    if (process.env.BROWSER_1227_LABEL !== 'before') await expect(page.getByRole('tooltip').filter({ hasText: HINT })).toBeVisible()
                    if (count === 2) await page.mouse.dblclick(x, y)
                    else await page.mouse.click(x, y)
                }
            }
            await clickLink()
            await expect.poll(openedOutside).toEqual([url])
            await expect(tabs).toHaveCount(0)

            await page.keyboard.down(PRIMARY)
            try {
                if (surface === 'Chat') {
                    const bounds = (await link.boundingBox())!
                    await page.mouse.move(bounds.x + 3, bounds.y + bounds.height / 2)
                    await page.mouse.down()
                    await page.mouse.move(bounds.x + bounds.width - 3, bounds.y + bounds.height / 2, { steps: 8 })
                } else {
                    const start = await rowPoint()
                    const end = await rowPoint(30)
                    await page.mouse.move(start.x, start.y)
                    await page.mouse.down()
                    await page.mouse.move(end.x, end.y, { steps: 8 })
                }
                await page.mouse.up()
                await expect(tabs).toHaveCount(0)
                expect.soft(await openedOutside()).toEqual([url])
                await page.mouse.click(10, 150)
                await clickLink(2)
            } finally {
                await page.keyboard.up(PRIMARY)
            }
            await expect(tabs).toHaveCount(1, { timeout: 3500 })
            await expect(tabs.first()).toHaveAttribute('data-active', 'true')
            await expect(tabs.first()).toContainText('Project preview')
            expect(await openedOutside()).toEqual([url])

            if (surface === 'Chat') {
                await page.locator(`[data-session-item="${CHAT}"]`).first().click()
                await chat(page).getByRole('link', { name: 'email the team' }).click({ modifiers: [PRIMARY] })
                await expect.poll(openedOutside).toEqual([url, 'mailto:team@example.test'])
                await expect(tabs).toHaveCount(1)

                await link.focus()
                await expect(link).toBeFocused()
                await page.keyboard.press('Enter')
                const external = [url, 'mailto:team@example.test', url]
                await expect.poll(openedOutside).toEqual(external)
                await expect(tabs).toHaveCount(1)

                await expect(link).toBeFocused()
                await page.keyboard.press(`${PRIMARY}+Enter`)
                await expect.poll(async () => ({
                    tabs: await tabs.count(),
                    external: await openedOutside()
                })).toEqual({ tabs: 2, external })
                await expect(tabs.last()).toHaveAttribute('data-active', 'true')
                await expect(tabs.last()).toContainText('Project preview')
                expect(await openedOutside()).toEqual(external)
            }
        } finally {
            if (ctx) await closeApp(ctx)
            await new Promise<void>((resolve) => server.close(() => resolve()))
            fs.rmSync(home, { recursive: true, force: true })
        }
    })
}
