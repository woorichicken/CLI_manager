import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow } from './helpers'

test('T1610 an API read does not hide an unconfirmed notice after restart', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'notice-check-'))
    const now = Date.now()
    const notice = {
        id: '00000000-0000-4000-8000-000000001610', client: 'app', target: { sessionIds: ['worker', 'stuck'] },
        text: 'Use the shared test queue.', until: null, createdAt: now, updatedAt: now, macs: 'this',
        sessions: { worker: { leftAt: now, unconfirmed: true, readAt: now + 10 }, stuck: { leftAt: now } }
    }
    const result = await launchAppWithWorkspaces(
        [{ id: 'w', name: 'Notice QA', path: home, sessions: [{ id: 'worker', name: 'Test worker' }, { id: 'stuck', name: 'Second worker' }] }],
        { config: { notices: [notice] }, env: { CLIMANAGER_HOME: path.join(home, 'clim') } }
    )
    try {
        const { app, page } = result
        await resizeMainWindow(app, 1280, 800)
        await page.locator('[data-notices-button]').click()
        const row = page.locator('[data-notice-session="worker"]')
        await expect(row).toBeVisible()
        if (process.env.T1610_SHOTS) {
            await page.waitForTimeout(400)
            await page.screenshot({ path: path.join(process.env.T1610_SHOTS, 'notice-' + (process.env.T1610_LABEL ?? 'after') + '.png') })
        }
        await expect(row).toHaveAttribute('data-state', 'unknown')
        await expect(page.locator('[data-notice]')).toContainText(/0(?: of |\/)2 sent · 1 read/)
        const stuck = page.locator('[data-notice-session="stuck"]')
        await expect(stuck).toHaveAttribute('data-state', 'left')
        await expect(stuck.locator('[data-notice-session-state]')).toContainText('Left in input box')
        await expect(row.locator('[data-notice-session-state]')).toContainText('Submission unconfirmed · Check input box')
    } finally {
        await closeApp(result)
        fs.rmSync(home, { recursive: true, force: true })
    }
})
