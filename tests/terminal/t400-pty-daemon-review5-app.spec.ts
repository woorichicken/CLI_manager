import { test, expect, _electron as electron, ElectronApplication, Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, termText, writeToTerminal, activateSession, LaunchResult, APP_ROOT } from './helpers'

/**
 * T400 — the fifth review in the app, with the terminal daemon on (decision 0023):
 *  1 — a session whose shell ended while no app ran (a tombstone in the daemon) restarts on the next launch: its start
 *      command is typed again and what it last showed is above the «Restored from previous session» line, as a session
 *      restored from disk without the daemon (0008). Before: taken over as running — nothing typed, a dead terminal.
 *  5 — output the daemon kept while no app ran reaches the disk copy after the takeover, without new output: with the
 *      switch off next time the disk copy is the only history.
 */

const RESTORED_MARKER = 'Restored from previous session'
const SAVE_INTERVAL_MS = 30_000

function alive(pid: number): boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch {
        return false
    }
}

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

test.describe('T400 pty daemon fifth review (app)', () => {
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

    test('a session that ended while no app ran restarts with its start command; kept output reaches the disk copy', async () => {
        test.setTimeout(150_000)
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t400-'))
        temps.push(dir)
        const env = { CLIMANAGER_HOME: path.join(dir, 'manager'), CODEX_HOME: path.join(dir, 'codex') }
        ctx = await launchAppWithWorkspaces([{
            id: 'ws',
            name: 'T400WS',
            path: dir,
            sessions: [
                { id: 's-ends', name: 'ends', initialCommand: 'echo T400-INIT-$((3+4))' },
                { id: 's-lives', name: 'lives' }
            ]
        }], { settings: { keepSessionsAcrossRestarts: true }, env })
        const page = ctx.page
        await expect.poll(() => termText(page, 's-ends'), { timeout: 20_000 }).toContain('T400-INIT-7')
        const pidFile = path.join(dir, 'ends-pid')
        await writeToTerminal(page, 's-ends', `echo $$ > '${pidFile}'; echo T400-LAST-WORDS-$((5+5))\r`)
        await expect.poll(() => termText(page, 's-ends'), { timeout: 10_000 }).toContain('T400-LAST-WORDS-10')
        const endsPid = Number(fs.readFileSync(pidFile, 'utf8').trim())

        // The other session prints while no app is there, and its shell lives on.
        await activateSession(page, 'lives')
        await writeToTerminal(page, 's-lives', `echo $$ > '${path.join(dir, 'lives-pid')}'; (sleep 2; echo T400-WHILE-AWAY-$((2+3))) &\r`)
        await expect.poll(() => fs.existsSync(path.join(dir, 'lives-pid')), { timeout: 10_000 }).toBe(true)
        const livesPid = Number(fs.readFileSync(path.join(dir, 'lives-pid'), 'utf8').trim())
        leftovers.push(endsPid, livesPid)

        const proc = ctx.app.process()
        const exited = new Promise((resolve) => proc.once('exit', resolve))
        proc.kill('SIGKILL')
        await exited
        const userDataDir = ctx.userDataDir
        temps.push(userDataDir)
        ctx.userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t400-unused-'))
        temps.push(ctx.userDataDir)
        // One shell ends while no app is there: the daemon keeps it as a tombstone.
        process.kill(endsPid, 'SIGKILL')
        await new Promise((resolve) => setTimeout(resolve, 3000))
        expect(alive(livesPid)).toBe(true)
        const scrollbackFile = path.join(userDataDir, 'scrollback', 's-lives.ans')
        const before = fs.existsSync(scrollbackFile) ? fs.readFileSync(scrollbackFile, 'utf8') : ''
        expect(before, 'not on disk before the takeover').not.toContain('T400-WHILE-AWAY-5')

        relaunched = await electron.launch({
            args: [path.join(APP_ROOT, 'out/main/index.js')],
            env: { ...process.env, CLIMANGER_TEST_USERDATA: userDataDir, CLIMANGER_TERM_DEBUG: '1', CLIMANGER_TEST_HEADLESS: '1', ...env } as Record<string, string>
        })
        const next = await relaunched.firstWindow()
        await waitForTerminals(next, 1)

        // 1 — the ended session starts again, under its last screen.
        await expect
            .poll(async () => ((await termText(next, 's-ends')).match(/^T400-INIT-7$/gm) ?? []).length, { timeout: 20_000, message: 'its start command typed again' })
            .toBe(2)
        const ends = await termText(next, 's-ends')
        expect(ends.indexOf('T400-LAST-WORDS-10'), 'its last screen is the history').toBeGreaterThanOrEqual(0)
        expect(ends.indexOf(RESTORED_MARKER), 'under the restored line').toBeGreaterThan(ends.indexOf('T400-LAST-WORDS-10'))
        await writeToTerminal(next, 's-ends', 'echo T400-NEW-SHELL-$$\r')
        await expect.poll(() => termText(next, 's-ends'), { timeout: 10_000 }).toMatch(/T400-NEW-SHELL-\d+/)
        expect(await termText(next, 's-ends')).not.toContain(`T400-NEW-SHELL-${endsPid}`)

        // 5 — the other one is taken over; what it printed while away reaches the disk copy with no new output.
        await activateSession(next, 'lives')
        await expect.poll(async () => (await termText(next, 's-lives')).replace(/\n/g, ''), { timeout: 20_000 }).toContain('T400-WHILE-AWAY-5')
        await expect
            .poll(() => (fs.existsSync(scrollbackFile) ? fs.readFileSync(scrollbackFile, 'utf8') : ''), {
                timeout: SAVE_INTERVAL_MS + 15_000,
                intervals: [2_000],
                message: 'saved within one save interval'
            })
            .toContain('T400-WHILE-AWAY-5')
    })
})
