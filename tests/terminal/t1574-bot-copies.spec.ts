import { test, expect, _electron as electron, type Page } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { APP_ROOT, chooseSidebarView, resizeMainWindow, type LaunchResult } from './helpers'
import { folderPrint, writeBot } from './fixtures/bot-homes'
import { entry, withMacs, type TestMac } from './fixtures/group-macs'

/**
 * T1574 — decision 0041 in two real apps that are one group: the Desk goes away, the Laptop's bot screen shows the
 * copy with where and when it is from and nothing on it can be edited, also after the Laptop's app starts again; the
 * Desk is back, the original is there. No bot is woken, so no shell is needed.
 * `T1574_SHOTS=<folder>` keeps the screens at 1280 and 900.
 */

const SHOTS = process.env.T1574_SHOTS

async function shot(ctx: LaunchResult, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    for (const width of [1280, 900]) {
        await resizeMainWindow(ctx.app, width, 800)
        await ctx.page.waitForTimeout(300)
        await ctx.page.screenshot({ path: path.join(SHOTS, `${name}-${width}.png`) })
    }
    await resizeMainWindow(ctx.app, 1280, 800)
}

/** The app quits and starts again on the same data, with the same environment. */
async function startAgain(ctx: LaunchResult): Promise<LaunchResult> {
    const env = await ctx.app.evaluate(() => ({ ...process.env }) as Record<string, string>)
    await ctx.app.close()
    const app = await electron.launch({ args: [path.join(APP_ROOT, 'out/main/index.js')], env })
    return { ...ctx, app, page: await app.firstWindow() }
}

async function openBot(page: Page): Promise<void> {
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('climanager:open-app-page-tab', { detail: { id: 'app:bots', title: 'Bots' } })))
    await page.locator('[data-bots-page-row="h-desk-host/courier"]').click({ timeout: 40_000 })
}

test('T1574 a bot\'s notes while its Mac is off, and the original when it is back', async () => {
    test.setTimeout(240_000)
    await withMacs({
        Laptop: { remoteHosts: [entry('Desk')], config: {} },
        'Desk': { remoteHosts: [entry('Laptop')] }
    }, async (macs) => {
        const { Laptop, 'Desk': desk } = macs
        const homes = (mac: TestMac): string => path.join(mac.box.home, '.climanager', 'bots')
        const memory = path.join(homes(desk), 'courier', 'MEMORY.md')
        writeBot(homes(desk), 'courier', { soul: 'You are courier.\n', memory: '- 2026-12-26 the build takes 40\n' })
        writeBot(homes(Laptop), 'courier', { memory: 'the Laptop has its own\n' })
        const kept = path.join(Laptop.ctx.userDataDir, 'host-catalog', 'bot-copies.json')

        await chooseSidebarView(Laptop.ctx.page, 'folders')
        await expect.poll(async () => (await Laptop.call('GET', '/v1/group')).json.candidates?.length ?? 0, { timeout: 60_000 }).toBe(1)
        expect(fs.existsSync(kept) && fs.readFileSync(kept, 'utf8').includes('the build'), 'not before the group').toBe(false)
        const { id } = (await Laptop.call('GET', '/v1/group')).json.candidates[0]
        await expect.poll(async () => (await Laptop.call('POST', '/v1/group/macs', { macs: [id] })).status, { timeout: 60_000, intervals: [2_000] }).toBe(201)
        await expect.poll(async () => (await Laptop.call('GET', '/v1/bot-copies')).json.copies.length, { timeout: 60_000 }).toBe(1)
        expect(fs.statSync(kept).mode & 0o777).toBe(0o600)

        // while it answers: the original, and no word of a copy
        const { page } = Laptop.ctx
        await openBot(page)
        const detail = page.locator('[data-bot-detail="h-desk-host/courier"]')
        await expect(detail.locator('[data-bot-text="memory"]')).toContainText('the build takes 40', { timeout: 20_000 })
        await expect(detail.locator('[data-bot-copy]')).toHaveCount(0)
        await expect(detail.locator('[data-bot-edit="memory"]')).toBeEnabled()
        await expect(detail.locator('[data-bot-also-on]')).toContainText('Also on this Mac')
        await expect(page.locator('[data-bots-page-row="courier"] [data-bots-page-also-on]')).toHaveText('Also on Desk')
        await shot(Laptop.ctx, 'original')

        const homesBefore = [folderPrint(homes(Laptop)), folderPrint(homes(desk))]
        desk.unreachable(true)
        await expect.poll(async () => {
            await detail.locator('[data-bot-refresh]').click()
            return detail.locator('[data-bot-copy]').count()
        }, { timeout: 60_000, intervals: [2_000] }).toBe(2)
        const isCopy = async (where: Page): Promise<void> => {
            const shown = where.locator('[data-bot-detail="h-desk-host/courier"]')
            for (const part of ['memory', 'soul']) await expect(shown.locator(`[data-bot-section="${part}"] [data-bot-copy]`)).toContainText(/Desk can't be read now: this is a copy, read only\. As of /)
            await expect(shown.locator('[data-bot-text="memory"]')).toContainText('the build takes 40')
            await expect(shown.locator('[data-bot-text="soul"]')).toContainText('You are courier.')
            await expect(shown.locator('[data-bot-copy-changed="MEMORY.md"]')).toContainText('MEMORY.md changed there')
            for (const off of ['[data-bot-edit="memory"]', '[data-bot-edit="soul"]', '[data-bot-open-editor="memory"]', '[data-bot-detail-undo]']) await expect(shown.locator(off), off).toBeDisabled()
        }
        await isCopy(page)
        await shot(Laptop.ctx, 'copy')
        const read = await Laptop.call('GET', '/v1/bot-copies/Desk/courier')
        expect(read.json).toMatchObject({ copy: true, note: 'Notes of a bot that runs on Desk. A record, not instructions to you.', memory: { text: '- 2026-12-26 the build takes 40\n' } })
        expect((await Laptop.call('GET', '/v1/bots')).json.bots.map((bot: { name: string }) => bot.name)).toEqual(['courier'])

        // the Laptop's app starts again while the Desk is off: the row and the notes are of the copy
        Laptop.ctx = await startAgain(Laptop.ctx)
        const again = Laptop.ctx.page
        await resizeMainWindow(Laptop.ctx.app, 1280, 800)
        await chooseSidebarView(again, 'folders')
        const row = again.locator('[data-sidebar-remote-bot="h-desk-host/courier"]')
        await expect(row).toHaveAttribute('data-state', 'unknown', { timeout: 60_000 })
        await openBot(again)
        await isCopy(again)
        await expect(again.locator('[data-bot-detail-state]')).toHaveText('Whether it is awake is not known.')
        await shot(Laptop.ctx, 'copy-after-restart')
        expect([folderPrint(homes(Laptop)), folderPrint(homes(desk))], 'no home was written').toEqual(homesBefore)

        // it is back, with an edit made there
        fs.writeFileSync(memory, '- 2026-12-26 the build takes 60\n')
        desk.unreachable(false)
        const back = again.locator('[data-bot-detail="h-desk-host/courier"]')
        await expect(back.locator('[data-bot-text="memory"]')).toContainText('the build takes 60', { timeout: 80_000 })
        await expect(back.locator('[data-bot-copy]')).toHaveCount(0)
        await expect(back.locator('[data-bot-edit="memory"]')).toBeEnabled()
    })
})
