import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { chooseSidebarView, closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'
import { conversation, mockAgent, resize, rows, showChat, starOf, storedStars, writeClaude } from './fixtures/starred'

/**
 * T1585 — the sidebar's ★ list moves a star to its conversation's last answer and back, also with that Chat not on
 * screen; a closed session's star stays and the row says why. `T1585_SHOTS=<dir>` leaves the scenes.
 */

const SHOTS = process.env.T1585_SHOTS
const SAID = ['장바구니 할인 순서를 정리해 줘', '회원 할인을 먼저 빼고, 쿠폰은 그다음에 빼는 것으로 정리했습니다. 두 쿠폰이 겹치면 큰 쪽 하나만 씁니다.',
    '좋아. 쿠폰 순서는 반대로 하자', '바꿨습니다. 이제 쿠폰을 먼저 빼고 회원 할인을 나중에 뺍니다. 앞서 정리한 순서는 더 이상 쓰지 않습니다.',
    '무료 배송 기준도 바뀌어야 하나?', '아니요. 무료 배송은 할인 전 금액으로 계산하므로 그대로 둡니다.']
let ctx: LaunchResult | null = null
let home = ''
test.beforeEach(() => { home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1585-'))) })
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    fs.rmSync(home, { recursive: true, force: true })
})

const words = (page: Page) => page.getByTestId('sidebar-starred-words')
const move = (page: Page) => page.getByTestId('sidebar-starred-move')
const pressLatest = async (page: Page, row: number): Promise<void> => {
    await rows(page).nth(row).hover()
    await page.getByTestId('sidebar-starred-latest').nth(row).click()
}
const shoot = async (name: string): Promise<void> => {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    for (const width of [900, 1200]) {
        await resize(ctx!.app, width, 800)
        await ctx!.page.waitForTimeout(400)
        await ctx!.page.screenshot({ path: path.join(SHOTS, `${name}-${width}.png`) })
    }
}

test('T1585 moved to the latest answer from the list, and back', async () => {
    test.setTimeout(120_000)
    const claudeDir = path.join(home, 'claude')
    const shop = path.join(home, 'shop')
    fs.mkdirSync(shop)
    const session = (n: number, name: string, said: string[]) => {
        const file = writeClaude(claudeDir, shop, conversation(n), said)
        return { id: `s${n}`, name, cliSessionId: conversation(n), cliToolName: 'claude', cliCommand: mockAgent(path.join(home, 'bin', String(n)), file) }
    }
    ctx = await launchAppWithWorkspaces([{ id: 'w1', name: '온라인 서점', path: shop, sessions: [session(1, '할인 규칙', SAID), session(2, '결제 화면', ['카드 칸이 좁아', '넓혔습니다.'])] }],
        { env: { CLAUDE_CONFIG_DIR: claudeDir, CLIMANAGER_HOME: path.join(home, 'clim') }, settings: { showHomeWorkspace: false } })
    const { page, app } = ctx
    await app.evaluate(({ dialog }) => { dialog.showMessageBox = (async () => ({ response: 1, checkboxChecked: false })) as never })
    await resize(app, 1200, 800)
    await chooseSidebarView(page, 'list')
    await showChat(page, 's1')
    await starOf(page, SAID[1].slice(0, 12)).click()
    await page.getByTestId('chat-star-note').click()
    await page.keyboard.type('할인 순서 결정')
    await page.keyboard.press('Enter')
    await showChat(page, 's2')
    await starOf(page, '넓혔습니다').click()
    await page.getByTestId('sidebar-starred-toggle').click()
    await expect(rows(page)).toHaveCount(2)

    await showStarred(page, 1)
    await rows(page).nth(1).hover()
    await expect(page.getByTestId('sidebar-starred-latest').nth(1)).toHaveCSS('opacity', '1')
    await shoot('star-button')
    // double-clicked, it is one move and not a move and a refusal
    await rows(page).nth(1).hover()
    await page.getByTestId('sidebar-starred-latest').nth(1).dblclick()
    await expect(move(page)).toContainText('Moved to the latest')
    await expect(words(page)).toHaveText(['넓혔습니다.', SAID[5]])
    await expect(page.getByTestId('sidebar-starred-note')).toHaveText('할인 순서 결정')
    await expect(starOf(page, SAID[5].slice(0, 12))).toHaveAttribute('aria-pressed', 'true')
    await expect(starOf(page, SAID[1].slice(0, 12))).toHaveAttribute('aria-pressed', 'false')
    expect(storedStars(ctx)).toHaveLength(2)
    await page.mouse.move(700, 20)
    await shoot('star-moved')

    await pressLatest(page, 1)
    await expect(move(page)).toContainText('on the latest message already')
    await page.getByTestId('sidebar-starred-undo-move').click()
    await expect(move(page)).toHaveCount(0)
    await expect(words(page)).toHaveText(['넓혔습니다.', SAID[1]])
    await expect(starOf(page, SAID[1].slice(0, 12))).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByTestId('sidebar-starred-note')).toHaveText('할인 순서 결정')

    // the other session is on screen: its row is not the one moved
    await rows(page).nth(0).click()
    await pressLatest(page, 1)
    await expect(words(page)).toHaveText(['넓혔습니다.', SAID[5]])

    await page.evaluate(() => window.api.removeSession('w1', 's2'))
    await page.reload()
    await page.getByTestId('sidebar-starred-toggle').click()
    await expect(page.locator('[data-testid="sidebar-starred-row"][data-closed]')).toHaveCount(1)
    await pressLatest(page, 0)
    await expect(move(page)).toContainText('Its session is closed')
    await expect(words(page).nth(0)).toHaveText('넓혔습니다.')
})

async function showStarred(page: Page, row: number): Promise<void> {
    await rows(page).nth(row).click()
    await expect(starOf(page, SAID[1].slice(0, 12))).toHaveAttribute('aria-pressed', 'true')
}
