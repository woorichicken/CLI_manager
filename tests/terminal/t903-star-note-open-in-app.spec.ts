import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import http from 'http'
import os from 'os'
import path from 'path'
import type { AddressInfo } from 'net'
import { chooseSidebarView, closeApp, launchAppWithWorkspaces, termText, writeToTerminal, type LaunchResult } from './helpers'
import { chat, conversation, mockAgent, resize, rows, showChat, starOf, storedStars, turnWith, writeClaude } from './fixtures/starred'

/**
 * T903 — a line written on a star (e76ea1a2) and a link opened in the app's Browser tab (653bead0).
 *
 *  1. One press stars as before, the keys stay in the message box; a line beside the star takes a note or nothing.
 *  2. The sidebar's list shows the note under the words, edits it, takes one on a star without; Esc leaves it.
 *  3. Right-click on a link: Chat and terminal both offer «Open in App»; it opens a Browser tab in front, nothing goes
 *     outside. A plain click still goes outside. A right-click opens nothing by itself.
 *
 * `T903_SHOTS=<dir>`, `T903_LABEL`; `T903_BEFORE=1` only takes screens (an old build through CLIMANAGER_TEST_APP_ROOT).
 */

const SHOTS = process.env.T903_SHOTS ?? ''
const LABEL = process.env.T903_LABEL ?? 'after'
const BEFORE = process.env.T903_BEFORE === '1'
const NOTES = '90300000-0000-4000-8000-00000000a001'
const SHELL = '90300000-0000-4000-8000-00000000a002'

let result: LaunchResult | null = null
let home = ''
let server: http.Server | null = null
let url = ''
test.beforeEach(async () => {
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t903-')))
    server = http.createServer((_req, res) => {
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        res.end('<!doctype html><title>Release board</title><body style="font:16px sans-serif;padding:32px"><h1>Release board</h1><p>Everything that ships this week.</p></body>')
    })
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/board`
})
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
    await new Promise((resolve) => server!.close(resolve))
    fs.rmSync(home, { recursive: true, force: true })
})

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(300)
    await page.screenshot({ path: path.join(SHOTS, `t903-${LABEL}-${name}.png`) })
}

test('T903 a star takes a note; a link opens in the app from Chat and the terminal', async () => {
    test.setTimeout(150_000)
    const claudeDir = path.join(home, 'claude')
    const site = path.join(home, 'site')
    fs.mkdirSync(site)
    const file = writeClaude(claudeDir, site, conversation(3), [
        'What is left before the release?', `Two things: the changelog and the banner. The list is on ${url} and I keep it current.`,
        'And after that?', 'Post the note, then watch the error page for an hour.'
    ])
    result = await launchAppWithWorkspaces([{
        id: 'w-site', name: 'site', path: site,
        sessions: [
            { id: NOTES, name: 'Release', cliSessionId: conversation(3), cliToolName: 'claude', cliCommand: mockAgent(path.join(home, 'bin'), file) },
            { id: SHELL, name: 'Shell' }
        ]
    }], { env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim') }, settings: { showSessionStatus: false } })
    const { app, page } = result
    await app.evaluate(({ shell }) => {
        const opened: string[] = []
        ;(globalThis as unknown as { __opened: string[] }).__opened = opened
        shell.openExternal = async (address: string) => { opened.push(address) }
    })
    const outside = (): Promise<string[]> => app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened)
    await resize(app, 1200, 800)
    await chooseSidebarView(page, 'list')
    await showChat(page, NOTES)
    const box = chat(page).getByTestId('chat-composer')
    await box.click()

    // ① the star
    await turnWith(page, 'Two things').hover()
    await starOf(page, 'Two things').click()
    await expect(starOf(page, 'Two things')).toHaveAttribute('aria-pressed', 'true')
    const note = chat(page).getByTestId('chat-star-note')
    if (!BEFORE) {
        await expect(note).toBeVisible()
        await expect(box).toBeFocused()
        await shot(page, 'star-line')
        await note.click()
        await page.keyboard.type('Use this for the release post')
        await page.keyboard.press('Enter')
        await expect(note).toHaveCount(0)
        await expect.poll(() => storedStars(result!)[0]?.note).toBe('Use this for the release post')
        // nothing written: a star as before; Esc in the line leaves the agent alone
        await starOf(page, 'And after that').click()
        await note.click()
        await page.keyboard.press('Escape')
        await expect(note).toHaveCount(0)
        await expect.poll(() => storedStars(result!).length).toBe(2)
        expect(storedStars(result)[0]).not.toHaveProperty('note')
        // untouched, the line goes away by itself
        await starOf(page, 'Post the note').click()
        await expect(note).toBeVisible()
        await expect(note).toHaveCount(0, { timeout: 12_000 })
    } else {
        await shot(page, 'star-line')
        await starOf(page, 'And after that').click()
        await starOf(page, 'Post the note').click()
    }

    // ② the list
    await page.getByTestId('sidebar-starred-toggle').click()
    await expect(rows(page)).toHaveCount(3)
    await shot(page, 'star-list')
    if (!BEFORE) {
        const kept = page.getByTestId('sidebar-starred-note')
        await expect(kept).toHaveText('Use this for the release post')
        await kept.click()
        const input = page.getByTestId('sidebar-starred-note-input')
        await input.fill('Not this')
        await page.keyboard.press('Escape')
        await expect(kept).toHaveText('Use this for the release post')
        await kept.click()
        await input.fill('Use this for the blog post')
        await shot(page, 'star-list-edit')
        await page.keyboard.press('Enter')
        await expect(kept).toHaveText('Use this for the blog post')
        await expect.poll(() => storedStars(result!).map((star) => star.note ?? null)).toEqual([null, null, 'Use this for the blog post'])
        await rows(page).nth(0).hover()
        await page.getByTestId('sidebar-starred-add-note').nth(0).click()
        await input.fill('Watch it with Mina')
        await page.mouse.click(700, 300)
        await expect(kept).toHaveText(['Watch it with Mina', 'Use this for the blog post'])
        await kept.nth(0).click()
        await input.fill('')
        await page.keyboard.press('Enter')
        await expect(kept).toHaveCount(1)
    }
    await page.getByTestId('sidebar-starred-toggle').click()

    // ③ Chat's link
    const link = turnWith(page, 'Two things').locator('a[href]')
    await link.click({ button: 'right' })
    const menu = page.getByTestId('chat-context-menu')
    if (!BEFORE) await expect(menu).toBeVisible()
    else await page.waitForTimeout(500)
    await shot(page, 'chat-link-menu')
    const webTabs = page.locator('[data-page-tab^="app:browser:"]')
    if (!BEFORE) {
        await expect(menu.getByRole('menuitem')).toHaveText(['Copy', 'Open as Link', 'Open in App'])
        expect(await outside()).toEqual([])
        await menu.getByTestId('chat-menu-link-in-app').click()
        await expect(webTabs).toHaveCount(1)
        await expect(webTabs.first()).toContainText('Release board', { timeout: 15_000 })
        await expect(webTabs.first()).toHaveAttribute('data-active', 'true')
        await page.waitForTimeout(500)
        await shot(page, 'opened-in-app')
        expect(await outside()).toEqual([])
        // a plain click goes outside, as before
        await page.locator(`[data-session-item="${NOTES}"]`).first().click()
        await link.click()
        await expect.poll(outside).toEqual([url])
    }

    // ④ the terminal's
    await page.locator(`[data-session-item="${SHELL}"]`).first().click()
    await page.waitForTimeout(500)
    await writeToTerminal(page, SHELL, `clear; printf 'Board: %s\\n' '${url}'\n`)
    await expect.poll(() => termText(page, SHELL), { timeout: 20_000 }).toContain(`Board: ${url}`)
    const at = await page.evaluate((needle) => {
        for (const row of Array.from(document.querySelectorAll<HTMLElement>('.xterm-rows > div'))) {
            if (row.offsetParent === null || !row.textContent?.startsWith('Board: ') || !row.textContent.includes(needle)) continue
            const line = row.getBoundingClientRect()
            const cell = row.querySelector('span')!.getBoundingClientRect()
            return { x: cell.left + 12 * (cell.width / (row.querySelector('span')!.textContent!.length || 1)), y: line.top + line.height / 2 }
        }
        return null
    }, url)
    expect(at).not.toBeNull()
    await page.mouse.move(at!.x, at!.y)
    await page.waitForTimeout(300)
    await page.mouse.click(at!.x, at!.y, { button: 'right' })
    await page.waitForTimeout(400)
    await shot(page, 'terminal-link-menu')
    if (BEFORE) return
    expect(await outside(), 'a right-click opens nothing').toEqual([url])
    await expect(page.getByText('Open in Editor')).toHaveCount(0)
    await page.getByTestId('terminal-menu-link-in-app').click()
    await expect(webTabs).toHaveCount(2)
    expect(await outside()).toEqual([url])
})
