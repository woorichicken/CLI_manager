import { test, expect, Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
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
        fs.chmodSync(path.join(ctx.userDataDir, 'pty-daemon'), 0o777)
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
})
