import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { chooseSidebarView, closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'
import { chat, conversation, mockAgent, resize, rows, showChat, starOf, writeClaude } from './fixtures/starred'

/**
 * T1879 (app) — a conversation opened again from its starred message has the memo it was closed with, and the Memos tab
 * shows that memo once, under the new session (report 7b971615). T1879_SHOTS=<dir> keeps pictures, named by T1879_LABEL;
 * T1879_BEFORE=1 on an older build takes only those.
 */

const SHOTS = process.env.T1879_SHOTS
const LABEL = process.env.T1879_LABEL ?? 'after'
const TALK = '18790000-0000-4000-8000-00000000a001'
const STAYS = '18790000-0000-4000-8000-00000000a002'
const MEMO = ['Ask about refunds before Friday', 'Member discount goes first']

let result: LaunchResult | null = null
let home = ''
test.beforeEach(() => { home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1879-'))) })
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
    fs.rmSync(home, { recursive: true, force: true })
})

async function shot(name: string): Promise<void> {
    if (!SHOTS || !result) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await result.page.waitForTimeout(500)
    await result.page.screenshot({ path: path.join(SHOTS, `${name}-${LABEL}.png`) })
}

test('T1879 «Open again» brings the memo back, and the Memos tab has it once', async () => {
    test.setTimeout(120_000)
    const claudeDir = path.join(home, 'claude')
    const shop = path.join(home, 'shop-web')
    fs.mkdirSync(shop)
    const file = writeClaude(claudeDir, shop, conversation(1), ['How do coupons stack?', 'Member discount first, then the coupon.'])
    const env = { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim') }
    result = await launchAppWithWorkspaces([{ id: 'w-shop', name: 'shop-web', path: shop, sessions: [
        { id: TALK, name: 'Coupons', cliSessionId: conversation(1), cliToolName: 'claude', cliCommand: mockAgent(path.join(home, 'bin'), file), memo: MEMO[0], memoPages: [MEMO[1]] },
        { id: STAYS, name: 'Front page', memo: 'Logo is too small' }
    ] }], { env, settings: { showSessionStatus: false, showHomeWorkspace: false, showBots: false } })
    const { app, page, userDataDir } = result
    await app.evaluate(({ dialog }) => { dialog.showMessageBox = (async () => ({ response: 1, checkboxChecked: false })) as never })
    await resize(app, 1200, 800)
    await chooseSidebarView(page, 'list')
    const config = (): any => JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8'))
    const reopened = (): any => config().workspaces.flatMap((w: any) => w.sessions).find((s: any) => s.cliSessionId === conversation(1))

    await showChat(page, TALK)
    await starOf(page, 'Member discount first').click()
    await chat(page).getByTestId('chat-composer').click()
    await page.keyboard.press('Meta+w')
    await expect(page.locator(`[data-session-item="${TALK}"]`)).toHaveCount(0)
    await expect.poll(() => config().closedMemos?.map((memo: any) => memo.pages)).toEqual([MEMO])

    await page.getByTestId('sidebar-starred-toggle').click()
    await rows(page).first().click()
    await page.getByTestId('star-window-open').click()
    await expect(page.getByTestId('star-window')).toHaveCount(0, { timeout: 30_000 })
    await expect.poll(() => reopened()?.id, { timeout: 20_000 }).toBeTruthy()
    const id = reopened().id as string
    await page.locator(`[data-session-memo-toggle="${id}"]`).click()
    const pad = page.locator(`[data-session-memo-panel="${id}"]`)
    await expect(pad).toBeVisible()
    await shot('memo-in-session')
    await page.keyboard.press('Meta+6')
    await expect(page.locator('[data-memos-total]')).toBeVisible()
    const fold = page.locator('[data-memos-closed-toggle]')
    if (await fold.count()) await fold.click()
    await shot('memos-tab')
    if (process.env.T1879_BEFORE === '1') return

    expect([reopened().memo, ...reopened().memoPages]).toEqual(MEMO)
    expect(config().closedMemos).toEqual([])
    await expect(page.locator('[data-memos-total]')).toHaveText('2 memos')
    await expect(page.locator('[data-memos-closed] [data-memo-card]')).toHaveCount(0)
    await expect(page.locator('[data-memo-card]').filter({ hasText: MEMO[0] })).toHaveCount(1)
    expect(result.pageErrors).toEqual([])
})
