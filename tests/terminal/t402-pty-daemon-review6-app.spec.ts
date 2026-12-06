import { test, expect, _electron as electron, ElectronApplication, Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, termText, termState, writeToTerminal, resizeMainWindow, activateSession, LaunchResult, APP_ROOT } from './helpers'

/**
 * T402 — the sixth review in the app, terminal daemon on (decision 0023): a session whose shell ended while no app ran,
 * in the alternate screen, at a wider window than the next launch.
 *  1 — its restored history is the normal screen (the alternate screen and its modes left out, as the disk copy), and
 *      the new shell draws on the normal screen.
 *  5 — that history is replayed at the width it was taken at, then fitted: a word written at column N comes back at
 *      column N of the logical line, not pushed against the right edge of the narrower view.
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

test.describe('T402 pty daemon sixth review (app)', () => {
    let ctx: LaunchResult | null = null
    let relaunched: ElectronApplication | null = null
    const temps: string[] = []
    const leftovers: number[] = []

    test.afterEach(async () => {
        if (relaunched) await relaunched.close().catch(() => undefined)
        relaunched = null
        if (ctx) await closeApp(ctx)
        ctx = null
        for (const pid of leftovers.splice(0)) {
            try {
                process.kill(pid, 'SIGKILL')
            } catch { /* already gone */ }
        }
        for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
    })

    test('a session that ended in the alternate screen, at a wider window, comes back on the normal screen at its own width', async () => {
        test.setTimeout(120_000)
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t402-'))
        temps.push(dir)
        const env = { CLIMANAGER_HOME: path.join(dir, 'manager'), CODEX_HOME: path.join(dir, 'codex') }
        ctx = await launchAppWithWorkspaces([{ id: 'ws', name: 'T402WS', path: dir, sessions: [{ id: 's-wide', name: 'wide' }] }], {
            settings: { keepSessionsAcrossRestarts: true },
            env
        })
        const page = ctx.page
        await waitForTerminals(page, 1)
        // Only a visible view resizes its pty (invariant 2).
        await activateSession(page, 'wide')
        await resizeMainWindow(ctx.app, 1500, 900)
        await expect.poll(async () => (await termState(page, 's-wide'))?.cols ?? 0, { timeout: 10_000 }).toBeGreaterThan(115)
        const wide = (await termState(page, 's-wide'))!.cols
        const pidFile = path.join(dir, 'pid')
        const at = wide - 8
        await writeToTerminal(page, 's-wide', `echo $$ > '${pidFile}'; printf 'LEFT\\033[${at}GRIGHT\\n'; printf '\\033[?1049h\\033[?25lALT-%s\\n' $((6*7))\r`)
        await expect.poll(() => termText(page, 's-wide'), { timeout: 10_000 }).toContain('ALT-42')
        const shellPid = Number(fs.readFileSync(pidFile, 'utf8').trim())
        leftovers.push(shellPid)

        const proc = ctx.app.process()
        const exited = new Promise((resolve) => proc.once('exit', resolve))
        proc.kill('SIGKILL')
        await exited
        const userDataDir = ctx.userDataDir
        temps.push(userDataDir)
        ctx.userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t402-unused-'))
        temps.push(ctx.userDataDir)
        // The shell ends in the alternate screen while no app is there.
        process.kill(shellPid, 'SIGKILL')
        await new Promise((resolve) => setTimeout(resolve, 1500))

        relaunched = await electron.launch({
            args: [path.join(APP_ROOT, 'out/main/index.js')],
            env: { ...process.env, CLIMANGER_TEST_USERDATA: userDataDir, CLIMANGER_TERM_DEBUG: '1', CLIMANGER_TEST_HEADLESS: '1', ...env } as Record<string, string>
        })
        const next = await relaunched.firstWindow()
        await waitForTerminals(next, 1)
        await expect.poll(() => termText(next, 's-wide'), { timeout: 20_000 }).toContain('Restored from previous session')
        const narrow = (await termState(next, 's-wide'))!.cols
        expect(narrow, 'the relaunch is narrower').toBeLessThan(at - 1)

        const text = await termText(next, 's-wide')
        expect(text, '1: the alternate screen is not the history').not.toContain('ALT-42')
        expect(text, '1: the normal screen is').toContain('LEFT')
        // 5: RIGHT was at column `at` of a `wide`-column line: refitted to `narrow`, it starts that far into the logical line.
        const rows = text.split('\n')
        // The printed line, not the command line that printed it (which holds both words too).
        const leftRow = rows.findIndex((r) => r.startsWith('LEFT'))
        expect(leftRow, 'LEFT is there').toBeGreaterThanOrEqual(0)
        const rightRow = rows.findIndex((r, i) => i >= leftRow && r.includes('RIGHT'))
        expect(rightRow, 'RIGHT is there').toBeGreaterThanOrEqual(0)
        expect(rightRow - leftRow, '5: on the row the width puts it').toBe(Math.floor((at - 1) / narrow))
        expect(rows[rightRow].indexOf('RIGHT'), '5: at the column the width puts it').toBe((at - 1) % narrow)

        // 1: the new shell is on the normal screen — its output scrolls under the restored history.
        await writeToTerminal(next, 's-wide', 'echo T402-NEW-$((1+1))\r')
        await expect.poll(() => termText(next, 's-wide'), { timeout: 10_000 }).toMatch(/^T402-NEW-2$/m)
        const after = await termText(next, 's-wide')
        expect(after.indexOf('LEFT'), 'the history is still above the new shell').toBeLessThan(after.search(/^T402-NEW-2$/m))
    })
})
