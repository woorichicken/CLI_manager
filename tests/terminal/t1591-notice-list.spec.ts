import fs from 'fs'
import { expect, test } from '@playwright/test'
import path from 'path'
import { launchAppWithWorkspaces, closeApp } from './helpers'

test('Notices shows one whole message beside its list and keeps drafts across picks', async ({}, info) => {
    const home = info.outputPath('home')
    fs.mkdirSync(path.join(home, 'orders'), { recursive: true })
    const ctx = await launchAppWithWorkspaces([
        { id: 'books', name: '온라인 서점', path: home, sessions: [{ id: 'team', name: '서점 팀장' }, { id: 'pay', name: '결제 화면' }] },
        { id: 'orders', name: '예약 앱', path: path.join(home, 'orders'), sessions: [{ id: 'sms', name: '알림 문자' }] }
    ], { env: { HOME: home, CLIMANAGER_HOME: path.join(home, 'clim') }, settings: { showHomeWorkspace: false, portMonitorEnabled: false } })
    const { app, page } = ctx
    try {
        await page.locator('[data-session-item="team"]').first().click()
        const texts = [
            '이번 주에는 결제 화면을 배포하지 마세요. 카드사 점검이 끝날 때까지입니다. 고친 것은 가지에 그대로 두고, 급한 수정이 생기면 서점 팀장에게 먼저 알려 주세요. 이미 배포 중인 것을 보면 멈추지 말고 팀장과 사람에게 알려 주세요. 점검이 끝나면 이 공지를 끝냅니다.',
            '새 작업 세션은 Studio Mac 과 MacBook 어디서나 열어도 됩니다.\r\n\n  새 세션 창에서 맥을 고릅니다.',
            '금요일까지 새 책 사진은 4:3 으로 올려 주세요.\n사진의 가장자리를 확인하세요.',
            '새 작업 세션은 MacBook 에서만 엽니다.',
            '어제 하루 동안 환불 메일을 보내지 마세요.'
        ]
        await app.evaluate(({ ipcMain }, words) => {
            const hour = 3600000
            const now = Date.now()
            const names = ['서점 팀장', '예약 앱 팀장', '결제 화면', '알림 문자', '상품 목록', '강의 팀장', '달력 화면']
            const notes = words.map((text, index) => ({
                id: String(index), text, target: { all: true }, targetLabel: 'role lead · role talk', macs: [], client: 'app',
                createdAt: now - [1, 3, 26, 30, 40][index] * hour, until: [null, null, '2026-12-31', null, '2026-12-25'][index],
                status: index < 3 ? 'active' : index === 3 ? 'released' : 'expired', releasedAt: index === 3 ? now - hour : null,
                sessions: names.slice(0, index ? 3 : 7).map((name, i) => ({
                    sessionId: String(i), name, workspaceName: i % 2 ? '예약 앱' : '온라인 서점', at: now - hour,
                    state: i === 6 || (index >= 3 && i === 2) ? 'pending' : i < 2 ? 'read' : 'sent', reason: i === 6 ? 'working' : undefined
                }))
            }))
            ipcMain.removeHandler('get-notices')
            ipcMain.handle('get-notices', () => notes)
            ipcMain.removeHandler('remove-notice')
            ipcMain.handle('remove-notice', (_event, id) => {
                notes.splice(notes.findIndex(n => n.id === id), 1)
                return { ok: true }
            })
        }, texts)
        await page.locator('[data-notices-button]').first().click()
        const rows = page.locator('[data-notice-row]')
        await expect(rows).toHaveCount(texts.length)
        await expect(rows.first()).toContainText('1 not delivered')
        await expect(page.locator('[data-notice-session]').first()).toHaveAttribute('data-state', 'pending')
        for (const index of [3, 4]) {
            await expect(rows.nth(index)).not.toContainText('not delivered')
            await expect(rows.nth(index)).toContainText('1d')
        }
        const pick = (i: number) => page.locator(`[data-notice-row="${i}"]`).click()
        const resize = (width: number) => app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setSize(w, 800), width)
        for (const width of [1200, 900]) {
            await resize(width)
            await expect(page.locator('[data-notice-list]')).toHaveCSS('width', width === 1200 ? '280px' : '200px')
            if (process.env.LIST_SHOTS) await page.screenshot({ path: path.join(process.env.LIST_SHOTS, `notices-built-${width}.png`) })
            await pick(1)
            await expect(page.locator('[data-notice]')).toHaveCount(1)
            expect(await page.locator('[data-notice-title]').textContent()).toBe(texts[1].split('\r\n')[0])
            expect(await page.locator('[data-notice-body]').textContent()).toBe('\n  새 세션 창에서 맥을 고릅니다.')
            await pick(0)
        }
        await page.locator('[data-notice-new]').click()
        await page.locator('[data-notice-text]').fill('New draft')
        await pick(1)
        await page.locator('[data-notice-edit]').click()
        await page.locator('[data-notice-editing] textarea').fill('Edited draft')
        await pick(2)
        await page.locator('[data-notice-release-open]').click()
        await page.locator('[data-notice-release-text]').fill('Released draft')
        await page.locator('[data-notice-new]').click()
        await expect(page.locator('[data-notice-text]:visible')).toHaveValue('New draft')
        await pick(1)
        await expect(page.locator('[data-notice-text]:visible')).toHaveValue('Edited draft')
        await pick(2)
        await expect(page.locator('[data-notice-release-text]:visible')).toHaveValue('Released draft')
        await resize(640)
        await page.locator('[data-notice-list-toggle]').click()
        await pick(3)
        await page.locator('[data-notice-delete]:visible').dblclick()
        await expect(page.locator('[data-notice="4"]')).toBeVisible()
    } finally {
        await closeApp(ctx)
    }
})
