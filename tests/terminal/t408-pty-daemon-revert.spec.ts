import { test, expect, Page } from '@playwright/test'
import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, termText, writeToTerminal, activateSession, LaunchResult } from './helpers'

/**
 * T408 — QA-05 (qa/pty-daemon-usecases-1207 G02): going back to a release without the terminal daemon left the daemon,
 * its shells and their background jobs running where no app reaches them. Orca's way (orca-herdr-defect-compare.md):
 * say so while the switch is on, and give a way to end the daemon's terminals when it is turned off.
 */

async function waitForTerminals(page: Page, expected: number): Promise<void> {
    await page.waitForFunction(
        (n: number) => {
            const dbg = (window as unknown as { __termDebug?: { ids: () => string[] } }).__termDebug
            return Boolean(dbg && dbg.ids().length >= n)
        },
        expected,
        { timeout: 30_000 }
    )
}

function daemonPid(userDataDir: string): number | null {
    try {
        return Number(fs.readFileSync(path.join(userDataDir, 'pty-daemon', 'daemon.pid'), 'utf8').split('\n')[0]) || null
    } catch {
        return null
    }
}

function alive(pid: number): boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch {
        return false
    }
}

test.describe('T408 going back to a release without the terminal daemon', () => {
    let ctx: LaunchResult | null = null
    const temps: string[] = []
    const leftovers: number[] = []

    test.afterEach(async () => {
        if (ctx) await closeApp(ctx)
        ctx = null
        for (const pid of leftovers.splice(0)) {
            try {
                process.kill(pid, 'SIGKILL')
            } catch { /* gone */ }
        }
        for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
    })

    test('QA-05: Settings says what going back leaves running; switched off, the host\'s terminals can be ended and Enter starts a shell in the app', async () => {
        test.setTimeout(120_000)
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t408-'))
        temps.push(dir)
        ctx = await launchAppWithWorkspaces([{ id: 'ws', name: 'T408WS', path: dir, sessions: [{ id: 's-kept', name: 'kept' }] }], {
            settings: { keepSessionsAcrossRestarts: true },
            env: { CLIMANAGER_HOME: path.join(dir, 'manager'), CODEX_HOME: path.join(dir, 'codex') }
        })
        const page = ctx.page
        await waitForTerminals(page, 1)
        await activateSession(page, 'kept')
        await expect.poll(() => daemonPid(ctx!.userDataDir), { timeout: 15_000 }).not.toBeNull()
        const daemon = daemonPid(ctx.userDataDir)!
        leftovers.push(daemon)
        const pidFile = path.join(dir, 'pid')
        const tick = path.join(dir, 'tick')
        await writeToTerminal(page, 's-kept', `echo $$ > '${pidFile}'; (while true; do date +%s > '${tick}'; sleep 1; done) &\r`)
        await expect.poll(() => fs.existsSync(pidFile) && fs.existsSync(tick), { timeout: 10_000 }).toBe(true)
        const shell = Number(fs.readFileSync(pidFile, 'utf8').trim())
        leftovers.push(shell)

        await page.locator('button[title^="Settings"]').first().click()
        const modal = page.locator('.w-\\[800px\\]')
        await modal.getByTestId('settings-category-terminal').click()
        const row = modal.locator('[data-setting="keep-sessions-across-restarts"]')
        await expect(row, 'while on, it says what going back to an older version leaves').toContainText('older version')
        await expect(row.getByTestId('end-kept-sessions'), 'nothing to end while it is on').toHaveCount(0)
        await row.getByRole('switch', { name: 'Keep Sessions Across Restarts' }).click()
        await page.getByRole('button', { name: 'Save', exact: true }).click()
        await page.locator('button[title^="Settings"]').first().click()
        await modal.getByTestId('settings-category-terminal').click()
        const end = row.getByTestId('end-kept-sessions')
        await expect(end, 'off, with a terminal the host keeps: a way to end it').toBeVisible({ timeout: 10_000 })
        // Every shell the host runs (the Home workspace's session is one too).
        const held = execFileSync('pgrep', ['-P', String(daemon)]).toString().trim().split('\n').filter(Boolean).length
        await expect(end).toContainText(`End ${held} session`)
        await end.click()
        await expect.poll(() => alive(daemon), { timeout: 15_000 }).toBe(false)
        await expect.poll(() => alive(shell), { timeout: 5_000 }).toBe(false)
        const lastTick = fs.readFileSync(tick, 'utf8')
        await new Promise((resolve) => setTimeout(resolve, 2_500))
        expect(fs.readFileSync(tick, 'utf8'), 'its background job ended too').toBe(lastTick)
        await expect(end).toHaveCount(0)
        await page.keyboard.press('Escape')

        await expect.poll(() => termText(page, 's-kept'), { timeout: 10_000 }).toContain('Press Enter to start a new shell here')
        await writeToTerminal(page, 's-kept', '\r')
        await writeToTerminal(page, 's-kept', `echo $$ > '${pidFile}'; echo T408-NEW-$((2*4))\r`)
        await expect.poll(() => termText(page, 's-kept'), { timeout: 15_000 }).toMatch(/^T408-NEW-8$/m)
        const fresh = Number(fs.readFileSync(pidFile, 'utf8').trim())
        leftovers.push(fresh)
        const parent = Number(execFileSync('ps', ['-o', 'ppid=', '-p', String(fresh)]).toString().trim())
        expect(parent, 'the new shell runs in the app (the switch is off)').toBe(ctx.app.process().pid)
        expect(daemonPid(ctx.userDataDir) === null || !alive(daemonPid(ctx.userDataDir)!), 'no host started again').toBe(true)
    })
})
