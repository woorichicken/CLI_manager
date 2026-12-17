import { test, expect, Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { ptyDaemonPaths } from '../../src/main/ptyDaemon/PtyDaemonClient'
import { launchAppWithWorkspaces, closeApp, termText, writeToTerminal, activateSession, LaunchResult } from './helpers'

/**
 * T405 — the eighth follow-up of the terminal daemon in the app (12-07, decision 0023; Orca 04039cd — MIT, Copyright
 * (c) 2026 Lovecast Inc.). Terminal daemon on.
 *
 *  5 — output the daemon dropped while the app did not read (keep-tail + gap): main's mirror is refilled from the
 *      daemon's copy, and an open view is drawn again from it (snapshot → attached → live, invariant 6) — it does not
 *      keep the hole.
 */

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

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

function daemonPid(userDataDir: string): number | null {
    try {
        return Number(fs.readFileSync(path.join(userDataDir, 'pty-daemon', 'daemon.pid'), 'utf8').split('\n')[0]) || null
    } catch {
        return null
    }
}

/** Numbers of the `GAP-n` lines in `text`, in order. */
function gapNumbers(text: string): number[] {
    return [...text.matchAll(/^GAP-(\d+)$/gm)].map((m) => Number(m[1]))
}

test.describe('T405 pty daemon eighth follow-up (app)', () => {
    let ctx: LaunchResult | null = null
    const temps: string[] = []
    const leftovers: number[] = []

    test.afterEach(async () => {
        for (const pid of leftovers) {
            try {
                process.kill(pid, 'SIGCONT')
            } catch { /* gone */ }
        }
        if (ctx) await closeApp(ctx)
        ctx = null
        for (const pid of leftovers.splice(0)) {
            try {
                process.kill(pid, 'SIGKILL')
            } catch { /* already gone */ }
        }
        for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
    })

    test('5: an open view after a gap is drawn again from the daemon\'s copy — no hole in it', async () => {
        test.setTimeout(150_000)
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t405-'))
        temps.push(dir)
        ctx = await launchAppWithWorkspaces([{ id: 'ws', name: 'T405WS', path: dir, sessions: [{ id: 's-gap', name: 'gap' }] }], {
            settings: { keepSessionsAcrossRestarts: true },
            env: { CLIMANAGER_HOME: path.join(dir, 'manager'), CODEX_HOME: path.join(dir, 'codex'), CLIMANAGER_PTY_DAEMON_STALL_MS: '1500' }
        })
        const page = ctx.page
        await waitForTerminals(page, 1)
        await activateSession(page, 's-gap'.replace('s-', ''))
        await expect.poll(() => daemonPid(ctx!.userDataDir), { timeout: 15_000 }).not.toBeNull()
        leftovers.push(daemonPid(ctx.userDataDir)!)
        const pidFile = path.join(dir, 'pid')
        // A first run the view draws, a pause, then a second run while the app is stopped.
        await writeToTerminal(page, 's-gap', `echo $$ > '${pidFile}'; i=0; while [ $i -lt 300 ]; do i=$((i+1)); echo GAP-$i; done; sleep 4; while [ $i -lt 30000 ]; do i=$((i+1)); echo GAP-$i; done; echo GAP-END\r`)
        await expect.poll(async () => gapNumbers(await termText(page, 's-gap')).pop() ?? 0, { timeout: 10_000 }).toBe(300)
        leftovers.push(Number(fs.readFileSync(pidFile, 'utf8').trim()))
        // The app stops reading while the shell writes: the daemon keeps a tail for it and says how much it dropped.
        const main = ctx.app.process().pid!
        process.kill(main, 'SIGSTOP')
        leftovers.push(main)
        await sleep(9_000)
        process.kill(main, 'SIGCONT')
        leftovers.pop()
        const log = (): string => fs.readFileSync(path.join(ctx!.userDataDir, 'pty-daemon', 'daemon.log'), 'utf8')
        expect(log(), 'the daemon kept a tail for the stopped app').toContain('keeping a tail')
        await expect.poll(() => termText(page, 's-gap'), { timeout: 30_000 }).toContain('GAP-END')
        await sleep(2_000)
        const seen = gapNumbers(await termText(page, 's-gap'))
        expect(seen.length, 'the view holds the run').toBeGreaterThan(100)
        const holes = seen.slice(1).filter((n, i) => n !== seen[i] + 1).length
        expect(holes, `no hole in the view (first ${seen[0]}, last ${seen[seen.length - 1]}, ${seen.length} lines)`).toBe(0)
        expect(seen[seen.length - 1]).toBe(30000)
    })

    test('QA-04: with the switch on, a session the terminal host cannot take says so in its terminal', async () => {
        test.setTimeout(120_000)
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t405-'))
        temps.push(dir)
        ctx = await launchAppWithWorkspaces([{ id: 'ws', name: 'T405WS', path: dir, sessions: [{ id: 's-one', name: 'one' }] }], {
            settings: { keepSessionsAcrossRestarts: true },
            env: { CLIMANAGER_HOME: path.join(dir, 'manager'), CODEX_HOME: path.join(dir, 'codex') }
        })
        const page = ctx.page
        await waitForTerminals(page, 1)
        await expect.poll(() => daemonPid(ctx!.userDataDir), { timeout: 15_000 }).not.toBeNull()
        const daemon = daemonPid(ctx.userDataDir)!
        leftovers.push(daemon)
        // The host goes away and its folder is left open to everyone: nothing may be started there now.
        process.kill(daemon, 'SIGKILL')
        await expect.poll(() => { try { process.kill(daemon, 0); return true } catch { return false } }, { timeout: 5_000 }).toBe(false)
        const socketDir = path.dirname(ptyDaemonPaths(ctx.userDataDir).socket)
        if (socketDir !== path.join(ctx.userDataDir, 'pty-daemon')) temps.push(socketDir)
        fs.chmodSync(socketDir, 0o777)
        await sleep(6_000)
        const text = await page.evaluate(async (cwd: string) => {
            const api = (window as unknown as { api: any }).api
            let got = ''
            const off = api.onTerminalData('s-new', (d: string) => { got += d })
            const attach = await api.createTerminal('s-new', cwd, 80, 24)
            api.terminalAttached('s-new', attach.attachToken)
            await new Promise((r) => setTimeout(r, 1500))
            off()
            return (attach.snapshot ?? '') + got
        }, dir)
        expect(text).toMatch(/will not survive an update/)
    })

    test('7 · QA-03: a killed terminal host is started again; Enter in a session it took down starts a new shell there, under its history', async () => {
        test.setTimeout(120_000)
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t405-'))
        temps.push(dir)
        ctx = await launchAppWithWorkspaces([{ id: 'ws', name: 'T405WS', path: dir, sessions: [{ id: 's-host', name: 'host' }] }], {
            settings: { keepSessionsAcrossRestarts: true },
            env: { CLIMANAGER_HOME: path.join(dir, 'manager'), CODEX_HOME: path.join(dir, 'codex') }
        })
        const page = ctx.page
        await waitForTerminals(page, 1)
        await activateSession(page, 'host')
        await expect.poll(() => daemonPid(ctx!.userDataDir), { timeout: 15_000 }).not.toBeNull()
        const first = daemonPid(ctx.userDataDir)!
        leftovers.push(first)
        const pidFile = path.join(dir, 'pid')
        await writeToTerminal(page, 's-host', `echo T405-BEFORE; echo $$ > '${pidFile}'\r`)
        await expect.poll(() => fs.existsSync(pidFile), { timeout: 10_000 }).toBe(true)
        const oldShell = Number(fs.readFileSync(pidFile, 'utf8').trim())
        fs.rmSync(pidFile)
        process.kill(first, 'SIGKILL')
        await expect.poll(() => termText(page, 's-host'), { timeout: 20_000 }).toContain('Press Enter to start a new shell here')
        // The host is up again without anyone asking for a new terminal.
        await expect.poll(() => { const d = daemonPid(ctx!.userDataDir); return d !== null && d !== first }, { timeout: 15_000 }).toBe(true)
        const second = daemonPid(ctx.userDataDir)!
        leftovers.push(second)
        await writeToTerminal(page, 's-host', '\r')
        await writeToTerminal(page, 's-host', `echo $$ > '${pidFile}'; echo T405-AFTER-$((2+3))\r`)
        await expect.poll(() => termText(page, 's-host'), { timeout: 15_000 }).toMatch(/^T405-AFTER-5$/m)
        const newShell = Number(fs.readFileSync(pidFile, 'utf8').trim())
        leftovers.push(newShell)
        expect(newShell).not.toBe(oldShell)
        const parent = Number((await import('child_process')).execFileSync('ps', ['-o', 'ppid=', '-p', String(newShell)]).toString().trim())
        expect(parent, 'the new shell lives in the restarted host').toBe(second)
        const text = await termText(page, 's-host')
        expect(text.indexOf('T405-BEFORE'), 'the history is still above').toBeLessThan(text.search(/^T405-AFTER-5$/m))
    })

    test('2 · QA-09: sessions a silent terminal host holds wait with a notice; «Start a new shell» starts that one in the app, and the host\'s shell ends once the host answers; the next launch keeps the new shell\'s session', async () => {
        test.setTimeout(180_000)
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t405-'))
        temps.push(dir)
        const env = { CLIMANAGER_HOME: path.join(dir, 'manager'), CODEX_HOME: path.join(dir, 'codex') }
        ctx = await launchAppWithWorkspaces([{ id: 'ws', name: 'T405WS', path: dir, sessions: [{ id: 's-held', name: 'held' }] }], {
            settings: { keepSessionsAcrossRestarts: true },
            env
        })
        const page = ctx.page
        await waitForTerminals(page, 1)
        await activateSession(page, 'held')
        await expect.poll(() => daemonPid(ctx!.userDataDir), { timeout: 15_000 }).not.toBeNull()
        const daemon = daemonPid(ctx.userDataDir)!
        leftovers.push(daemon)
        const pidFile = path.join(dir, 'pid')
        await writeToTerminal(page, 's-held', `echo $$ > '${pidFile}'\r`)
        await expect.poll(() => fs.existsSync(pidFile), { timeout: 10_000 }).toBe(true)
        const heldShell = Number(fs.readFileSync(pidFile, 'utf8').trim())
        fs.rmSync(pidFile)
        leftovers.push(heldShell)
        const proc = ctx.app.process()
        const gone = new Promise((resolve) => proc.once('exit', resolve))
        proc.kill('SIGKILL')
        await gone
        process.kill(daemon, 'SIGSTOP')
        const { _electron: electron } = await import('@playwright/test')
        const { APP_ROOT } = await import('./helpers')
        const again = await electron.launch({
            args: [path.join(APP_ROOT, 'out/main/index.js')],
            env: { ...process.env, CLIMANGER_TEST_USERDATA: ctx.userDataDir, CLIMANGER_TERM_DEBUG: '1', CLIMANGER_TEST_HEADLESS: '1', ...env } as Record<string, string>
        })
        ctx = { ...ctx, app: again, page: await again.firstWindow() }
        const next = ctx.page
        const notice = next.locator('[data-terminal-host-waiting="s-held"]')
        await expect(notice).toBeVisible({ timeout: 20_000 })
        await expect(notice).toContainText('Waiting for the terminal host')
        // Longer than the startup list used to wait: still waiting, no second shell.
        await sleep(35_000)
        await expect(notice).toBeVisible()
        expect(fs.existsSync(pidFile), 'no shell started on its own').toBe(false)
        await notice.getByRole('button', { name: 'Start a new shell' }).click()
        await expect(notice).toBeHidden({ timeout: 10_000 })
        await writeToTerminal(next, 's-held', `echo $$ > '${pidFile}'; echo T405-FRESH-$((1+6))\r`)
        await expect.poll(() => termText(next, 's-held'), { timeout: 15_000 }).toMatch(/^T405-FRESH-7$/m)
        const fresh = Number(fs.readFileSync(pidFile, 'utf8').trim())
        expect(fresh).not.toBe(heldShell)
        const parent = Number((await import('child_process')).execFileSync('ps', ['-o', 'ppid=', '-p', String(fresh)]).toString().trim())
        expect(parent, 'the new shell runs in the app').toBe(again.process().pid)
        await writeToTerminal(next, 's-held', 'echo T405-WORK-IN-APP\r')
        await expect.poll(() => termText(next, 's-held'), { timeout: 10_000 }).toMatch(/^T405-WORK-IN-APP$/m)
        process.kill(daemon, 'SIGCONT')
        // qa X17: it ran on out of reach, and the next launch went back to it.
        await expect.poll(() => alive(heldShell), { timeout: 15_000, message: 'the host\'s shell ends once the host answers' }).toBe(false)
        expect(alive(fresh), 'the new shell stays').toBe(true)
        expect(alive(daemon), 'the host itself stays').toBe(true)

        // The next launch: the in-app shell went with the app, the host's is gone — a new shell under this session's history.
        const exited = new Promise((resolve) => again.process().once('exit', resolve))
        again.process().kill('SIGKILL')
        await exited
        const third = await electron.launch({
            args: [path.join(APP_ROOT, 'out/main/index.js')],
            env: { ...process.env, CLIMANGER_TEST_USERDATA: ctx.userDataDir, CLIMANGER_TERM_DEBUG: '1', CLIMANGER_TEST_HEADLESS: '1', ...env } as Record<string, string>
        })
        ctx = { ...ctx, app: third, page: await third.firstWindow() }
        const last = ctx.page
        await waitForTerminals(last, 1)
        await activateSession(last, 'held')
        fs.rmSync(pidFile, { force: true })
        await writeToTerminal(last, 's-held', `echo $$ > '${pidFile}'\r`)
        await expect.poll(() => fs.existsSync(pidFile), { timeout: 15_000 }).toBe(true)
        const now = Number(fs.readFileSync(pidFile, 'utf8').trim())
        leftovers.push(now)
        expect(now, 'not the host\'s old shell').not.toBe(heldShell)
        expect(now).not.toBe(fresh)
    })
})
