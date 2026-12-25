import { expect, test } from '@playwright/test'
import path from 'path'
import { withTwoMacs } from './fixtures/two-macs'
import { openLoopTab } from './helpers'

const LOST = 'No answer came back from Mini — it may or may not have been changed there. Look at it before trying again.'

test('T1313 saved on another Mac and its run not answered: it is not said that it did not run', async () => {
    test.setTimeout(180_000)
    await withTwoMacs(undefined, async ({ mac, miniCall, miniHome }) => {
        const { page } = mac
        await openLoopTab(page)
        await page.getByRole('button', { name: 'Autocron', exact: true }).first().click()
        await page.getByTestId('autocron-new').first().click()
        const form = page.getByTestId('autocron-form')
        await expect(form.locator('[data-testid="autocron-mac"] option', { hasText: 'Mini' })).toHaveCount(1, { timeout: 40_000 })
        await form.getByTestId('autocron-mac').selectOption({ label: 'Mini' })
        await form.getByTestId('autocron-name').fill('Digest')
        await form.getByTestId('autocron-schedule').fill('0 8 1 1 *')
        // never a word of this field's list: Electron dies when a datalist opens in a hidden window (docs/found-defects.md)
        await form.getByTestId('autocron-agent').fill(path.join(miniHome, 'claude'))
        await form.getByTestId('autocron-cwd').fill(miniHome)
        await form.getByTestId('autocron-prompt').fill('hello')
        await mac.app.evaluate(({ ipcMain }, message) => {
            ipcMain.removeHandler('shared-cron-act')
            ipcMain.handle('shared-cron-act', () => ({ ok: false, message }))
        }, LOST)
        await form.getByTestId('autocron-save-run').click()
        const detail = page.getByTestId('autocron-owner-detail')
        await expect(detail).toContainText('Digest', { timeout: 40_000 })
        await expect(detail).toContainText('may or may not')
        await expect(detail).not.toContainText('not run')
        await expect(detail).toContainText('Saved.')
        expect((await miniCall('GET', '/v1/crons')).json.crons.map((cron: { name: string }) => cron.name)).toEqual(['Digest'])
    })
})
