import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { activateSession, closeApp, launchAppWithWorkspaces, resizeMainWindow, type LaunchResult } from './helpers'
import { withTwoMacs } from './fixtures/two-macs'

/**
 * T1072 — an open session's memo can be deleted from its card in the Memos tab (report ad465d91), with the trash and the
 * second press a closed one has (T972). With more than one page it is the page on the card that goes. The memo of a
 * session on another Mac goes there too, also when that Mac answers later. `T1072_SHOTS=<dir>`, `T1072_LABEL`;
 * `T1072_BEFORE=1` only takes the picture.
 */

let ctx: LaunchResult | null = null
const dirs: string[] = []
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})
const dir = (): string => {
    dirs.push(fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t1072-')))
    return dirs.at(-1)!
}
const card = (page: Page, id: string) => page.locator(`[data-memo-card="${id}"]`)
const trash = (page: Page, id: string) => card(page, id).locator('[data-memo-delete]')
const pagesOf = (app: LaunchResult, id: string): string[] | null => {
    const config = JSON.parse(fs.readFileSync(path.join(app.userDataDir, 'config.json'), 'utf8'))
    const session = config.workspaces.flatMap((w: any) => w.sessions).find((s: any) => s.id === id)
    return session ? [session.memo ?? '', ...(session.memoPages ?? [])] : null
}
async function shot(page: Page, name: string): Promise<void> {
    if (!process.env.T1072_SHOTS) return
    fs.mkdirSync(process.env.T1072_SHOTS, { recursive: true })
    await page.waitForTimeout(300)
    await page.screenshot({ path: path.join(process.env.T1072_SHOTS, `${process.env.T1072_LABEL ?? 'after'}-${name}.png`) })
}

for (const paper of ['dark', 'yellow'] as const) {
    test(`T1072 the trash on a card asks once more, then the memo is gone (${paper})`, async () => {
        test.setTimeout(120_000)
        ctx = await launchAppWithWorkspaces([{ id: 'ws', name: 'Store', path: dir(), sessions: [
            { id: 's-one', name: 'Checkout', memo: 'finish the cart before the search' },
            { id: 's-pages', name: 'Coupons', memo: 'first page', memoPages: ['second page', 'third page'] },
            { id: 's-other', name: 'Orders', memo: 'ask about the refund' },
            { id: 's-none', name: 'Plain' }
        ] }], { settings: { showHomeWorkspace: false, memoPaper: paper }, env: { CLIMANAGER_HOME: dir() } })
        const { app, page } = ctx
        await resizeMainWindow(app, 1200, 800)
        await activateSession(page, 'Plain')
        await page.keyboard.press('Meta+6')
        await expect(page.locator('[data-memos-total]')).toHaveText('3 memos')
        await card(page, 's-pages').hover()
        await shot(page, `memo-card-${paper === 'dark' ? 'dark' : 'light'}`)
        if (process.env.T1072_BEFORE) return

        // one page: «this memo», and one press alone deletes nothing
        await card(page, 's-one').hover()
        await expect(trash(page, 's-one')).toHaveAttribute('aria-label', 'Delete this memo')
        await trash(page, 's-one').click()
        await expect(trash(page, 's-one')).toHaveAttribute('aria-label', 'Click again to delete this memo')
        await expect(trash(page, 's-one')).toHaveAttribute('data-tone', 'warn')
        await shot(page, `memo-card-asking-${paper === 'dark' ? 'dark' : 'light'}`)
        await expect(trash(page, 's-one'), 'it stops asking by itself').toHaveAttribute('aria-label', 'Delete this memo', { timeout: 5_000 })
        expect(pagesOf(ctx, 's-one')).toEqual(['finish the cart before the search'])
        await trash(page, 's-one').click()
        await trash(page, 's-one').click()
        await expect(card(page, 's-one')).toHaveCount(0)
        await expect.poll(() => pagesOf(ctx!, 's-one')).toEqual([''])
        await expect(page.locator('[data-memos-total]')).toHaveText('2 memos')
        await expect(page.locator('[data-page-tab="app:memos"]'), 'the press does not go to the session').toHaveAttribute('data-active', 'true')
        await expect(page.locator('[data-session-item="s-one"]'), 'the session stays').toHaveCount(1)

        // several: the page on the card, said so; turning in between asks anew
        await card(page, 's-pages').hover()
        await expect(trash(page, 's-pages')).toHaveAttribute('aria-label', 'Delete this page')
        await trash(page, 's-pages').click()
        await card(page, 's-pages').getByLabel('Next page').click()
        await trash(page, 's-pages').click()
        await expect(trash(page, 's-pages')).toHaveAttribute('aria-label', 'Click again to delete this page')
        await expect(card(page, 's-pages').locator('[data-memo-page]')).toHaveText('2 / 3')
        await trash(page, 's-pages').click()
        await expect.poll(() => pagesOf(ctx!, 's-pages')).toEqual(['first page', 'third page'])
        await expect(card(page, 's-pages').locator('[data-memo-text]')).toHaveText('third page')

        // other words come to the card between the two presses: the second one is not for them
        await trash(page, 's-pages').click()
        await page.evaluate(() => window.api.updateSessionMemo('ws', 's-pages', 'first page', ['kept from elsewhere']))
        await app.evaluate(({ BrowserWindow }) => {
            for (const win of BrowserWindow.getAllWindows()) win.webContents.send('control-api-session', { type: 'updated', memoWritten: true, workspaceId: 'ws', sessionId: 's-pages', session: { id: 's-pages', name: 'Coupons', memo: 'first page', memoPages: ['kept from elsewhere'] } })
        })
        await expect(card(page, 's-pages').locator('[data-memo-text]')).toHaveText('kept from elsewhere')
        await trash(page, 's-pages').click()
        await page.waitForTimeout(300)
        expect(pagesOf(ctx, 's-pages')).toEqual(['first page', 'kept from elsewhere'])

        // the memo in the session has what is left
        await trash(page, 's-pages').click()
        await expect.poll(() => pagesOf(ctx!, 's-pages')).toEqual(['first page'])
        await card(page, 's-pages').locator('[data-memo-go]').click()
        await page.locator('[data-session-memo-toggle="s-pages"]').click()
        await expect(page.locator('[data-session-memo-panel="s-pages"] textarea')).toHaveValue('first page')
        expect(pagesOf(ctx, 's-other')).toEqual(['ask about the refund'])
    })
}

test('T1072 a closed memo of several pages says that all of them go', async () => {
    ctx = await launchAppWithWorkspaces([{ id: 'ws', name: 'Store', path: dir(), sessions: [{ id: 's-1', name: 'Plain' }] }], {
        settings: { showHomeWorkspace: false },
        config: { closedMemos: [{ sessionId: 's-old', name: 'Old', folder: 'Store', pages: ['one', 'two'], closedAt: Date.now() - 1000 }] },
        env: { CLIMANAGER_HOME: dir() }
    })
    const { page, userDataDir } = ctx
    await activateSession(page, 'Plain')
    await page.keyboard.press('Meta+6')
    await card(page, 's-old').hover()
    await expect(trash(page, 's-old')).toHaveAttribute('aria-label', 'Delete this memo, all 2 pages')
    await trash(page, 's-old').click()
    await trash(page, 's-old').click()
    await expect(card(page, 's-old')).toHaveCount(0)
    await expect.poll(() => JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8')).closedMemos).toEqual([])
})

test('T1072 the memo of a session on another Mac: deleted there too, now or when that Mac answers', async () => {
    test.setTimeout(240_000)
    await withTwoMacs(undefined, async ({ mini, mac, miniSession: id, root }) => {
        const { page } = mac
        const write = async (text: string): Promise<void> => {
            const box = mini.page.locator(`[data-session-memo-panel="${id}"] textarea`)
            await box.fill(text)
            await expect.poll(() => pagesOf(mini, id)).toEqual([text])
        }
        await mini.page.locator(`[data-session-item="${id}"]`).first().click()
        await mini.page.locator(`[data-session-memo-toggle="${id}"]`).click()
        await write('from the Mini')
        await expect.poll(() => pagesOf(mac, id), { timeout: 20_000 }).toEqual(['from the Mini'])
        await page.keyboard.press('Meta+6')
        const press = async (): Promise<void> => {
            await card(page, id).hover()
            await trash(page, id).click()
            await trash(page, id).click()
            await expect(card(page, id)).toHaveCount(0)
        }
        await expect(card(page, id)).toBeVisible({ timeout: 20_000 })
        await press()
        await expect.poll(() => pagesOf(mini, id), { timeout: 15_000 }).toEqual([''])
        await expect(mini.page.locator(`[data-session-memo-panel="${id}"] textarea`)).toHaveValue('')

        // the Mini does not answer: gone here, still there, and gone there once it answers
        await write('written again')
        await expect(card(page, id)).toBeVisible({ timeout: 20_000 })
        const off = path.join(root, 'fail-hosts')
        fs.writeFileSync(off, 'mini-host\nmini-address\n')
        await press()
        await page.waitForTimeout(3_000)
        expect(pagesOf(mini, id)).toEqual(['written again'])
        fs.rmSync(off)
        await expect.poll(() => pagesOf(mini, id), { timeout: 30_000 }).toEqual([''])
        await expect(card(page, id)).toHaveCount(0)

        // the Mini's person wrote on meanwhile: those words are kept (0029), and the card is back with them
        await write('and once more')
        await expect(card(page, id)).toBeVisible({ timeout: 20_000 })
        fs.writeFileSync(off, 'mini-host\nmini-address\n')
        await press()
        await write('and once more, changed there')
        fs.rmSync(off)
        await expect(card(page, id).locator('[data-memo-text]')).toHaveText('and once more, changed there', { timeout: 30_000 })
        expect(pagesOf(mini, id)).toEqual(['and once more, changed there'])
    })
})
