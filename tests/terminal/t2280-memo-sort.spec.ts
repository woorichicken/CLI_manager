import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { activateSession, closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'
import { relaunch, resize } from './fixtures/starred'

/**
 * T2280 — Sort in the app: a memo typed in its session is dated in config.json and comes first under «Recently edited»,
 * the closed one with its time, and all of it is there after a restart. `T2280_SHOTS=<dir>` leaves pictures.
 */

const SHOTS = process.env.T2280_SHOTS
let ctx: LaunchResult | null = null
let home = ''
test.beforeEach(() => { home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t2280-'))) })
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    fs.rmSync(home, { recursive: true, force: true })
})

const env = (): Record<string, string> => ({ CLIMANAGER_HOME: path.join(home, 'clim') })
const config = (): any => JSON.parse(fs.readFileSync(path.join(ctx!.userDataDir, 'config.json'), 'utf8'))
const stored = (id: string): any => config().workspaces.flatMap((w: any) => w.sessions).find((s: any) => s.id === id)
const live = (page: Page): Promise<string> => page.locator('[data-memo-live] > [data-memo-card]').evaluateAll((cards) => cards.map((card) => (card as HTMLElement).dataset.memoCard).join(' '))
const shoot = async (name: string, widths: number[]): Promise<void> => {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    for (const width of widths) {
        await resize(ctx!.app, width, 800)
        await ctx!.page.mouse.move(5, 5)
        await ctx!.page.waitForTimeout(400)
        await ctx!.page.screenshot({ path: path.join(SHOTS, `app-${name}-${width}.png`) })
    }
    await resize(ctx!.app, 1200, 800)
}

test('T2280 typed in a session: dated, first under «Recently edited», and so after a restart', async () => {
    test.setTimeout(120_000)
    for (const name of ['a', 'b']) fs.mkdirSync(path.join(home, name))
    const yesterday = Date.now() - 86_400_000
    ctx = await launchAppWithWorkspaces([
        { id: 'w1', name: 'Shop', path: path.join(home, 'a'), sessions: [
            { id: 's1', name: 'Cart', memo: 'Check the cart on a small screen.\nThen the card box.' },
            { id: 's2', name: 'Refunds', memo: 'Ask about refunds', memoEditedAt: yesterday },
            { id: 's3', name: 'Photos', memo: 'Photos are 4:3' }] },
        { id: 'w2', name: 'Studio', path: path.join(home, 'b'), sessions: [
            { id: 's4', name: 'Mail', memo: 'Too many emails.\nOne a day is enough.' },
            { id: 's5', name: 'Badge', memo: 'Second colour for the sale badge?' }] }
    ], { settings: { showHomeWorkspace: false }, env: env() })
    let page = ctx.page
    await resize(ctx.app, 1200, 800)
    await activateSession(page, 'Mail')
    await page.keyboard.press('Meta+6')
    await expect.poll(() => live(page)).toBe('s1 s2 s3 s4 s5')
    await shoot('sidebar-order', [1200, 700])
    await page.locator('[data-memo-card="s4"] [data-memo-go]').click()

    const before = Date.now()
    await page.locator('[data-session-memo-toggle="s4"]').click()
    await page.locator('[data-session-memo-panel="s4"] textarea').fill('Two emails a day.')
    await expect.poll(() => stored('s4').memoEditedAt).toBeGreaterThanOrEqual(before)
    expect(stored('s1')).not.toHaveProperty('memoEditedAt')

    await page.keyboard.press('Meta+6')
    await page.locator('[data-memos-order]').selectOption('edited')
    await expect.poll(() => live(page)).toBe('s4 s2 s1 s3 s5')
    await shoot('recently-edited', [1200, 700])

    ctx = await relaunch(ctx, env(), 5)
    page = ctx.page
    await resize(ctx.app, 1200, 800)
    await activateSession(page, 'Photos')
    await page.keyboard.press('Meta+6')
    await expect(page.locator('[data-memos-order]')).toHaveValue('edited')
    await expect.poll(() => live(page)).toBe('s4 s2 s1 s3 s5')
    await page.locator('[data-memos-order]').selectOption('viewed')
    await expect.poll(async () => (await live(page)).split(' ').slice(0, 2).join(' '), 'the sessions shown last').toBe('s3 s4')
    await page.locator('[data-memo-card="s2"] [data-memo-go]').click()
    await page.keyboard.press('Meta+w')
    await expect.poll(() => config().closedMemos?.[0]).toMatchObject({ sessionId: 's2', editedAt: yesterday })
})
