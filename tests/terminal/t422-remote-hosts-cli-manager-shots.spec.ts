import { test, expect } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, type LaunchResult } from './helpers'

/**
 * T422 — Settings › Remote hosts for decision 0024: the host-side switch «Sessions from other Macs» (saved at once, to
 * `sessionsFromOtherMacs`) and the entry's «Open new sessions in CLI Manager» (to `runsCliManager`, shown on its row).
 * `T422_SHOTS=<dir>` + `T422_LABEL` keep captures; `T422_BEFORE=1` only captures (an older build has neither control).
 */

const SHOTS = process.env.T422_SHOTS
const LABEL = process.env.T422_LABEL ?? 'after'
const BEFORE = process.env.T422_BEFORE === '1'

const readConfig = (dir: string): any => JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'))

test('T422 Settings › Remote hosts: «Sessions from other Macs» and «Open new sessions in CLI Manager»', async () => {
    test.setTimeout(120_000)
    let ctx: LaunchResult | undefined
    try {
        ctx = await launchAppWithWorkspaces([{ id: 'ws-422', name: 'T422', sessions: [{ id: 's-422', name: 'T422' }] }], {
            config: { remoteHosts: [{ id: 'h-mini', name: 'Mac mini', target: 'macmini', enabled: true, createdAt: 1 }] }
        })
        const { page, userDataDir } = ctx
        await page.setViewportSize({ width: 1280, height: 900 }).catch(() => undefined)
        await page.locator('button[title^="Settings"]').first().click()
        await page.locator('.w-\\[800px\\]').getByTestId('settings-category-remote-hosts').click()
        const shot = async (name: string): Promise<void> => {
            if (!SHOTS) return
            fs.mkdirSync(SHOTS, { recursive: true })
            await page.screenshot({ path: path.join(SHOTS, `${LABEL}-${name}.png`) })
        }
        await page.waitForTimeout(500)
        await shot('remote-hosts')
        await page.getByTestId('remote-host-edit').first().click()
        await page.waitForTimeout(300)
        await shot('host-form')
        if (BEFORE) return

        const toggle = page.getByTestId('sessions-from-other-macs-switch')
        await expect(toggle).toHaveAttribute('aria-checked', 'false')
        await expect(page.getByTestId('remote-host-runs-cli-manager')).not.toBeChecked()
        await page.getByTestId('remote-host-runs-cli-manager').check()
        await page.getByTestId('remote-host-save').click()
        await expect(page.getByTestId('remote-host-row-runs-cli-manager')).toHaveText('Sessions run in CLI Manager there')
        await expect.poll(() => readConfig(userDataDir).remoteHosts[0].runsCliManager).toBe(true)
        await toggle.click()
        await expect(toggle).toHaveAttribute('aria-checked', 'true')
        await expect.poll(() => readConfig(userDataDir).sessionsFromOtherMacs?.enabled).toBe(true)
        // on, this Mac's daemon runs for the other Macs (its own terminals stay in the app)
        await expect.poll(() => fs.existsSync(path.join(userDataDir, 'pty-daemon', 'daemon.pid')), { timeout: 15_000 }).toBe(true)
        await shot('switched-on')
        await toggle.click()
        await expect.poll(() => readConfig(userDataDir).sessionsFromOtherMacs?.enabled).toBe(false)

        // «Copy for agent»: a Control API prompt on the clipboard, no token in it
        const previous = await ctx.app.evaluate(({ clipboard }) => clipboard.readText())
        try {
            await page.getByTestId('remote-hosts-copy-for-agent').click()
            await expect(page.getByTestId('remote-hosts-copy-for-agent')).toHaveText('Copied')
            const copied = await ctx.app.evaluate(({ clipboard }) => clipboard.readText())
            for (const route of ['/v1/sessions-from-other-macs', '/v1/hosts', '/check', 'control-api.json']) expect(copied).toContain(route)
            expect(copied).not.toMatch(/Bearer|"token"/)
        } finally {
            await ctx.app.evaluate(({ clipboard }, text) => clipboard.writeText(text), previous)
        }

        // New session on a host that runs CLI Manager says so — not «inside tmux»
        await page.locator('.w-\\[800px\\] button', { hasText: 'Cancel' }).last().click()
        await page.getByTestId('all-sessions-new-session').click()
        await page.locator('[data-new-session-host]').selectOption('h-mini')
        await expect(page.locator('[data-new-session-dialog]')).toContainText('Runs in CLI Manager on Mac mini, reached over ssh')
        await expect(page.locator('[data-new-session-dialog]')).not.toContainText('inside tmux')
        await shot('new-session-hint')
    } finally {
        if (ctx) {
            const pidFile = path.join(ctx.userDataDir, 'pty-daemon', 'daemon.pid')
            const pid = fs.existsSync(pidFile) ? Number(fs.readFileSync(pidFile, 'utf8').split('\n')[0]) : 0
            await closeApp(ctx)
            if (pid) {
                try {
                    process.kill(pid, 'SIGKILL')
                } catch { /* gone */ }
            }
        }
    }
})
