import { test, expect } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { withTwoMacs } from './fixtures/two-macs'
import { termText } from './helpers'

/** T2148 — Two real apps: what is typed on the MacBook while the Mini is frozen does not run on the Mini once it wakes, and typing works again. */

test('T2148 keys typed while the other Mac is frozen do not run when it wakes', async () => {
    test.setTimeout(240_000)
    await withTwoMacs(undefined, async ({ mini, mac, miniCall, macCall, miniHome, daemonPid }) => {
        const opened = await miniCall('POST', '/v1/sessions', { workspaceId: 'ws-mini', name: 'Plain shell' })
        const id = opened.json.session.id as string
        const { page } = mac
        const row = page.locator(`[data-session-item="${id}"]`).first()
        await expect(row).toBeVisible({ timeout: 30_000 })
        await row.click()
        const terminal = page.locator(`[data-session-id="${id}"] .xterm-helper-textarea`)
        await terminal.focus()
        await page.keyboard.type('cd ~; echo READY-$((1+1))\n')
        await expect.poll(() => termText(page, id), { timeout: 20_000 }).toContain('READY-2')

        const frozen = [mini.app.process().pid!, daemonPid]
        for (const pid of frozen) process.kill(pid, 'SIGSTOP')
        try {
            await expect(row.locator('[data-host-unreachable="true"]').first()).toBeAttached({ timeout: 90_000 })
            await terminal.focus()
            await page.keyboard.type('touch LATE\n')
            await expect.poll(() => termText(page, id)).toContain('Not sent')
        } finally {
            for (const pid of frozen) process.kill(pid, 'SIGCONT')
        }
        await expect.poll(async () => { await page.keyboard.type('echo BACK-$((2+2))\n'); return termText(page, id) }, { timeout: 20_000 }).toContain('BACK-4')
        await expect.poll(() => termText(page, id)).not.toContain('Not sent')
        expect(fs.existsSync(path.join(miniHome, 'LATE'))).toBe(false)
        expect((await macCall('GET', `/v1/sessions/${id}`)).status).toBe(200)
    })
})
