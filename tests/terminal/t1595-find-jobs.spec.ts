import { expect, test } from '@playwright/test'
import fs from 'fs'
import { nextRun, parseCron } from '../../src/shared/cron'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow } from './helpers'

test('job search works with the Mac filter, keeps the detail and clears before closing a drawer', async ({}, info) => {
    const home = info.outputPath('home')
    fs.mkdirSync(home, { recursive: true })
    const ctx = await launchAppWithWorkspaces([{ id: 'shop', name: '온라인 서점', path: home, sessions: [{ id: 'team', name: '서점 팀장' }] }],
        { env: { HOME: home, CLIMANAGER_HOME: home }, settings: { showHomeWorkspace: false, portMonitorEnabled: false } })
    const { app, page } = ctx
    try {
        await page.locator('[data-session-item="team"]').first().click()
        const schedule = '20 6 * * *'
        const parsed = parseCron(schedule)
        if (!parsed.ok) throw new Error(parsed.message)
        const nextRunAt = nextRun(parsed.schedule, Date.now())!
        await app.evaluate(({ ipcMain }, timing) => {
            const previous = (days: number) => {
                const date = new Date(timing.nextRunAt)
                return date.setDate(date.getDate() - days)
            }
            const mac = { id: 'studio', name: 'Studio Mac', hostIds: ['host'], direct: true, reachable: true, older: false, asOf: null }
            const runs = Array.from({ length: 9 }, (_, i) => ({
                id: String(i), cronId: '0', plannedAt: previous(i + 1), at: previous(i + 1), trigger: 'scheduled', status: 'started', missedCount: 0
            }))
            const crons = ['재고 숫자 맞추기', '재고 부족 알림', '환불', '책 소개', '기억 정리', '백업', '주간 회의', '달력', '결제', '리뷰'].map((name, i) => ({
                name, id: String(i), prompt: i === 2 ? 'Send Mail' : name + ' 을 시작한다.', enabled: i !== 1, mode: 'new', agent: 'claude',
                cwd: '/tmp', createdBy: 'app', missed: { policy: 'skip', withinMinutes: 60 }, ...timing,
                lastRun: i === 0 ? runs[0] : i === 2 ? { ...runs[0], status: 'missed' } : null
            }))
            const items = ['재고 사진 정리', '그림', '게시글', '뉴스'].map((name, i) => ({
                owner: mac.id, item: { kind: 'cron', id: String(i), name, enabled: true, mode: 'bot', runs: 'store', prompt: 'Check shelves', nextRunAt: timing.nextRunAt - 80 * 60000, lastRun: runs[0] }
            }))
            ipcMain.removeHandler('cron-list')
            ipcMain.handle('cron-list', () => ({ success: true, data: { crons, runs } }))
            ipcMain.removeHandler('shared-work-get')
            ipcMain.handle('shared-work-get', (_, kind) => ({ macs: [mac], items: kind === 'cron' ? items : [] }))
        }, { schedule, nextRunAt })
        await page.locator('[data-loop-button]').first().click()
        await page.getByTestId('loop-tab-autocron').click()
        const find = page.getByRole('textbox', { name: 'Find jobs' })
        const field = find.locator('..') // The border also encloses the count and the clear button.
        const mac = page.getByTestId('autocron-mac-filter')
        const here = page.getByTestId('autocron-item')
        const there = page.getByTestId('autocron-owner-item')
        await expect(here).toHaveCount(10)
        await expect(there).toHaveCount(4)
        await expect(here.nth(2)).toContainText('missed')
        await here.first().click()
        await page.keyboard.press('Meta+f')
        await expect(find).toBeFocused()
        for (const width of [1200, 900]) {
            await resizeMainWindow(app, width, 800)
            await find.fill('재고')
            await expect(here).toHaveCount(2)
            await expect(there).toHaveCount(1)
            await expect(here.first()).not.toContainText('ran')
            await expect(page.getByText('3 / 14', { exact: true })).toBeVisible()
            await expect.poll(async () => (await mac.boundingBox())!.y - (await find.boundingBox())!.y > 10).toBe(width === 900)
            const search = (await field.boundingBox())!
            const filter = (await mac.boundingBox())!
            expect.soft(search.height).toBe(filter.height)
            if (width === 900) expect.soft(search.x + search.width).toBe(filter.x + filter.width)
            else expect.soft(search.width).toBe(152)
            if (process.env.LIST_SHOTS) await page.screenshot({ path: path.join(process.env.LIST_SHOTS, `jobs-built-${width}.png`) })
        }
        await find.fill('재고'.normalize('NFD') + ' STORE shelves studio')
        await expect(there).toHaveCount(1)
        await mac.selectOption('this')
        await expect(page.getByText(/No job matches/)).toBeVisible()
        await expect(page.getByTestId('autocron-detail')).toContainText('재고 숫자')
        await find.fill('MAIL')
        await expect(here).toHaveCount(1)
        await page.getByRole('button', { name: 'Clear search' }).click()
        await expect(here).toHaveCount(10)
        await mac.selectOption('')
        await resizeMainWindow(app, 640, 800)
        await expect(page.locator('[data-autocron-list-toggle]')).toBeVisible()
        await page.keyboard.press('Meta+f')
        await expect(find).toBeFocused()
        await find.fill('studio')
        await expect(there).toHaveCount(4)
        await find.press('Escape')
        await expect(find).toHaveValue('')
        await find.press('Escape')
        await expect(find).not.toBeVisible()
        await expect(page.getByTestId('autocron-detail')).toBeVisible()

        await resizeMainWindow(app, 1200, 800)
        await expect(mac).toBeVisible()
        await app.evaluate(({ ipcMain, BrowserWindow }) => {
            ipcMain.removeHandler('shared-work-get')
            ipcMain.handle('shared-work-get', () => ({ macs: [], items: [] }))
            BrowserWindow.getAllWindows()[0].webContents.send('shared-work-changed')
        })
        await expect(mac).toHaveCount(0)
        const add = page.getByTestId('autocron-new')
        const search = (await field.boundingBox())!
        const button = (await add.boundingBox())!
        expect.soft(search.x + search.width).toBe(button.x + button.width)
        await add.click()
        const folder = page.getByRole('button', { name: 'Choose folder' })
        await expect(folder).toBeVisible()
        expect.soft((await folder.boundingBox())!.height).toBe((await page.getByTestId('autocron-cwd').boundingBox())!.height)
    } finally {
        await closeApp(ctx)
    }
})
