import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { chooseSidebarView, closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'
import { chat, conversation, mockAgent, resize, rows, showChat, starOf, storedStars, turnWith, writeClaude } from './fixtures/starred'

/**
 * T1586 — «Pick in the chat»: after a move the star waits in its session's Chat for the message to go to. One press on a
 * message moves it, whatever was under the pointer; Esc, Cancel, another session and Terminal end it with the star where
 * it was; earlier turns can be read meanwhile, and what was being written stays. `T1586_SHOTS=<dir>` leaves the scenes.
 */

const SHOTS = process.env.T1586_SHOTS
const SAID = ['장바구니 할인 순서를 정리해 줘', '회원 할인을 먼저 빼고, 쿠폰은 그다음에 빼는 것으로 정리했습니다. 두 쿠폰이 겹치면 큰 쪽 하나만 씁니다.',
    '좋아. 쿠폰 순서는 반대로 하자', '바꿨습니다. 이제 쿠폰을 먼저 빼고 회원 할인을 나중에 뺍니다. 앞서 정리한 순서는 더 이상 쓰지 않습니다.',
    '무료 배송 기준도 바뀌어야 하나?', '아니요. 무료 배송은 할인 전 금액으로 계산하므로 그대로 둡니다.']
let ctx: LaunchResult | null = null
let home = ''
test.beforeEach(() => { home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1586-'))) })
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    fs.rmSync(home, { recursive: true, force: true })
})

const words = (page: Page) => page.getByTestId('sidebar-starred-words')
const line = (page: Page) => page.getByTestId('sidebar-starred-move')
const band = (page: Page) => page.getByTestId('chat-star-pick')
const box = (page: Page) => chat(page).getByTestId('chat-composer')
const start = (text: string): string => text.slice(0, 12)
const shoot = async (name: string, before: () => Promise<void> = async () => undefined): Promise<void> => {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await expect(ctx!.page.getByTestId('draft-handoff-notice'), 'from showing the Chat at first').toHaveCount(0, { timeout: 10_000 })
    for (const width of [900, 1200]) {
        await resize(ctx!.app, width, 800)
        await ctx!.page.waitForTimeout(300)
        await before()
        await ctx!.page.waitForTimeout(200)
        await ctx!.page.screenshot({ path: path.join(SHOTS, `${name}-${width}.png`) })
    }
}

async function open(talks: string[][]): Promise<Page> {
    const claudeDir = path.join(home, 'claude')
    const shop = path.join(home, 'shop')
    fs.mkdirSync(shop)
    const sessions = talks.map((said, at) => {
        const file = writeClaude(claudeDir, shop, conversation(at + 1), said)
        return { id: `s${at + 1}`, name: ['할인 규칙', '결제 화면'][at], cliSessionId: conversation(at + 1), cliToolName: 'claude', cliCommand: mockAgent(path.join(home, 'bin', String(at)), file) }
    })
    ctx = await launchAppWithWorkspaces([{ id: 'w1', name: '온라인 서점', path: shop, sessions }],
        { env: { CLAUDE_CONFIG_DIR: claudeDir, CLIMANAGER_HOME: path.join(home, 'clim') }, settings: { showHomeWorkspace: false } })
    await resize(ctx.app, 1200, 800)
    await chooseSidebarView(ctx.page, 'list')
    await showChat(ctx.page, 's1')
    return ctx.page
}

async function starAndMove(page: Page, said: string, note?: string): Promise<void> {
    await starOf(page, start(said)).click()
    if (note) {
        await page.getByTestId('chat-star-note').click()
        await page.keyboard.type(note)
        await page.keyboard.press('Enter')
    }
    await page.getByTestId('sidebar-starred-toggle').click()
    await rows(page).first().hover()
    await page.getByTestId('sidebar-starred-latest').click()
    await expect(line(page)).toContainText('Moved to the latest')
}

const pick = async (page: Page): Promise<void> => {
    await page.getByTestId('sidebar-starred-pick').click()
    await expect(band(page)).toContainText('Click the message the star should move to')
    await expect(line(page)).toHaveText('Pick a message in the chat…')
}

test('T1586 picked in the chat: an answer, then the person’s own message; Undo goes to the first place', async () => {
    test.setTimeout(120_000)
    const page = await open([SAID, ['카드 칸이 좁아', '넓혔습니다.']])
    await starAndMove(page, SAID[1], '할인 순서 결정')
    await box(page).fill('쓰던 글')

    await pick(page)
    await expect(turnWith(page, start(SAID[5])).locator('.chat-star-chip')).toHaveText('★ now here')
    await expect(turnWith(page, start(SAID[1])).locator('.chat-star-chip')).toHaveText('☆ was here')
    await expect(page.locator('.chat-star-chip')).toHaveCount(2)
    await shoot('star-pick', () => turnWith(page, start(SAID[3])).hover())
    await expect(turnWith(page, start(SAID[3]))).toHaveCSS('cursor', 'pointer')
    expect(await turnWith(page, start(SAID[3])).evaluate((turn) => getComputedStyle(turn, '::after').content)).toBe('"Move the star here"')

    await turnWith(page, start(SAID[3])).click()
    await expect(band(page)).toHaveCount(0)
    await expect(line(page)).toContainText('Moved to the message you chose')
    await expect(page.getByTestId('sidebar-starred-pick')).toHaveCount(0)
    await expect(words(page)).toHaveText(SAID[3])
    await expect(page.getByTestId('sidebar-starred-note')).toHaveText('할인 순서 결정')
    await expect(starOf(page, start(SAID[3]))).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('.chat-star-chip')).toHaveCount(0)
    await expect(box(page)).toHaveValue('쓰던 글')
    await page.mouse.move(700, 20)
    await shoot('star-picked')
    expect(storedStars(ctx!)).toHaveLength(1)

    await rows(page).first().hover()
    await page.getByTestId('sidebar-starred-latest').click()
    await pick(page)
    await turnWith(page, start(SAID[2])).click()
    await expect(page.getByTestId('sidebar-starred-where')).toContainText('You · ')
    await page.getByTestId('sidebar-starred-undo-move').click()
    await expect(words(page)).toHaveText(SAID[1])
    await expect(starOf(page, start(SAID[1]))).toHaveAttribute('aria-pressed', 'true')
})

test('T1586 ended without a pick: Esc, Cancel, another session, Terminal', async () => {
    test.setTimeout(120_000)
    const page = await open([SAID, ['카드 칸이 좁아', '넓혔습니다.']])
    await starAndMove(page, SAID[1])
    await box(page).fill('쓰던 글')
    const over = async (): Promise<void> => {
        await expect(band(page)).toHaveCount(0)
        await expect(line(page)).toContainText('Moved to the latest')
        await expect(words(page)).toHaveText(SAID[5])
    }
    await pick(page)
    await box(page).press('Escape')
    await over()
    await pick(page)
    await page.getByTestId('chat-star-pick-cancel').click()
    await over()
    await expect(box(page)).toHaveValue('쓰던 글')
    await pick(page)
    await page.locator('[data-session-tab]').first().waitFor()
    await page.keyboard.press('Meta+BracketRight')
    await expect(chat(page), 'the other session, on its terminal').toHaveCount(0)
    await over()
    await pick(page)
    await expect(chat(page), 'its Chat is back on screen').toHaveAttribute('data-session-id', 's1')
    await page.getByTestId('view-toggle-terminal').locator('visible=true').first().click()
    await over()
    await pick(page)
    await expect(chat(page), 'out of Terminal').toHaveAttribute('data-session-id', 's1')
    await turnWith(page, start(SAID[5])).click()
    await expect(band(page), 'the message it is on is not one to move to').toHaveCount(1)
    await expect(words(page)).toHaveText(SAID[5])
})

test('T1586 side by side, the other pane made active ends it; so does leaving the list', async () => {
    test.setTimeout(120_000)
    const page = await open([SAID, ['카드 칸이 좁아', '넓혔습니다.']])
    await starAndMove(page, SAID[1])
    await pick(page)
    await page.getByTestId('sidebar-starred-toggle').click()
    await expect(band(page)).toHaveCount(0)
    for (const id of ['s1', 's2']) {
        await page.locator(`[data-session-item="${id}"]`).first().hover()
        await page.locator(`[data-session-select="${id}"]`).click()
    }
    await page.getByRole('button', { name: /side by side/i }).first().click()
    await expect(page.locator('[data-session-pane]')).toHaveCount(2)
    await page.getByTestId('sidebar-starred-toggle').click()
    await rows(page).first().hover()
    await page.getByTestId('sidebar-starred-latest').click()
    await expect(line(page)).toContainText('on the latest message already')
    await starOf(page, start(SAID[5])).click()
    await starOf(page, start(SAID[1])).click()
    await rows(page).first().hover()
    await page.getByTestId('sidebar-starred-latest').first().click()
    await pick(page)
    await page.locator('[data-session-pane="s2"]').click({ position: { x: 60, y: 200 } })
    await expect(band(page)).toHaveCount(0)
    await turnWith(page, start(SAID[3])).click()
    await expect(words(page).first()).toHaveText(SAID[5])
})

test('T1586 what is in a message is not pressed; earlier turns are read and picked', async () => {
    test.setTimeout(120_000)
    const long = Array.from({ length: 230 }, (_, k) => (k % 2 ? `Answer ${k} about the parser.` : `Question ${k} about the parser?`))
    long[3] = 'The very early answer.'
    long[227] = 'See [the notes](https://example.com/notes) about it.'
    const page = await open([long])
    await ctx!.app.evaluate(({ shell }) => {
        ;(globalThis as any).__opened = []
        shell.openExternal = async (url: string) => { (globalThis as any).__opened.push(url) }
    })
    await starAndMove(page, 'Answer 225 a')
    await pick(page)
    const link = turnWith(page, 'the notes').locator('a')
    const at = (await link.boundingBox())!
    await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2)
    await expect(words(page)).toHaveText('See the notes about it.')
    expect(await ctx!.app.evaluate(() => (globalThis as any).__opened)).toEqual([])

    await rows(page).first().hover()
    await page.getByTestId('sidebar-starred-latest').click()
    await pick(page)
    await chat(page).getByTestId('chat-show-earlier').click()
    await expect(turnWith(page, 'The very early answer')).toHaveCount(1)
    await expect(band(page)).toHaveCount(1)
    await turnWith(page, 'The very early answer').scrollIntoViewIfNeeded()
    // by keyboard, on a button inside it: that message is picked and the button does nothing
    await turnWith(page, 'The very early answer').getByTestId('chat-star').focus()
    await page.keyboard.press('Enter')
    await expect(words(page)).toHaveText('The very early answer.')
    expect(storedStars(ctx!)).toHaveLength(1)
})
