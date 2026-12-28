import { expect, test } from '@playwright/test'
import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { closeApp, launchAppWithWorkspaces } from './helpers'

test('T1899 Chat settings survive a Save by the app before message rules', async () => {
    const old = process.env.T1899_OLD_APP
    test.skip(!old, 'T1899_OLD_APP points to a built app before message rules')
    test.setTimeout(50_000)
    const dir = mkdtempSync(join(tmpdir(), 'chat-rule-'))
    let chat: Record<string, unknown> = {}
    try {
        for (const step of ['create', 'legacy', 'read']) {
            const ctx = await launchAppWithWorkspaces([{ name: 'Test', id: 'test', path: dir, sessions: [] }], {
                noTerminals: true,
                appRoot: step === 'legacy' ? old : undefined,
                settings: { chat, showHomeWorkspace: false, showPlayground: false, portMonitorEnabled: false },
                env: { HOME: dir, CLIMANAGER_HOME: join(dir, 'clim'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), CODEX_HOME: join(dir, 'codex'), ZDOTDIR: dir }
            })
            try {
                const { page } = ctx
                page.setDefaultTimeout(5_000)
                await page.keyboard.press('Meta+Comma')
                await page.getByTestId('settings-category-chat').click()
                const visibility = page.getByTestId('chat-setting-visibility')
                if (step === 'create') {
                    await page.getByTestId('chat-setting-notice-hide').click()
                    await visibility.getByRole('button', { name: 'Add rule' }).click()
                    await page.getByLabel('Rule name').fill('Builds')
                    await page.getByLabel('Text (case-sensitive)').fill('[Build]')
                    await page.locator('#chat-rule-match').selectOption('contains')
                    await page.locator('#chat-rule-action').selectOption('dim')
                    await page.getByRole('button', { name: 'Save rule' }).click()
                    await expect(visibility.getByText('Builds', { exact: true })).toBeVisible()
                } else if (step === 'legacy') {
                    await expect(visibility).toHaveCount(0)
                    await page.getByTestId('chat-setting-fold-work').click()
                } else {
                    await expect(page.getByTestId('chat-setting-notice-hide')).toHaveAttribute('aria-checked', 'true')
                    await expect(visibility).toContainText('Dim · Contains [Build]')
                    await visibility.getByRole('button', { name: 'Edit', exact: true }).click()
                    await expect(page.locator('#chat-rule-match')).toHaveValue('contains')
                    await expect(page.locator('#chat-rule-action')).toHaveValue('dim')
                    await page.getByLabel('Rule name').fill('Reports')
                    await page.getByRole('button', { name: 'Save rule' }).click()
                    const enabled = visibility.getByRole('switch', { name: 'Reports' })
                    await enabled.click()
                    await expect(enabled).toHaveAttribute('aria-checked', 'false')
                    await visibility.getByRole('button', { name: 'Delete', exact: true }).click()
                    await visibility.getByRole('button', { name: 'Delete?', exact: true }).click()
                    await expect(enabled).toHaveCount(0)
                }
                await page.getByRole('button', { name: 'Save', exact: true }).click()
                await expect(page.getByTestId('chat-view-settings')).toHaveCount(0)
                chat = JSON.parse(readFileSync(join(ctx.userDataDir, 'config.json'), 'utf8')).settings.chat
                expect(chat.messageVisibility).toMatchObject({ notice: 'hide' })
                if (step === 'legacy') expect(chat.foldWork).toBe(false)
                if (step === 'read') expect(chat.hideRules).toEqual([])
                else expect(chat.hideRules).toMatchObject([{ name: 'Builds', text: '[Build]', action: 'dim', match: 'contains' }])
            } finally {
                await closeApp(ctx)
            }
        }
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
})
