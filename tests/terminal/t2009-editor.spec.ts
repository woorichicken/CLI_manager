import { test, expect } from '@playwright/test'
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chooseSidebarView, launchAppWithWorkspaces, closeApp, resizeMainWindow } from './helpers'

test('T2009 an editor that cannot open the workspace tells the person where to check', async () => {
    const ctx = await launchAppWithWorkspaces([{ id: 'project', name: 'Project', sessions: [{ id: 's', name: 'Shell' }] }], {
        settings: { defaultEditor: 'custom', customEditorPath: '' }
    })
    try {
        const { page } = ctx
        await chooseSidebarView(page, 'folders')
        await page.getByTitle('Open in editor', { exact: true }).first().click()
        const notice = page.getByTestId('draft-handoff-notice')
        if (process.env.BUG_SHOTS) {
            for (const width of [1280, 900]) {
                await resizeMainWindow(ctx.app, width, 800)
                await page.waitForTimeout(350)
                await page.screenshot({ path: join(process.env.BUG_SHOTS, 'editor-' + width + '.png') })
            }
        }
        await expect(notice).toContainText('Check the editor in Settings', { timeout: 2000 })
    } finally {
        await closeApp(ctx)
    }
})

test('T2009 a file removed after search needs no change to editor settings', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'editor-'))
    const file = join(folder, 'vanished.txt')
    writeFileSync(file, 'temporary')
    const ctx = await launchAppWithWorkspaces([{ id: 'project', name: 'Project', path: folder, sessions: [{ id: 's', name: 'Shell' }] }], {
        settings: { defaultEditor: 'custom', customEditorPath: '' }
    })
    try {
        const { page } = ctx
        await page.locator('[data-session-item="s"]').first().click()
        await page.keyboard.press('ControlOrMeta+p')
        await page.getByPlaceholder('Search files...').fill('vanished')
        await page.getByText('vanished.txt', { exact: true }).first().waitFor({ timeout: 4000 })
        unlinkSync(file)
        await page.keyboard.press('Enter')
        const notice = page.getByTestId('draft-handoff-notice')
        await expect(notice).toBeVisible({ timeout: 2000 })
        if (process.env.BUG_SHOTS) {
            for (const width of [1280, 900]) {
                await resizeMainWindow(ctx.app, width, 800)
                await page.waitForTimeout(350)
                await page.screenshot({ path: join(process.env.BUG_SHOTS, 'missing-file-' + width + '.png') })
            }
        }
        await expect(notice).toHaveText(/File not found/, { timeout: 1000 })
        await expect(notice).not.toContainText('Settings')
    } finally {
        await closeApp(ctx)
        rmSync(folder, { recursive: true, force: true })
    }
})
