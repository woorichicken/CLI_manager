import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { spawn, ChildProcess } from 'child_process'
import { launchAppWithWorkspaces, closeApp, LaunchResult, APP_ROOT } from './helpers'

/**
 * T406 — one app per user data while the terminal daemon is on (followup8 #8, decision 0023). Two apps on one daemon
 * would take over the same sessions and type into the same shells; with the switch on, a second launch hands over to
 * the first (`app.requestSingleInstanceLock`). With the switch off nothing changes, and test apps on their own user
 * data never meet.
 */

// eslint-disable-next-line @typescript-eslint/no-var-requires
const electronBinary = require('electron') as unknown as string

function secondLaunch(userDataDir: string, keep = true): ChildProcess {
    return spawn(electronBinary, [path.join(APP_ROOT, 'out/main/index.js')], {
        stdio: 'ignore',
        env: { ...process.env, CLIMANGER_TEST_USERDATA: userDataDir, CLIMANGER_TEST_HEADLESS: '1', ...(keep ? {} : { CLIMANAGER_TEST_PTY_DAEMON: '0' }) }
    })
}

function exitWithin(child: ChildProcess, ms: number): Promise<number | null | 'running'> {
    return Promise.race([
        new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code))),
        new Promise<'running'>((resolve) => setTimeout(() => resolve('running'), ms))
    ])
}

function daemonPid(userDataDir: string): number | null {
    try {
        return Number(fs.readFileSync(path.join(userDataDir, 'pty-daemon', 'daemon.pid'), 'utf8').split('\n')[0]) || null
    } catch {
        return null
    }
}

test.describe('T406 one app per user data with the terminal daemon on', () => {
    const apps: LaunchResult[] = []
    const children: ChildProcess[] = []
    const leftovers: number[] = []
    const temps: string[] = []

    test.afterEach(async () => {
        for (const child of children.splice(0)) {
            try {
                if (child.pid) process.kill(child.pid, 'SIGKILL')
            } catch { /* gone */ }
        }
        for (const ctx of apps.splice(0)) {
            const d = daemonPid(ctx.userDataDir)
            if (d) leftovers.push(d)
            await closeApp(ctx)
        }
        for (const pid of leftovers.splice(0)) {
            try {
                process.kill(pid, 'SIGKILL')
            } catch { /* gone */ }
        }
        for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
    })

    async function launch(keep: boolean): Promise<LaunchResult> {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t406-'))
        temps.push(dir)
        const ctx = await launchAppWithWorkspaces([{ id: 'ws', name: 'T406WS', path: dir, sessions: [{ id: 's1', name: 'one' }] }], {
            settings: { keepSessionsAcrossRestarts: keep },
            // Off means off even when the suite runs with every pty in the daemon (CLIMANAGER_TEST_PTY_DAEMON=1).
            env: { CLIMANAGER_HOME: path.join(dir, 'manager'), CODEX_HOME: path.join(dir, 'codex'), ...(keep ? {} : { CLIMANAGER_TEST_PTY_DAEMON: '0' }) }
        })
        apps.push(ctx)
        return ctx
    }

    test('8: with the switch on, a second launch on the same user data quits and the first is brought forward', async () => {
        test.setTimeout(90_000)
        const ctx = await launch(true)
        const second = secondLaunch(ctx.userDataDir)
        children.push(second)
        expect(await exitWithin(second, 20_000), 'the second launch quits').not.toBe('running')
        await expect.poll(() => ctx.app.evaluate(() => (globalThis as { __secondInstances?: number }).__secondInstances ?? 0), { timeout: 5_000 }).toBe(1)
    })

    test('8: with the switch off, a second launch is not stopped (as before)', async () => {
        test.setTimeout(90_000)
        const ctx = await launch(false)
        const second = secondLaunch(ctx.userDataDir, false)
        children.push(second)
        expect(await exitWithin(second, 10_000)).toBe('running')
    })

    test('8: apps on their own user data both run with the switch on (test isolation)', async () => {
        test.setTimeout(120_000)
        const a = await launch(true)
        const b = await launch(true)
        expect(a.app.process().exitCode).toBeNull()
        expect(b.app.process().exitCode).toBeNull()
        await expect(a.page.locator('body')).toBeVisible()
        await expect(b.page.locator('body')).toBeVisible()
    })
})
