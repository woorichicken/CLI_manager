import fs from 'fs'
import path from 'path'
import { expect, test } from '@playwright/test'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow } from './helpers'

test('copy a complete loop name, host or folder from the selected loop', async ({}, info) => {
    const home = info.outputPath('home')
    fs.mkdirSync(home, { recursive: true })
    const ctx = await launchAppWithWorkspaces([{ id: 'shop', name: '온라인 서점', path: home, sessions: [{ id: 'team', name: '서점 팀장' }] }],
        { env: { HOME: home, CLIMANAGER_HOME: home }, settings: { showHomeWorkspace: false, portMonitorEnabled: false } })
    const { app, page } = ctx
    const values = { 'loop name': 'studio@studio-kim-ui-Macmini.local', 'Mac name': 'studio-kim-ui-Macmini', folder: '~/shop/stock-watch' }
    try {
        await page.locator('[data-session-item="team"]').first().click()
        await app.evaluate(({ ipcMain }, data) => {
            const mac = { id: 'mini', name: data['Mac name'], hostIds: ['test'], direct: true, reachable: true, older: false, asOf: null }
            const item = { kind: 'loop', id: 'l1', name: data['loop name'], folder: data.folder, running: false, loopCount: 148, lastLoopAt: Date.now() - 23 * 86400000 }
            ipcMain.once('test-folder-missing', () => { item.folder = '—' })
            ipcMain.removeHandler('shared-work-get')
            ipcMain.handle('shared-work-get', (_, kind) => ({ macs: [mac], items: kind === 'loop' ? [{ owner: mac.id, item }] : [] }))
        }, values)
        await page.evaluate(() => {
            Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: async (text: string) => { document.body.dataset.copied = text } })
        })
        await page.locator('[data-loop-button]').first().click()
        await page.getByTestId('loop-owner-item').click()
        const detail = page.getByTestId('loop-owner-detail')
        const copy = (label: string) => detail.getByRole('button', { name: 'Copy ' + label })
        for (const width of [1200, 900]) {
            await resizeMainWindow(app, width, 800)
            await expect(page.locator('[data-loop-layout]')).toHaveAttribute('data-loop-layout', width === 1200 ? 'wide' : 'compact')
            if (width === 900) expect(await detail.locator('h2').evaluate(h => h.scrollWidth > h.clientWidth)).toBeTruthy()
            const lines = await detail.locator('dl').evaluate(dl => Array.from(dl.querySelectorAll('dt'), label => {
                const value = label.nextElementSibling!
                const top = value.querySelector('span > span')?.getBoundingClientRect().top ?? value.getBoundingClientRect().top
                return [label.getBoundingClientRect().top, top]
            }))
            expect(lines).toHaveLength(5)
            lines.forEach(([label, value], i) => {
                expect(label - lines[0][0]).toBe(22 * i)
                expect(value).toBe(label)
            })
            expect((await copy('folder').boundingBox())!.height).toBe(28)
            await copy('loop name').press('Enter')
            await expect(detail.getByText('Copied')).toBeVisible()
            await expect(page.locator('body')).toHaveAttribute('data-copied', values['loop name'])
            if (process.env.LIST_SHOTS) await page.screenshot({ path: path.join(process.env.LIST_SHOTS, `loop-built-${width}.png`) })
        }
        for (const field of ['Mac name', 'folder'] as const) {
            await copy(field).click()
            await expect(page.locator('body')).toHaveAttribute('data-copied', values[field])
        }
        await page.evaluate(() => Object.defineProperty(navigator.clipboard, 'writeText', { value: async () => { throw new Error('unavailable') } }))
        await copy('folder').click()
        await expect(detail.getByText('Could not copy')).toBeVisible()
        await app.evaluate(({ ipcMain, BrowserWindow }) => {
            ipcMain.emit('test-folder-missing')
            BrowserWindow.getAllWindows()[0].webContents.send('shared-work-changed')
        })
        await expect(copy('folder')).toHaveCount(0)
        await expect(detail.getByText('—', { exact: true })).toBeVisible()
    } finally {
        await closeApp(ctx)
    }
})
