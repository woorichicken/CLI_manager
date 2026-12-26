import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { activateSession, closeApp, launchAppWithWorkspaces, resizeMainWindow, type LaunchResult } from './helpers'

/**
 * T971 — the Memos tab (person 12-23 «메모도 한눈에 볼수 있는 화면»): every session's memo as a card. Read from config.json,
 * the system clipboard and the terminal on screen, not from the page alone. T971_SHOTS=<folder> keeps pictures.
 */

const IDS = { lead: 's-t971-lead', bug: 's-t971-bug', none: 's-t971-none', book: 's-t971-book', long: 's-t971-long' }
const LONG = Array.from({ length: 14 }, (_, i) => `${i + 1}. line`).join('\n')
const TAB = '[data-page-tab="app:memos"]'

let ctx: LaunchResult | null = null
const dirs: string[] = []
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})
const dir = (): string => {
    const made = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t971-'))
    dirs.push(made)
    return made
}
const config = (): any => JSON.parse(fs.readFileSync(path.join(ctx!.userDataDir, 'config.json'), 'utf8'))
const stored = (id: string): any => config().workspaces.flatMap((w: any) => w.sessions).find((s: any) => s.id === id)
const card = (page: Page, id: string) => page.locator(`[data-memo-card="${id}"]`)
const clipboard = (): Promise<string> => ctx!.app.evaluate(({ clipboard }) => clipboard.readText())
const cardIds = (page: Page): Promise<string[]> => page.locator('[data-memo-card]').evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.memoCard!))
async function shot(page: Page, name: string): Promise<void> {
    if (!process.env.T971_SHOTS) return
    await page.waitForTimeout(300)
    await page.screenshot({ path: path.join(process.env.T971_SHOTS, `${name}.png`) })
}

async function launch(settings: Record<string, unknown> = {}): Promise<Page> {
    ctx = await launchAppWithWorkspaces([
        { id: 'ws-store', name: '온라인 서점', path: dir(), sessions: [
            { id: IDS.lead, name: '서점 팀장', memo: '장바구니 먼저 끝내고 검색은 금요일 이후에' },
            { id: IDS.bug, name: '장바구니 버그', memo: '쿠폰 두 장이 겹칠 때만', memoPages: ['주문번호 1042', 'third page'] },
            { id: IDS.none, name: '상품 목록' }
        ] },
        { id: 'ws-book', name: '예약 앱', path: dir(), sessions: [
            { id: IDS.book, name: '예약 팀장', memo: '주소 https://wiki.example.com/team/pages/onboarding-guide 참고' },
            { id: IDS.long, name: '알림 문자', memo: LONG }
        ] }
    ], { settings: { showHomeWorkspace: false, ...settings }, env: { CLIMANAGER_HOME: dir() } })
    await resizeMainWindow(ctx.app, 1280, 800)
    await activateSession(ctx.page, '상품 목록')
    return ctx.page
}

test('T971 every memo as a card: names, order, copy, pages, find, and a click goes to the session', async () => {
    test.setTimeout(120_000)
    const page = await launch()
    await page.keyboard.press('Meta+6')
    await expect(page.locator(TAB)).toHaveAttribute('data-active', 'true')
    await expect(page.locator('[data-memos-total]')).toHaveText('4 memos')
    expect(await cardIds(page), 'the sidebar order; no card for the session without a memo').toEqual([IDS.lead, IDS.bug, IDS.book, IDS.long])
    await expect(card(page, IDS.bug).locator('[data-memo-folder]')).toHaveText('온라인 서점')
    await expect(card(page, IDS.bug).locator('[data-memo-go]')).toHaveText('장바구니 버그')
    await expect(page.locator('[data-memos-page]')).toHaveAttribute('data-memo-paper', 'yellow')
    await shot(page, 'memos-1280')

    // a long memo is folded, and opens in place
    const words = card(page, IDS.long).locator('[data-memo-text]')
    const folded = (await words.boundingBox())!.height
    await card(page, IDS.long).locator('[data-memo-more]').click()
    await expect.poll(async () => (await words.boundingBox())!.height).toBeGreaterThan(folded + 40)
    await expect(card(page, IDS.lead).locator('[data-memo-more]')).toHaveCount(0)

    // pages turn, and copy takes the one shown; neither leaves the tab
    const before = await clipboard()
    try {
        await card(page, IDS.bug).getByLabel('Next page').click()
        await expect(card(page, IDS.bug).locator('[data-memo-page]')).toHaveText('2 / 3')
        await card(page, IDS.bug).locator('[data-memo-copy]').click()
        await expect.poll(clipboard).toBe('주문번호 1042')
        await expect(card(page, IDS.bug).locator('[data-memo-copy]')).toHaveAttribute('aria-label', 'Copied')
        await card(page, IDS.book).locator('[data-memo-copy]').click()
        await expect.poll(clipboard, 'the whole address, not the short one').toContain('/team/pages/onboarding-guide')
    } finally {
        await ctx!.app.evaluate(({ clipboard }, text) => clipboard.writeText(text), before)
    }
    await expect(page.locator(TAB)).toHaveAttribute('data-active', 'true')

    // a link opens in the browser and does not go to the session
    await ctx!.app.evaluate(({ shell }) => {
        const opened: string[] = []
        ;(globalThis as any).__opened = opened
        shell.openExternal = async (url: string) => void opened.push(url)
    })
    await card(page, IDS.book).locator('a').click()
    await expect.poll(() => ctx!.app.evaluate(() => (globalThis as any).__opened)).toEqual(['https://wiki.example.com/team/pages/onboarding-guide'])
    await expect(page.locator(TAB)).toHaveAttribute('data-active', 'true')

    // ⌘F finds in the text of any page and in the names
    await page.locator('[data-memos-page]').focus()
    await page.keyboard.press('Meta+f')
    const find = page.locator('[data-memos-find]')
    await expect(find).toBeFocused()
    await find.fill('THIRD')
    expect(await cardIds(page)).toEqual([IDS.bug])
    await expect(page.locator('[data-memos-page]').getByRole('status')).toHaveText('1 / 4')
    await expect(card(page, IDS.bug).locator('mark')).toHaveText('third')
    await shot(page, 'memos-find')
    await find.fill('예약 앱')
    expect(await cardIds(page)).toEqual([IDS.book, IDS.long])
    await find.fill('세금')
    await expect(page.locator('[data-memos-no-match]')).toContainText('세금')
    await page.keyboard.press('Escape')
    await expect(page.locator('[data-memo-card]')).toHaveCount(4)
    await expect(page.locator(TAB)).toHaveAttribute('data-active', 'true')

    // dragging over the words picks them; a click goes
    const box = (await card(page, IDS.lead).locator('[data-memo-text]').boundingBox())!
    await page.mouse.move(box.x + 4, box.y + 8)
    await page.mouse.down()
    await page.mouse.move(box.x + 90, box.y + 8, { steps: 4 })
    await page.mouse.up()
    await expect(page.locator(TAB)).toHaveAttribute('data-active', 'true')
    await card(page, IDS.bug).locator('[data-memo-text]').click()
    await expect(page.locator(TAB)).not.toHaveAttribute('data-active', 'true')
    await expect(page.locator(`[data-session-memo-toggle="${IDS.bug}"]`)).toBeVisible()

    // by keyboard, and Esc goes back to the session
    await page.locator(`[data-session-memo-toggle="${IDS.bug}"]`).click()
    await page.getByTestId('session-memo-all').click()
    await expect(page.locator(TAB)).toHaveAttribute('data-active', 'true')
    await page.keyboard.press('Escape')
    await expect(page.locator(TAB)).not.toHaveAttribute('data-active', 'true')
    await page.keyboard.press('Meta+6')
    await card(page, IDS.book).locator('[data-memo-go]').press('Enter')
    await expect(page.locator(`[data-session-memo-toggle="${IDS.book}"]`)).toBeVisible()
})

test('T971 the pencil edits in the card; the card and the memo in the session always have each other\'s words', async () => {
    test.setTimeout(120_000)
    const page = await launch()
    await page.keyboard.press('Meta+6')
    await card(page, IDS.bug).hover()
    const columnOf = (id: string): Promise<number> => card(page, id).evaluate((el) => Math.round(el.getBoundingClientRect().left))
    const columns = await Promise.all(Object.values(IDS).filter((id) => id !== IDS.none).map(columnOf))
    await card(page, IDS.bug).locator('[data-memo-edit]').click()
    const text = page.locator('[data-memo-box]')
    await expect(text).toBeFocused()
    await text.pressSequentially('\nmore\nand more\nand more\nand more\nand more')
    await expect(text).toBeFocused()
    await shot(page, 'memos-edit')
    expect(await card(page, IDS.bug).locator('[data-memo-go]').evaluate((el) => el.scrollWidth - el.clientWidth), 'the name is whole').toBe(0)
    expect(await Promise.all(Object.values(IDS).filter((id) => id !== IDS.none).map(columnOf)), 'no card moved to another column').toEqual(columns)
    await expect.poll(() => stored(IDS.bug)).toMatchObject({ memo: '쿠폰 두 장이 겹칠 때만\nmore\nand more\nand more\nand more\nand more', memoPages: ['주문번호 1042', 'third page'] })

    // the memo's own keys are not for the memo hidden under the tab
    await page.keyboard.press('Meta+Alt+n')
    await page.keyboard.press('Meta+j')
    await expect(page.locator('[data-session-memo-panel]')).toHaveCount(0)

    // a new page, then deleting one with words asks once more
    await page.locator('[data-memo-new-page]').click()
    await expect(card(page, IDS.bug).locator('[data-memo-page]')).toHaveText('4 / 4')
    await expect(text).toBeFocused()
    await text.pressSequentially('four')
    await expect.poll(() => stored(IDS.bug).memoPages).toEqual(['주문번호 1042', 'third page', 'four'])
    const del = card(page, IDS.bug).locator('[data-memo-delete]')
    await del.click()
    await expect(card(page, IDS.bug).locator('[data-memo-page]')).toHaveText('4 / 4')
    await del.click()
    await expect.poll(() => stored(IDS.bug).memoPages).toEqual(['주문번호 1042', 'third page'])

    // Esc ends the edit, not the tab; typing just before going is saved, and the session's memo has it
    await page.keyboard.press('Escape')
    await expect(text).toHaveCount(0)
    await expect(page.locator(TAB)).toHaveAttribute('data-active', 'true')
    await card(page, IDS.lead).hover()
    await card(page, IDS.lead).locator('[data-memo-edit]').click()
    await text.fill('from the card')
    await card(page, IDS.lead).getByText('Go to session').click()
    await expect(page.locator(TAB)).not.toHaveAttribute('data-active', 'true')
    await expect.poll(() => stored(IDS.lead).memo).toBe('from the card')
    await page.locator(`[data-session-memo-toggle="${IDS.lead}"]`).click()
    const pad = page.locator(`[data-session-memo-panel="${IDS.lead}"]`)
    await expect(pad.locator('textarea')).toHaveValue('from the card')

    // and the other way, without waiting for the pad's save
    await pad.locator('textarea').fill('from the session')
    await page.keyboard.press('Meta+6')
    await expect(card(page, IDS.lead).locator('[data-memo-text]')).toHaveText('from the session')
    expect(stored(IDS.lead).memo).toBe('from the session')

    // from one card's edit straight to the one under it: the first folds only after the click has landed
    await card(page, IDS.lead).hover()
    await card(page, IDS.lead).locator('[data-memo-edit]').click()
    await card(page, IDS.bug).hover()
    await card(page, IDS.bug).locator('[data-memo-edit]').click()
    await expect(card(page, IDS.bug).locator('[data-memo-box]')).toBeFocused()
    await expect(card(page, IDS.lead)).not.toHaveAttribute('data-editing', '')
    await card(page, IDS.lead).locator('[data-memo-text]').click()
    await expect(page.locator(TAB)).not.toHaveAttribute('data-active', 'true')
    await page.keyboard.press('Meta+6')
    await expect(text).toHaveCount(0)

    // a memo emptied here loses its card once the edit is over
    await card(page, IDS.lead).hover()
    await card(page, IDS.lead).locator('[data-memo-edit]').click()
    await text.fill('')
    await expect.poll(() => stored(IDS.lead).memo).toBe('')
    await expect(card(page, IDS.lead)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(card(page, IDS.lead)).toHaveCount(0)
    await expect(page.locator('[data-memos-total]')).toHaveText('3 memos')
})

test('T971 the paper is chosen in Settings and colours the tab and the memo in a session; 900 wide nothing is cut', async () => {
    test.setTimeout(120_000)
    const page = await launch()
    await page.keyboard.press('Meta+,')
    await expect(page.getByTestId('setting-memo-paper-yellow')).toHaveAttribute('aria-checked', 'true')
    await page.getByTestId('setting-memo-paper-dark').click()
    await shot(page, 'memos-settings')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect.poll(() => config().settings.memoPaper).toBe('dark')
    await activateSession(page, '서점 팀장')
    await page.locator(`[data-session-memo-toggle="${IDS.lead}"]`).click()
    await expect(page.locator(`[data-session-memo-panel="${IDS.lead}"]`)).toHaveAttribute('data-memo-paper', 'dark')
    expect(await page.locator('.memo-pad').evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(58, 50, 25)')
    await shot(page, 'memos-pad-dark')
    await page.getByTestId('sidebar-view-menu').click()
    await page.locator('[data-view-tab="memos"]').click()
    await expect(page.locator('[data-memos-page]')).toHaveAttribute('data-memo-paper', 'dark')
    for (const width of [1280, 900]) {
        await resizeMainWindow(ctx!.app, width, 800)
        await page.waitForTimeout(400)
        expect(await page.locator('.memo-name').evaluateAll((els) => els.filter((el) => el.scrollWidth > el.clientWidth).map((el) => el.textContent)), `names cut at ${width}`).toEqual([])
        expect(await page.locator('[data-memos-list]').evaluate((el) => el.scrollWidth - el.clientWidth), `sideways at ${width}`).toBeLessThanOrEqual(0)
        await shot(page, `memos-dark-${width}`)
    }
})
