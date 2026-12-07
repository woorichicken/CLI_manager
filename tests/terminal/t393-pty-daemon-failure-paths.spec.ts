import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { socketFileName } from '../../src/main/ptyDaemon/protocol'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFileSync, spawn } from 'child_process'
import { launchAppWithWorkspaces, closeApp, termText, writeToTerminal, activateSession, type LaunchResult, APP_ROOT, type SeedSession } from './helpers'

const electronBinary = require('electron') as unknown as string

/**
 * T393 — the terminal daemon (decision 0023) when things go wrong, and what it costs. Results go to
 * results/<METRICS_LABEL>/t393.json; the assertions are only the ones a person would call broken.
 *
 *  crash      the daemon is SIGKILLed under a running app: what the terminal shows, whether its socket file is left,
 *             and whether a new session starts (a new daemon takes the dead endpoint over).
 *  two apps   a second app on the same userData while the first runs: since the eighth follow-up (#8) it hands over
 *             to the first and quits; the shell is untouched.
 *  flood      a session prints `yes` for 10 s: daemon and app memory, and how long a quiet session takes to echo.
 *  idle 40    40 idle shells: daemon CPU % and RSS over 20 s.
 *
 * Opt-in (numbers, ~4 min): PTY_DAEMON_FAILURE=1. Not covered: another user account reaching the socket (needs a
 * second account; the 0700 folder, 0600 socket and token are checked by T386).
 */

const RUN = process.env.PTY_DAEMON_FAILURE === '1'
test.skip(!RUN, 'opt-in: PTY_DAEMON_FAILURE=1')

const LABEL = process.env.METRICS_LABEL ?? 'current'
const results: Record<string, unknown> = {}

function alive(pid: number): boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch {
        return false
    }
}
function daemonPidOf(userDataDir: string): number {
    return Number(fs.readFileSync(path.join(userDataDir, 'pty-daemon', 'daemon.pid'), 'utf8').split('\n')[0])
}
function rssMb(pid: number): number {
    return Math.round(Number(execFileSync('ps', ['-o', 'rss=', '-p', String(pid)]).toString().trim()) / 1024)
}
function cpuSeconds(pid: number): number {
    // ps time= is [[dd-]hh:]mm:ss.cc
    const parts = execFileSync('ps', ['-o', 'time=', '-p', String(pid)]).toString().trim().split(':').map(Number)
    return parts.reduce((total, part) => total * 60 + part, 0)
}

test.describe('T393 pty daemon failure paths', () => {
    let ctx: LaunchResult | null = null
    let second: ElectronApplication | null = null
    const temps: string[] = []
    const leftovers: number[] = []

    test.afterEach(async () => {
        if (second) await second.close().catch(() => undefined)
        second = null
        if (ctx) await closeApp(ctx)
        ctx = null
        for (const pid of leftovers.splice(0)) {
            try {
                process.kill(pid, 'SIGKILL')
            } catch { /* gone */ }
        }
        for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
    })
    test.afterAll(() => {
        const dir = path.join(__dirname, 'results', LABEL)
        fs.mkdirSync(dir, { recursive: true })
        fs.writeFileSync(path.join(dir, 't393.json'), JSON.stringify(results, null, 2) + '\n')
    })

    async function launch(name: string, sessions: SeedSession[]): Promise<{ dir: string; manager: string }> {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), `climanger-t393-${name}-`))
        temps.push(dir)
        const manager = path.join(dir, 'manager')
        ctx = await launchAppWithWorkspaces([{ id: 'ws', name: `T393${name.toUpperCase()}`, path: dir, sessions }], {
            settings: { keepSessionsAcrossRestarts: true, controlApi: { enabled: true, port: 0 } },
            env: { CLIMANAGER_HOME: manager, CODEX_HOME: path.join(dir, 'codex') }
        })
        await expect.poll(() => fs.existsSync(path.join(ctx!.userDataDir, 'pty-daemon', 'daemon.pid')), { timeout: 15_000 }).toBe(true)
        leftovers.push(daemonPidOf(ctx!.userDataDir))
        return { dir, manager }
    }

    async function api(manager: string, method: string, route: string, body?: unknown): Promise<any> {
        const discovery = JSON.parse(fs.readFileSync(path.join(manager, 'control-api.json'), 'utf8'))
        const response = await fetch(discovery.url + route, { method, headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
        return response.json().catch(() => null)
    }

    test('crash: the daemon is killed under a running app', async () => {
        const { dir, manager } = await launch('crash', [{ id: 's-crash', name: 'crash' }])
        const page = ctx!.page
        await writeToTerminal(page, 's-crash', 'echo T393-BEFORE\r')
        await expect.poll(() => termText(page, 's-crash'), { timeout: 15_000 }).toContain('T393-BEFORE')
        const daemonPid = daemonPidOf(ctx!.userDataDir)
        const socket = path.join(ctx!.userDataDir, 'pty-daemon', socketFileName())
        process.kill(daemonPid, 'SIGKILL')
        await page.waitForTimeout(2000)
        // The stop has a reason on screen (catalogue G13): the screen does not just freeze.
        await expect.poll(() => termText(page, 's-crash'), { timeout: 5_000 }).toContain('Terminal host stopped')
        const shown = (await termText(page, 's-crash')).split('\n').filter(Boolean).slice(-4)
        const socketLeft = fs.existsSync(socket)
        // Typing into the dead session.
        await writeToTerminal(page, 's-crash', 'echo T393-AFTER\r')
        await page.waitForTimeout(1500)
        const typedReached = (await termText(page, 's-crash')).includes('T393-AFTER\n') || /^T393-AFTER$/m.test(await termText(page, 's-crash'))
        // A new session: a new daemon must take the dead endpoint over.
        const opened = await api(manager, 'POST', '/v1/sessions', { path: dir, name: 'T393NEW' })
        const id = opened?.session?.id ?? opened?.id
        await page.waitForTimeout(2500)
        await api(manager, 'POST', `/v1/sessions/${id}/input`, { text: 'echo T393-NEW-$((40+2))' })
        await expect.poll(async () => ((await api(manager, 'GET', `/v1/sessions/${id}/output?mode=tail&lines=50`))?.lines ?? []).join('\n'), { timeout: 15_000 }).toContain('T393-NEW-42')
        const newDaemon = daemonPidOf(ctx!.userDataDir)
        leftovers.push(newDaemon)
        results.crash = { shownLastLines: shown, socketLeftAfterKill: socketLeft, typedIntoDeadSessionReachedAShell: typedReached, newSessionWorks: true, newDaemon: newDaemon !== daemonPid }
        test.info().annotations.push({ type: 'crash', description: JSON.stringify(results.crash) })
        expect(newDaemon, 'a new daemon serves the new session').not.toBe(daemonPid)
    })

    test('two apps: a second app on the same userData while the first runs', async () => {
        // Since the eighth follow-up (#8, T406) a second launch on the same user data hands over to the first and quits.
        const { dir } = await launch('two', [{ id: 's-two', name: 'two' }])
        const page = ctx!.page
        const pidFile = path.join(dir, 'pid')
        await writeToTerminal(page, 's-two', `echo $$ > '${pidFile}'\r`)
        await expect.poll(() => fs.existsSync(pidFile), { timeout: 15_000 }).toBe(true)
        const shellPid = Number(fs.readFileSync(pidFile, 'utf8').trim())
        const child = spawn(electronBinary, [path.join(APP_ROOT, 'out/main/index.js')], {
            env: { ...process.env, CLIMANGER_TEST_USERDATA: ctx!.userDataDir, CLIMANGER_TEST_HEADLESS: '1', CLIMANAGER_HOME: path.join(dir, 'manager2'), CODEX_HOME: path.join(dir, 'codex') },
            stdio: 'ignore'
        })
        leftovers.push(child.pid!)
        const exitCode = await Promise.race([
            new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code))),
            new Promise<'running'>((resolve) => setTimeout(() => resolve('running'), 20_000))
        ])
        const handedOver = await ctx!.app.evaluate(() => (globalThis as { __secondInstances?: number }).__secondInstances ?? 0)
        await writeToTerminal(page, 's-two', 'echo T393-STILL-$$\r')
        await expect.poll(() => termText(page, 's-two'), { timeout: 10_000 }).toContain(`T393-STILL-${shellPid}`)
        results.twoApps = { secondLaunchExit: exitCode, handedOverToFirst: handedOver, shellPid }
        test.info().annotations.push({ type: 'two', description: JSON.stringify(results.twoApps) })
        expect(exitCode, 'the second launch quits').toBe(0)
        expect(handedOver, 'the first app was told').toBe(1)
    })

    test('flood and idle: daemon memory and CPU, quiet-session echo latency', async () => {
        test.setTimeout(240_000)
        const sessions: SeedSession[] = [{ id: 's-quiet', name: 'quiet' }, { id: 's-flood', name: 'flood' }]
        for (let i = 0; i < 40; i++) sessions.push({ id: `s-idle-${i}`, name: `idle${i}` })
        const { dir } = await launch('perf', sessions)
        const page = ctx!.page
        const daemonPid = daemonPidOf(ctx!.userDataDir)
        const appPid = ctx!.app.process().pid!
        await page.waitForTimeout(8000)
        // Idle: 42 shells at their prompt.
        const cpu0 = cpuSeconds(daemonPid)
        const idleRss0 = rssMb(daemonPid)
        await page.waitForTimeout(20_000)
        const idle = { shells: sessions.length, daemonCpuPercent: Math.round((cpuSeconds(daemonPid) - cpu0) / 20 * 1000) / 10, daemonRssMb: rssMb(daemonPid), daemonRssMbAtStart: idleRss0, appMainRssMb: rssMb(appPid) }

        const echoLatency = async (tag: string): Promise<number> => {
            const started = Date.now()
            await writeToTerminal(page, 's-quiet', `echo ${tag}-$((1+1))\r`)
            await expect.poll(() => termText(page, 's-quiet'), { timeout: 30_000, intervals: [20] }).toContain(`${tag}-2`)
            return Date.now() - started
        }
        await activateSession(page, 'quiet')
        const before = await echoLatency('T393-Q0')
        await writeToTerminal(page, 's-flood', `yes 'T393 flood 0123456789 abcdefghijklmnopqrstuvwxyz ABCDEFGHIJ' & sleep 10; kill %1\r`)
        const samples: number[] = []
        const latencies: number[] = []
        for (let i = 0; i < 4; i++) {
            await page.waitForTimeout(1500)
            samples.push(rssMb(daemonPid))
            latencies.push(await echoLatency(`T393-Q${i + 1}`))
        }
        await page.waitForTimeout(6000)
        const flood = { daemonRssMbDuring: samples, daemonRssMbAfter: rssMb(daemonPid), appMainRssMb: rssMb(appPid), echoMsBefore: before, echoMsDuring: latencies, daemonAlive: alive(daemonPid) }
        results.idle = idle
        results.flood = flood
        test.info().annotations.push({ type: 'perf', description: JSON.stringify({ idle, flood }) })
        expect(alive(daemonPid)).toBe(true)
        expect(Math.max(...latencies), 'a quiet session still answers within 5 s').toBeLessThan(5000)
        void dir
    })
})
