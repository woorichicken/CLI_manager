import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { activateSession, closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'
import { relaunch, resize } from './fixtures/starred'

/**
 * T1584 — important memo pages in the app: kept in config.json beside a memo that is stored as before, there after a
 * restart, taken back with Undo and on the closed memo. `T1584_SHOTS=<dir>` leaves the scenes at 1200 and 900 wide.
 */

const SHOTS = process.env.T1584_SHOTS
let ctx: LaunchResult | null = null
let home = ''
test.beforeEach(() => { home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1584-'))) })
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    fs.rmSync(home, { recursive: true, force: true })
})

const PAGES = ['장바구니 먼저 끝내고 검색은 금요일 이후에\n\n환불 문구는 팀장에게 물어보기', '배포 전에 꼭 확인\n- 결제 화면\n- 환불 메일\n- 재고 숫자']
const env = (): Record<string, string> => ({ CLIMANAGER_HOME: path.join(home, 'clim'), CLIMANAGER_TEST_UNDO_END_MS: '4000' })
const config = (): any => JSON.parse(fs.readFileSync(path.join(ctx!.userDataDir, 'config.json'), 'utf8'))
const stored = (id: string): any => config().workspaces.flatMap((w: any) => w.sessions).find((s: any) => s.id === id)
const card = (page: Page, id: string) => page.locator(`[data-memo-card="${id}"]`)
const only = (page: Page) => page.locator('[data-memos-important]')
const shoot = async (name: string): Promise<void> => {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    for (const width of [1200, 900]) {
        await resize(ctx!.app, width, 800)
        await ctx!.page.mouse.move(5, 5)
        await ctx!.page.waitForTimeout(400)
        await ctx!.page.screenshot({ path: path.join(SHOTS, `${name}-${width}.png`) })
    }
    await resize(ctx!.app, 1200, 800)
}

test('T1584 marked on the pad and on a card; a restart, Undo and the end of its session keep it', async () => {
    test.setTimeout(120_000)
    for (const name of ['a', 'b']) fs.mkdirSync(path.join(home, name))
    ctx = await launchAppWithWorkspaces([
        { id: 'w1', name: '온라인 서점', path: path.join(home, 'a'), sessions: [
            { id: 's1', name: '서점 팀장', memo: PAGES[0], memoPages: [PAGES[1]] },
            { id: 's2', name: '결제 화면', memo: '카드 번호 칸이 좁음\n아이폰에서 다시 보기' },
            { id: 's3', name: '상품 목록', memo: '사진 비율 4:3 으로' }] },
        { id: 'w2', name: '예약 앱', path: path.join(home, 'b'), sessions: [
            { id: 's4', name: '알림 문자', memo: '발송은 오전 10시 이후에만\n주말은 월요일로 미루기' },
            { id: 's5', name: '달력 화면', memo: '지난달 버튼이 작음' }] }
    ], { settings: { showHomeWorkspace: false, undoSessionEnd: true }, env: env() })
    let page = ctx.page
    await resize(ctx.app, 1200, 800)
    await activateSession(page, '서점 팀장')
    await page.locator('[data-session-memo-toggle="s1"]').click()
    await page.getByTestId('session-memo-next').click()
    await page.getByTestId('session-memo-star').click()
    await expect(page.getByTestId('session-memo-star')).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(() => stored('s1').memoStars?.at).toEqual([1])
    expect(stored('s1')).toMatchObject({ memo: PAGES[0], memoPages: [PAGES[1]] })
    await page.locator('[data-session-memo-panel="s1"] textarea').evaluate((el) => el.blur())
    await shoot('pad-star')

    await page.keyboard.press('Meta+6')
    await expect(card(page, 's1')).toBeVisible()
    await card(page, 's1').locator('[aria-label="Next page"]').click()
    await expect(card(page, 's1').locator('[data-memo-star]')).toHaveAttribute('aria-pressed', 'true')
    await card(page, 's4').hover()
    await card(page, 's4').locator('[data-memo-star]').click()
    await expect(only(page)).toHaveText('Important2')
    await shoot('memos-stars')
    await only(page).click()
    await expect(page.locator('[data-memo-card]')).toHaveCount(2)
    await shoot('memos-only')

    ctx = await relaunch(ctx, env(), 5)
    page = ctx.page
    await resize(ctx.app, 1200, 800)
    await activateSession(page, '알림 문자')
    await page.keyboard.press('Meta+6')
    await expect(only(page)).toHaveText('Important2')

    // back to the session, ended with ⌘W: Undo, and then for good
    await card(page, 's4').locator('[data-memo-go]').click()
    await page.keyboard.press('Meta+w')
    await expect(page.locator('[data-session-item="s4"]')).toHaveCount(0)
    await page.getByRole('button', { name: 'Undo' }).click()
    await expect(page.locator('[data-session-item="s4"]')).toHaveCount(1)
    expect(stored('s4').memoStars.at).toEqual([0])
    await activateSession(page, '알림 문자')
    await page.keyboard.press('Meta+w')
    await expect.poll(() => (config().closedMemos ?? []).map((memo: any) => [memo.sessionId, memo.starred]), { timeout: 15_000 }).toEqual([['s4', [0]]])
    await page.keyboard.press('Meta+6')
    await expect(only(page)).toHaveText('Important2')
    await only(page).click()
    await expect(page.locator('[data-memos-closed] [data-memo-card="s4"] [data-memo-star]')).toHaveAttribute('aria-pressed', 'true')
    await expect(card(page, 's1').locator('[data-memo-page]')).toHaveText('2 / 2')
})
