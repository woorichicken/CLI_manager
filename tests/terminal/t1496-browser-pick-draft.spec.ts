import { test, expect, type Locator, type Page } from '@playwright/test'
import fs from 'fs'
import http from 'http'
import type { AddressInfo } from 'net'
import os from 'os'
import path from 'path'
import { splitReply, withReply } from '../../src/shared/replyTo'
import { closeApp, launchAppWithWorkspaces, REPO_ROOT, waitForBufferText, writeToTerminal, type LaunchResult } from './helpers'

/**
 * T1496 — «Put in input box» on an element picked in the Browser tab: the words are in the session's box on screen, after
 * what was being written there, and all of it stays when the person types on. Sessions run chat-mock (Claude-shaped).
 */

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const ONE = { id: 't1496-one', name: 'T1496 one' }
const TWO = { id: 't1496-two', name: 'T1496 two' }
const PAGE = `<!doctype html><title>T1496 page</title><body style="margin:0">
<button id="pay" style="position:fixed;left:20px;top:20px;width:200px;height:80px">Pay now</button>`

test.describe('T1496 a picked element goes into the box on screen', () => {
    let app: LaunchResult | undefined
    let server: http.Server | undefined
    let home: string

    test.beforeEach(async () => {
        test.setTimeout(120_000)
        home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1496-'))
        const claude = path.join(home, 'claude')
        const session = ({ id, name }: typeof ONE, end: string) => {
            const cliSessionId = `00000000-0000-4000-8000-0000000149${end}`
            const transcript = path.join(claude, 'projects', 'x', `${cliSessionId}.jsonl`)
            fs.mkdirSync(path.dirname(transcript), { recursive: true })
            fs.writeFileSync(transcript, '')
            return { id, name, cliSessionId, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript} --work-ms 300` }
        }
        const started = http.createServer((_req, res) => res.setHeader('Content-Type', 'text/html').end(PAGE))
        server = started
        await new Promise<void>((resolve) => started.listen(0, '127.0.0.1', resolve))
        app = await launchAppWithWorkspaces(
            [{ id: 'ws-t1496', name: 'T1496 project', path: home, sessions: [session(ONE, '01'), session(TWO, '02')] }],
            { settings: { showHomeWorkspace: false }, env: { CLAUDE_CONFIG_DIR: claude } }
        )
        await app.page.setViewportSize({ width: 1280, height: 860 })
        for (const { id } of [ONE, TWO]) await waitForBufferText(app.page, id, 'Claude Code (mock)', 20_000)
    })
    test.afterEach(async () => {
        if (app) await closeApp(app)
        await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
        app = server = undefined
        fs.rmSync(home, { recursive: true, force: true })
    })

    const boxOf = (page: Page, id: string): Locator => page.locator(`[data-testid="chat-view"][data-session-id="${id}"]:visible`).getByTestId('chat-composer')
    const savedOf = (page: Page, id: string): Promise<string> =>
        page.evaluate((sessionId) => (JSON.parse(localStorage.getItem('chat-drafts') ?? '{}') as Record<string, string>)[sessionId] ?? '', id)
    const terminalBox = (page: Page, id: string): Promise<string> =>
        page.evaluate((sessionId) => window.api.feedbackTerminalContext(sessionId).then((context) => (context.terminal?.recentLines ?? []).filter((line) => line.startsWith('❯')).pop() ?? ''), id)

    async function show(page: Page, { id, name }: typeof ONE, view: 'chat' | 'terminal'): Promise<void> {
        await page.getByText(name, { exact: true }).first().click()
        await page.getByTestId(`view-toggle-${view}`).click()
        if (view === 'chat') await expect(boxOf(page, id)).toBeVisible({ timeout: 15_000 })
    }

    async function pickInto(page: Page, { id }: typeof ONE, comment: string): Promise<void> {
        const { port } = server!.address() as AddressInfo
        await page.locator('[data-browser-button]').click()
        await page.locator('[data-browser-address]').fill(`http://127.0.0.1:${port}/`)
        await page.locator('[data-browser-address]').press('Enter')
        await expect(page.locator('[data-browser-tab] [data-browser-tab-title]')).toContainText('T1496 page', { timeout: 20_000 })
        await page.locator('[data-browser-pick]').click()
        await expect(page.locator('[data-browser-picking]')).toBeVisible()
        const view = (await page.locator('[data-browser-webview]').first().boundingBox())!
        await page.waitForTimeout(300)
        await page.mouse.move(view.x + 100, view.y + 55)
        await page.mouse.move(view.x + 120, view.y + 60)
        await page.mouse.click(view.x + 120, view.y + 60)
        const sheet = page.locator('[data-browser-pick-sheet]')
        await expect(sheet).toContainText('Pay now', { timeout: 10_000 })
        await sheet.locator('[data-browser-pick-session]').selectOption(id)
        await sheet.locator('[data-browser-pick-comment]').fill(comment)
        await sheet.locator('[data-browser-pick-insert]').click()
        await expect(page.locator('[data-browser-page][data-active="true"]')).toHaveCount(0)
    }

    /** The box shows these words, and keeps them when the person types on at its end. */
    async function expectKept(page: Page, id: string, words: string[]): Promise<void> {
        const box = boxOf(page, id)
        await expect(box).toBeVisible({ timeout: 15_000 })
        for (const word of words) await expect(box).toHaveValue(new RegExp(word), { timeout: 10_000 })
        await box.click()
        await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End')
        await page.keyboard.type(' typed on')
        await expect(box).toHaveValue(/ typed on$/)
        const saved = await savedOf(page, id)
        for (const word of [...words, ' typed on']) expect(saved).toContain(word)
        expect(await box.inputValue()).toBe(saved)
    }

    test('under what was being written', async () => {
        const { page } = app!
        await show(page, ONE, 'chat')
        await boxOf(page, ONE.id).fill('half a thought')
        await pickInto(page, ONE, 'Make it wider')
        await expectKept(page, ONE.id, ['half a thought', 'Pay now', 'Make it wider'])
        expect(await savedOf(page, ONE.id)).toMatch(/^half a thought\nFrom the in-app browser/)
    })

    test('among the words of a reply, whose quote stays a quote', async () => {
        const { page } = app!
        const reply = { at: null, quote: 'Use the blue one.' }
        await page.evaluate(([id, draft]) => localStorage.setItem('chat-drafts', JSON.stringify({ [id]: draft })), [ONE.id, withReply(reply, 'half a thought')])
        await page.reload()
        await show(page, ONE, 'chat')
        const box = boxOf(page, ONE.id)
        const card = page.locator(`[data-testid="chat-view"][data-session-id="${ONE.id}"]:visible`).getByTestId('chat-reply-card')
        await expect(box).toHaveValue('half a thought')
        await expect(card).toContainText(reply.quote)
        await pickInto(page, ONE, 'Make it wider')
        await expect(box).toHaveValue(/^half a thought\nFrom the in-app browser[\s\S]*Make it wider/)
        await expect(card).toContainText(reply.quote)
        await box.click()
        await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End')
        await page.keyboard.type(' typed on')
        expect(splitReply(await savedOf(page, ONE.id))).toEqual({ reply, words: await box.inputValue() })
    })

    test('into an empty box', async () => {
        const { page } = app!
        await show(page, ONE, 'chat')
        await expect(boxOf(page, ONE.id)).toHaveValue('')
        await pickInto(page, ONE, 'Make it wider')
        await expectKept(page, ONE.id, ['Pay now', 'Make it wider'])
        expect(await savedOf(page, ONE.id)).toMatch(/^From the in-app browser/)
    })

    test('with the terminal on screen, whose unsent words come along', async () => {
        const { page } = app!
        await show(page, ONE, 'terminal')
        await writeToTerminal(page, ONE.id, 'typed in the terminal')
        await expect.poll(() => terminalBox(page, ONE.id)).toBe('❯ typed in the terminal')
        await pickInto(page, ONE, 'Make it wider')
        await expectKept(page, ONE.id, ['Pay now', 'Make it wider', 'typed in the terminal'])
        await expect.poll(() => terminalBox(page, ONE.id)).toBe('❯')
    })

    test('with another session on screen, whose words stay its own', async () => {
        const { page } = app!
        await show(page, ONE, 'chat')
        await boxOf(page, ONE.id).fill('half a thought')
        await show(page, TWO, 'chat')
        await boxOf(page, TWO.id).fill('words for two')
        await pickInto(page, ONE, 'Make it wider')
        await expectKept(page, ONE.id, ['half a thought', 'Pay now', 'Make it wider'])
        expect(await savedOf(page, TWO.id)).toBe('words for two')
        await show(page, TWO, 'chat')
        await expect(boxOf(page, TWO.id)).toHaveValue('words for two')
    })
})
