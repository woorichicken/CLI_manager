import { test, expect } from '@playwright/test'
import { spawn, type ChildProcess } from 'child_process'
import fs from 'fs'
import net from 'net'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'

/**
 * T1485 — hooks and usage alerts switched in Settings › Agents, which main applies at once, are still as switched after
 * Cancel and a save this window makes itself (Ignore Port). HOME is a folder of the test's own: hooks are installed there.
 */

let ctx: LaunchResult | null = null
let server: ChildProcess | null = null
let home: string | null = null
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    server?.kill('SIGKILL')
    if (home) fs.rmSync(home, { recursive: true, force: true })
    ctx = server = home = null
})

const freePort = (): Promise<number> => new Promise((resolve, reject) => {
    const probe = net.createServer().on('error', reject)
    probe.listen(0, '127.0.0.1', () => {
        const { port } = probe.address() as net.AddressInfo
        probe.close(() => resolve(port))
    })
})

test('T1485 hooks turned off in Settings stay off after a later save of the window', async () => {
    test.setTimeout(120_000)
    home = fs.mkdtempSync(path.join(os.tmpdir(), 't1485-'))
    const claudeSettings = path.join(home, '.claude', 'settings.json')
    for (const name of ['.claude', '.codex', 'project', 'server']) fs.mkdirSync(path.join(home, name))
    fs.writeFileSync(claudeSettings, '{}\n')
    const port = await freePort()
    server = spawn(process.execPath, ['-e', `require('http').createServer((q, s) => s.end('ok')).listen(${port}, '127.0.0.1')`], { cwd: path.join(home, 'server'), stdio: 'ignore' })
    ctx = await launchAppWithWorkspaces([{ id: 'w', name: 'T1485', path: path.join(home, 'project'), sessions: [{ id: 's', name: 'shell' }] }], {
        settings: {
            showHomeWorkspace: false, portFilter: { enabled: true, minPort: port, maxPort: port },
            agentHooks: { enabled: true, claudeHooks: true, claudeStatusLine: true, codexNotify: true }, usageAlerts: { enabled: true, claudeThresholdPercent: 80, codexThresholdPercent: 80 }
        },
        env: { HOME: home, CLIMANAGER_HOME: path.join(home, 'manager'), CODEX_HOME: path.join(home, '.codex'), CLIMANAGER_ALLOW_HOOK_INSTALL: '1', CLIMANAGER_TEST_PTY_DAEMON: '0' }
    })
    const { page, userDataDir } = ctx
    await page.setViewportSize({ width: 1280, height: 900 })
    const saved = (): Record<string, any> => JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8')).settings
    const installed = (): boolean => fs.readFileSync(claudeSettings, 'utf8').includes('claude-hook.sh')
    await expect.poll(installed, { timeout: 20_000 }).toBe(true)

    const before = await page.evaluate(() => window.api.getSettings())
    await page.locator('button[title^="Settings"]').first().click()
    await page.getByRole('button', { name: 'Agents', exact: true }).click()
    await page.locator('div:has(> h3:text-is("Official Agent Hooks"))').getByRole('switch', { name: 'Enable Official Integration', exact: true }).first().click()
    await expect.poll(() => saved().agentHooks.enabled).toBe(false)
    await expect.poll(installed).toBe(false)
    await page.evaluate(() => window.api.setUsageAlerts({ enabled: true, claudeThresholdPercent: 95, codexThresholdPercent: 80 }))
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()

    const entry = page.locator('span.text-blue-300.font-mono', { hasText: new RegExp(`^${port}$`) })
    await expect.poll(async () => {
        if ((await entry.count()) === 0) await page.locator('button[title="Refresh ports"]').click().catch(() => {})
        return entry.count()
    }, { timeout: 30_000 }).toBe(1)
    await entry.click({ button: 'right' })
    await page.getByTestId('port-menu').getByText(`Ignore Port ${port}`).click()
    await expect.poll(() => saved().ignoredPorts ?? []).toContain(port)
    expect(saved().portActionLogs).toHaveLength(1)
    expect(saved().agentHooks.enabled).toBe(false)
    expect(saved().usageAlerts.claudeThresholdPercent).toBe(95)
    expect(installed()).toBe(false)

    await page.evaluate((settings) => window.api.saveSettings(settings), before)
    expect([saved().agentHooks.enabled, saved().usageAlerts.claudeThresholdPercent], 'a window saving the copy it had').toEqual([false, 95])
})
