import { test, expect } from '@playwright/test'
import { chooseSidebarView, closeApp, launchAppWithSessions, type LaunchResult } from './helpers'

const sessions = Array.from({ length: 9 }, (_, i) => ({ id: `item-${i}`, name: `Review ${i}`, host: 'Studio', mac: 'studio-key' }))

async function publish(view: LaunchResult, rows: typeof sessions | null) {
    await view.app.evaluate(({ ipcMain, BrowserWindow }, rows) => {
        ipcMain.removeHandler('closed-here-list')
        ipcMain.handle('closed-here-list', () => rows ?? Promise.reject(new Error('List temporarily unavailable')))
        for (const win of BrowserWindow.getAllWindows()) win.webContents.send('closed-here-changed', null)
    }, rows)
}

test('T2301 Threads keeps Show and the search cursor across smaller, empty and failed reads', async () => {
    const view = await launchAppWithSessions([{ id: 'local', name: 'Workshop' }])
    const { page } = view
    try {
        await chooseSidebarView(page, 'list')
        await publish(view, sessions)
        await page.getByTestId('sidebar-closed-here-toggle').click()
        await page.getByTestId('all-sessions-threads').click()
        const rows = page.locator('[data-closed-here]')
        await expect(rows).toHaveCount(9)
        const field = page.getByLabel('Find session or Mac')
        await field.click()
        await publish(view, sessions.slice(1))
        await expect(rows).toHaveCount(8)
        await expect(field).toBeFocused()
        const query = sessions[0].name
        await field.fill(query)
        await field.press('ArrowLeft')
        for (const empty of [[], null]) {
            await publish(view, empty)
            await expect(page.getByText('0 removed here', { exact: false })).toBeVisible()
            await publish(view, sessions)
            await expect(rows).toHaveCount(1)
            await expect(field).toBeFocused()
            await expect(field).toHaveValue(query)
            expect(await field.evaluate((input: HTMLInputElement) => input.selectionStart)).toBe(query.length - 1)
        }
    } finally {
        await closeApp(view)
    }
})
