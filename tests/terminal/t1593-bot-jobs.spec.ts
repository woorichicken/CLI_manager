import fs from 'fs'
import { nextRun, parseCron } from '../../src/shared/cron'
import path from 'path'
import { expect, test } from '@playwright/test'
import { launchAppWithWorkspaces, closeApp, resizeMainWindow } from './helpers'

test('bot jobs expand one at a time and open the matching job in Loop', async ({}, info) => {
    const home = info.outputPath('home')
    const root = path.join(home, 'clim')
    for (const name of ['store', 'booking', 'class']) {
        const folder = path.join(root, 'bots', name)
        fs.mkdirSync(folder, { recursive: true })
        fs.writeFileSync(path.join(folder, 'SOUL.md'), `You are ${name}.`)
        fs.writeFileSync(path.join(folder, 'MEMORY.md'), '- 2026-12-20 새 책은 화요일에 들어온다\n- 2026-12-22 환불 문구는 팀장에게 묻는다\n')
    }
    const ctx = await launchAppWithWorkspaces([{ id: 'shop', name: '온라인 서점', path: home, sessions: [{ id: 'lead', name: '서점 팀장' }] }],
        { env: { HOME: home, CLIMANAGER_HOME: root }, settings: { showHomeWorkspace: false, portMonitorEnabled: false } })
    const { page, app } = ctx
    try {
        await page.locator('[data-session-item="lead"]').first().click()
        const schedules = ['37 10-22/2 * * *', '40 2 * * *', '5 9 * * 1-5', '0 8 * * 1'].map(schedule => {
            const parsed = parseCron(schedule)
            if (!parsed.ok) throw new Error(parsed.message)
            return { schedule, nextRunAt: nextRun(parsed.schedule, Date.now()) }
        })
        await app.evaluate(({ ipcMain }, jobs) => {
            const lastMonday = new Date(jobs[3].nextRunAt!)
            lastMonday.setDate(lastMonday.getDate() - 7)
            const lastRun = { at: lastMonday.getTime(), status: 'failed', note: 'The agent did not come up within 60 seconds.', trigger: 'scheduled', cronId: '3', plannedAt: lastMonday.getTime(), id: 'r' }
            const crons = ['서점 정기 점검', '서점 기억 정리', '새 책 소개 올리기', '주간 판매 요약'].map((name, i) => ({
                id: String(i), name, mode: 'bot', bot: 'store', enabled: true, createdBy: 'app',
                ...jobs[i],
                task: i === 1 ? 'tidy' : undefined, prompt: i === 3 ? '지난주 판매를 표 하나로 요약한다.' : name,
                lastRun: i === 3 ? lastRun : null, missed: { policy: 'skip', withinMinutes: 60 }
            }))
            ipcMain.removeHandler('cron-list')
            ipcMain.handle('cron-list', () => ({ success: true, data: { crons, runs: [lastRun] } }))
        }, schedules)
        await page.evaluate(() => window.dispatchEvent(new CustomEvent('climanager:open-app-page-tab', { detail: { id: 'app:bots', title: 'Bots' } })))
        await page.locator('[data-bots-page-row="store"]').click()
        const rows = page.locator('[data-bot-cron-summary]')
        const section = page.locator('[data-bot-section="crons"]')
        await expect(rows).toHaveCount(4)
        await expect(rows.first()).toContainText('Every 2 hours, 10:37–22:37')
        await expect(rows.last()).toContainText('failed')
        for (const width of [1200, 900]) {
            await resizeMainWindow(app, width, 800)
            for (const state of ['bots', 'bots-open']) {
                if (state === 'bots-open') {
                    await rows.first().click()
                    await rows.last().click()
                    await expect(page.locator('[data-bot-cron-note]')).toContainText('60 seconds')
                    await expect(page.locator('[data-bot-cron-run]')).toHaveCount(1)
                } else await expect(page.locator('[data-bot-cron-run]')).toHaveCount(0)
                await section.evaluate(el => el.scrollIntoView({ block: 'start' }))
                expect(await rows.evaluateAll(items => items.every(el => el.scrollWidth <= el.clientWidth))).toBeTruthy()
                if (process.env.LIST_SHOTS) {
                    await page.mouse.move(0, 0)
                    await page.screenshot({ animations: 'disabled', path: path.join(process.env.LIST_SHOTS, `${state}-built-${width}.png`) })
                }
            }
            await rows.last().click()
        }
        await rows.last().click()
        await page.locator('[data-bot-cron-all]').click()
        await expect(page.getByTestId('autocron-detail')).toContainText('주간 판매 요약')
        await expect(page.getByTestId('autocron-runs')).toContainText('60 seconds')
    } finally {
        await closeApp(ctx)
    }
})
