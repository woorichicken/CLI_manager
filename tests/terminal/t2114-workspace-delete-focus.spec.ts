import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import { closeApp, launchAppWithWorkspaces, waitForBufferText } from './helpers'

test('T2114 workspace delete starts on Cancel and keeps Tab inside the confirmation', async ({}, info) => {
    const workspace = info.outputPath('workspace')
    fs.mkdirSync(workspace, { recursive: true })
    const ctx = await launchAppWithWorkspaces([{ id: 'w', name: 'Review project', path: workspace, sessions: [] }], {
        noTerminals: true,
        settings: { showHomeWorkspace: false, portFilter: { enabled: true, minPort: 65535, maxPort: 65535 } }
    })
    try {
        const { page } = ctx
        const trigger = page.getByRole('button', { name: 'Delete Workspace', exact: true })
        const heading = page.getByRole('heading', { name: 'Delete Workspace', exact: true })
        const cancel = page.getByRole('button', { name: 'Cancel', exact: true })
        const remove = page.getByRole('button', { name: 'Delete', exact: true })
        await trigger.click()
        await expect(heading).toBeVisible()
        await expect.soft(cancel, 'initial focus').toBeFocused({ timeout: 1200 })
        await page.keyboard.press('Tab')
        await expect.soft(remove, 'first Tab').toBeFocused({ timeout: 1200 })
        await page.keyboard.press('Tab')
        await expect.soft(cancel, 'forward wrap').toBeFocused({ timeout: 1200 })
        await page.keyboard.press('Shift+Tab')
        await expect.soft(remove, 'reverse wrap').toBeFocused({ timeout: 1200 })
        await page.keyboard.press('Shift+Tab')
        await expect.soft(cancel, 'reverse from Delete').toBeFocused({ timeout: 1200 })
        await page.keyboard.press('Escape')
        await expect(heading).toBeHidden({ timeout: 1200 })
        await expect(trigger).not.toBeFocused()
        await page.keyboard.press('Space')
        await expect(heading).toBeHidden()
        await expect(page.getByText('Review project', { exact: true })).toBeVisible()
        await trigger.click()
        await expect(cancel).toBeFocused()
        await page.keyboard.press('Enter')
        await expect(heading).toBeHidden()
        expect(ctx.pageErrors).toEqual([])
    } finally {
        await closeApp(ctx)
    }
})

test('T2114 Settings opened over the confirmation cancels it and has the keyboard', async ({}, info) => {
    const workspace = info.outputPath('workspace')
    fs.mkdirSync(workspace, { recursive: true })
    const ctx = await launchAppWithWorkspaces([{ id: 'w', name: 'Review project', path: workspace, sessions: [] }], {
        noTerminals: true,
        settings: { showHomeWorkspace: false, portFilter: { enabled: true, minPort: 65535, maxPort: 65535 } }
    })
    try {
        const { page } = ctx
        const trigger = page.getByRole('button', { name: 'Delete Workspace', exact: true })
        const heading = page.getByRole('heading', { name: 'Delete Workspace', exact: true })
        const settings = page.getByRole('dialog', { name: 'Settings' })
        for (const keys of [['Shift+Tab', 'Enter'], ['Shift+Tab', 'Shift+Tab', 'Enter'], ['Escape']]) {
            await trigger.click()
            await expect(heading).toBeVisible()
            await page.keyboard.press('Meta+,')
            await expect(settings.getByTestId('settings-search')).toBeFocused()
            await expect(heading).toBeHidden()
            for (const key of keys) await page.keyboard.press(key)
            expect(await page.evaluate(async () => (await window.api.getWorkspaces()).map(row => row.id))).toContain('w')
            if (await settings.isVisible()) {
                await settings.getByTestId('settings-search').focus()
                await page.keyboard.press('Escape')
            }
            await expect(settings).toBeHidden()
        }
    } finally {
        await closeApp(ctx)
    }
})

test('T2114 a held Enter on Cancel does not run the line waiting in the terminal, and Esc leaves the terminal the person went back to', async ({}, info) => {
    const workspace = info.outputPath('workspace')
    fs.mkdirSync(workspace, { recursive: true })
    const ran = info.outputPath('ran.txt')
    const ctx = await launchAppWithWorkspaces([{ id: 'w', name: 'Review project', path: workspace, sessions: [{ id: 'shell', name: 'Shell' }] }], {
        settings: { showHomeWorkspace: false, portFilter: { enabled: true, minPort: 65535, maxPort: 65535 } }
    })
    try {
        const { page } = ctx
        await page.getByText('Shell', { exact: true }).first().click()
        const terminal = page.locator('[data-session-id="shell"] .xterm-helper-textarea').first()
        await expect(terminal).toBeFocused()
        await page.keyboard.type(`printf ran > ${JSON.stringify(ran)}`)
        await waitForBufferText(page, 'shell', 'printf ran', 10_000)
        const trigger = page.getByRole('button', { name: 'Delete Workspace', exact: true })
        const cancel = page.getByRole('button', { name: 'Cancel', exact: true })
        await trigger.click()
        await expect(cancel).toBeFocused()
        await page.keyboard.down('Enter')
        await expect(cancel).toBeHidden()
        await page.waitForTimeout(400)
        await page.keyboard.down('Enter')
        await page.keyboard.up('Enter')
        await page.waitForTimeout(400)
        expect(fs.existsSync(ran)).toBe(false)
        await trigger.click()
        await expect(cancel).toBeFocused()
        await page.keyboard.press('Meta+Shift+I')
        await expect(terminal).toBeFocused()
        await page.keyboard.press('Escape')
        await expect(terminal).toBeFocused()
        await expect(cancel).toBeVisible()
    } finally {
        await closeApp(ctx)
    }
})
