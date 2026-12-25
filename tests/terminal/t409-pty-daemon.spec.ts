import { test, expect, _electron as electron, ElectronApplication, Page } from '@playwright/test'
import { PTY_DAEMON_PROTOCOL } from '../../src/main/ptyDaemon/protocol'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFileSync } from 'child_process'
import { launchAppWithWorkspaces, closeApp, termText, writeToTerminal, LaunchResult, APP_ROOT } from './helpers'
import { PtyDaemonClient, ptyDaemonPaths } from '../../src/main/ptyDaemon/PtyDaemonClient'

/**
 * T409 — the terminal daemon keeps sessions alive while the app is gone (decision 0023, Preview).
 *
 * With Settings › Terminal «Keep Sessions Across Restarts» on, a new pty is spawned by a separate process
 * (out/main/ptyDaemon.js run as the app's executable with ELECTRON_RUN_AS_NODE=1). The app is killed with SIGKILL —
 * no quit path runs — and started again on the same userData:
 *  - the shell is still running (same `$$`), and got no SIGHUP;
 *  - output it printed while no app was there is in the history;
 *  - the new app takes the pty over: history drawn once, no "Restored from previous session" marker (that is the
 *    disk-history path for a pty that died), and the session's start command is not typed again (invariant 6);
 *  - input reaches the same shell.
 * With the switch off (the default) nothing changes: the shell is the app's own child and no daemon folder appears.
 */

const LINES = 300
const RESTORED_MARKER = 'Restored from previous session'

function alive(pid: number): boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch {
        return false
    }
}

function parentOf(pid: number): number {
    return Number(execFileSync('ps', ['-o', 'ppid=', '-p', String(pid)]).toString().trim())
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

function count(text: string, needle: RegExp): number {
    return text.match(needle)?.length ?? 0
}

test.describe('T409 pty daemon', () => {
    let ctx: LaunchResult | null = null
    let relaunched: ElectronApplication | null = null
    const temps: string[] = []
    const leftovers: number[] = []

    test.afterEach(async () => {
        if (relaunched) await relaunched.close().catch(() => undefined)
        relaunched = null
        if (ctx) await closeApp(ctx)
        ctx = null
        // A failed test must not leave a daemon and its shells behind.
        for (const pid of leftovers.splice(0)) {
            try {
                process.kill(pid, 'SIGKILL')
            } catch { /* already gone */ }
        }
        for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
    })

    test('a shell in the daemon outlives a killed app and the next app takes it over', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t409-'))
        temps.push(dir)
        const env = { CLIMANAGER_HOME: path.join(dir, 'manager'), CODEX_HOME: path.join(dir, 'codex') }
        ctx = await launchAppWithWorkspaces([{
            id: 'ws',
            name: 'T409WS',
            path: dir,
            sessions: [{ id: 's-daemon', name: 'daemon shell', initialCommand: 'echo T409-INIT-$((3+4))' }]
        }], { settings: { keepSessionsAcrossRestarts: true }, env })
        const page = ctx.page
        await expect.poll(() => termText(page, 's-daemon'), { timeout: 20_000 }).toContain('T409-INIT-7')

        const pidFile = path.join(dir, 'shell-pid')
        const hupFile = path.join(dir, 'hup')
        await writeToTerminal(page, 's-daemon', `echo $$ > '${pidFile}'; trap 'echo HUP >> ${hupFile}' HUP; for i in $(seq 1 ${LINES}); do echo T409-LINE-$i; done; echo T409-DONE-$((1+1))\r`)
        await expect.poll(() => termText(page, 's-daemon'), { timeout: 20_000 }).toContain('T409-DONE-2')
        const shellPid = Number(fs.readFileSync(pidFile, 'utf8').trim())
        const appPid = ctx.app.process().pid!
        const daemonPid = parentOf(shellPid)
        leftovers.push(shellPid, daemonPid)
        expect(daemonPid, 'the shell is not the app\'s child').not.toBe(appPid)
        const daemonFile = fs.readFileSync(path.join(ctx.userDataDir, 'pty-daemon', 'daemon.pid'), 'utf8')
        expect(Number(daemonFile.split('\n')[0]), 'its parent is the daemon').toBe(daemonPid)
        const socketMode = fs.statSync(ptyDaemonPaths(ctx.userDataDir).socket).mode & 0o777
        expect(socketMode, 'socket is private to this user').toBe(0o600)
        expect(fs.statSync(path.join(ctx.userDataDir, 'pty-daemon', 'token')).mode & 0o777).toBe(0o600)

        // Prints while no app is attached: the daemon must keep it.
        await writeToTerminal(page, 's-daemon', `(sleep 2; echo T409-WHILE-AWAY-$((2+3))) &\r`)

        const proc = ctx.app.process()
        const exited = new Promise((resolve) => proc.once('exit', resolve))
        proc.kill('SIGKILL')
        await exited
        const userDataDir = ctx.userDataDir
        temps.push(userDataDir)
        // closeApp would delete userData; the relaunch below needs it.
        ctx.userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t409-unused-'))
        temps.push(ctx.userDataDir)

        await new Promise((resolve) => setTimeout(resolve, 3000))
        expect(alive(daemonPid), 'daemon alive after the app was killed').toBe(true)
        expect(alive(shellPid), 'shell alive after the app was killed').toBe(true)
        expect(fs.existsSync(hupFile), 'the shell got no SIGHUP').toBe(false)

        relaunched = await electron.launch({
            args: [path.join(APP_ROOT, 'out/main/index.js')],
            env: {
                ...process.env,
                CLIMANGER_TEST_USERDATA: userDataDir,
                CLIMANGER_TERM_DEBUG: '1',
                CLIMANGER_TEST_HEADLESS: '1',
                ...env
            } as Record<string, string>
        })
        const next = await relaunched.firstWindow()
        await waitForTerminals(next, 1)
        // The background echo lands after the prompt, which holds the temp folder's path: a long one wraps it, so rows are joined.
        await expect.poll(async () => (await termText(next, 's-daemon')).replace(/\n/g, ''), { timeout: 20_000 }).toContain('T409-WHILE-AWAY-5')
        const text = await termText(next, 's-daemon')
        // Every line, once, in order (cross review S3: first and last alone would pass with lines dropped or repeated).
        // The command line that printed them also holds `T409-LINE-$i` — only whole numbered lines count.
        const numbered = [...text.matchAll(/^T409-LINE-(\d+)$/gm)].map((m) => Number(m[1]))
        expect(numbered, 'history drawn once, every line in order').toEqual(Array.from({ length: LINES }, (_, i) => i + 1))
        expect(count(text, /T409-INIT-7/g), 'start command not typed again').toBe(1)
        expect(text, 'taken over, not restored from disk').not.toContain(RESTORED_MARKER)

        await writeToTerminal(next, 's-daemon', 'echo T409-PID-$$\r')
        await expect.poll(() => termText(next, 's-daemon'), { timeout: 10_000 }).toContain(`T409-PID-${shellPid}`)
        expect(alive(shellPid)).toBe(true)
        expect(fs.existsSync(hupFile)).toBe(false)

        // The test app's quit ends every terminal (as «Terminate All & Quit»): daemon and shell go too.
        await relaunched.close()
        relaunched = null
        await expect.poll(() => alive(shellPid), { timeout: 10_000 }).toBe(false)
        await expect.poll(() => alive(daemonPid), { timeout: 15_000 }).toBe(false)
    })

    test('with the switch off the shell stays the app\'s own child and no daemon starts', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t409-off-'))
        temps.push(dir)
        // The switch-off path even when the suite runs with every pty in the daemon (CLIMANAGER_TEST_PTY_DAEMON=1).
        ctx = await launchAppWithWorkspaces([{
            id: 'ws',
            name: 'T409OFF',
            path: dir,
            sessions: [{ id: 's-local', name: 'local shell' }]
        }], { env: { CLIMANAGER_HOME: path.join(dir, 'manager'), CODEX_HOME: path.join(dir, 'codex'), CLIMANAGER_TEST_PTY_DAEMON: '0' } })
        const pidFile = path.join(dir, 'shell-pid')
        await writeToTerminal(ctx.page, 's-local', `echo $$ > '${pidFile}'; echo T409-OFF-$((1+1))\r`)
        await expect.poll(() => termText(ctx!.page, 's-local'), { timeout: 20_000 }).toContain('T409-OFF-2')
        const shellPid = Number(fs.readFileSync(pidFile, 'utf8').trim())
        expect(parentOf(shellPid)).toBe(ctx.app.process().pid)
        expect(fs.existsSync(path.join(ctx.userDataDir, 'pty-daemon'))).toBe(false)
    })

    test('turning the switch on in Settings sends the next new session to the daemon; the open one stays', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t409-ui-'))
        temps.push(dir)
        const manager = path.join(dir, 'manager')
        ctx = await launchAppWithWorkspaces([{ id: 'ws', name: 'T409UI', path: dir, sessions: [{ id: 's-before', name: 'before' }] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            // The switch starts off even when the suite runs with every pty in the daemon (CLIMANAGER_TEST_PTY_DAEMON=1).
            env: { CLIMANAGER_HOME: manager, CODEX_HOME: path.join(dir, 'codex'), CLIMANAGER_TEST_PTY_DAEMON: '0' }
        })
        const { page } = ctx
        const appPid = ctx.app.process().pid!
        await page.locator('button[title^="Settings"]').first().click()
        const modal = page.locator('.w-\\[800px\\]')
        await modal.getByTestId('settings-category-terminal').click()
        const row = modal.locator('[data-setting="keep-sessions-across-restarts"]')
        await expect(row.locator('[data-preview-mark]'), 'carries the Preview mark (0022)').toHaveCount(1)
        const toggle = row.getByRole('switch', { name: 'Keep Sessions Across Restarts' })
        await expect(toggle).toHaveAttribute('aria-checked', 'false')
        await toggle.click()
        await expect(toggle).toHaveAttribute('aria-checked', 'true')
        if (process.env.T409_SHOTS) {
            fs.mkdirSync(process.env.T409_SHOTS, { recursive: true })
            await row.scrollIntoViewIfNeeded()
            await modal.screenshot({ path: path.join(process.env.T409_SHOTS, 'settings-terminal-keep-sessions.png') })
        }
        await page.getByRole('button', { name: 'Save', exact: true }).click()
        await expect.poll(() => {
            const config = JSON.parse(fs.readFileSync(path.join(ctx!.userDataDir, 'config.json'), 'utf8'))
            return config.settings?.keepSessionsAcrossRestarts
        }).toBe(true)

        const discovery = JSON.parse(fs.readFileSync(path.join(manager, 'control-api.json'), 'utf8'))
        const api = async (method: string, route: string, body?: unknown): Promise<any> => {
            const res = await fetch(discovery.url + route, {
                method,
                headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json' },
                body: body === undefined ? undefined : JSON.stringify(body)
            })
            return res.json()
        }
        const before = path.join(dir, 'pid-before')
        const after = path.join(dir, 'pid-after')
        await writeToTerminal(page, 's-before', `echo $$ > '${before}'\r`)
        const opened = await api('POST', '/v1/sessions', { path: dir, name: 'T409NEW' })
        const newId: string = opened.session?.id ?? opened.id
        expect(newId, JSON.stringify(opened)).toBeTruthy()
        await expect.poll(async () => (await api('POST', `/v1/sessions/${newId}/input`, { text: `echo $$ > '${after}'` })).ok ?? true, { timeout: 15_000 }).toBeTruthy()
        await expect.poll(() => fs.existsSync(after) && fs.existsSync(before), { timeout: 15_000 }).toBe(true)
        const beforePid = Number(fs.readFileSync(before, 'utf8').trim())
        const afterPid = Number(fs.readFileSync(after, 'utf8').trim())
        expect(parentOf(beforePid), 'a pty opened before the switch stays in the app').toBe(appPid)
        const daemonPid = parentOf(afterPid)
        leftovers.push(afterPid, daemonPid)
        expect(daemonPid, 'the new one is the daemon\'s child').not.toBe(appPid)
        expect(Number(fs.readFileSync(path.join(ctx.userDataDir, 'pty-daemon', 'daemon.pid'), 'utf8').split('\n')[0])).toBe(daemonPid)
    })
})

/**
 * The daemon on its own (no app window): the built out/main/ptyDaemon.js run as Electron-in-Node mode, driven by the
 * app's real client (PtyDaemonClient) and a raw socket for what the client never sends.
 */
test.describe('T409 pty daemon protocol', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const electronBinary = require('electron') as unknown as string
    const entry = path.join(APP_ROOT, 'out/main/ptyDaemon.js')
    const dirs: string[] = []
    const pids: number[] = []

    test.afterEach(() => {
        for (const pid of pids.splice(0)) {
            try {
                process.kill(pid, 'SIGKILL')
            } catch { /* gone */ }
        }
        for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
    })

    async function startClient(idleMs?: number) {
        const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t409p-'))
        dirs.push(userData)
        const testMode = process.env.CLIMANGER_TEST_USERDATA
        // The daemon reads its clocks in test mode only.
        if (idleMs) {
            process.env.CLIMANAGER_PTY_DAEMON_IDLE_MS = String(idleMs)
            process.env.CLIMANGER_TEST_USERDATA = userData
        }
        const client = new PtyDaemonClient(ptyDaemonPaths(userData), { execPath: electronBinary, entry })
        await client.ensure()
        delete process.env.CLIMANAGER_PTY_DAEMON_IDLE_MS
        if (testMode === undefined) delete process.env.CLIMANGER_TEST_USERDATA
        else process.env.CLIMANGER_TEST_USERDATA = testMode
        pids.push(client.daemon!.pid)
        return { client, userData, paths: ptyDaemonPaths(userData) }
    }

    function rawHello(socketPath: string, hello: object): Promise<any> {
        return new Promise((resolve, reject) => {
            const net = require('net') as typeof import('net')
            const s = net.connect(socketPath)
            let buf = ''
            s.setEncoding('utf8')
            s.on('data', (c: string) => {
                buf += c
                const i = buf.indexOf('\n')
                if (i >= 0) {
                    resolve(JSON.parse(buf.slice(0, i)))
                    s.destroy()
                }
            })
            s.on('error', reject)
            s.write(JSON.stringify(hello) + '\n')
        })
    }

    test('only this user, with the token and the same protocol, gets in', async () => {
        const { paths } = await startClient()
        expect(fs.statSync(paths.dir).mode & 0o777).toBe(0o700)
        expect(fs.statSync(paths.socket).mode & 0o777).toBe(0o600)
        expect(fs.statSync(paths.token).mode & 0o777).toBe(0o600)
        const token = fs.readFileSync(paths.token, 'utf8').trim()
        expect(await rawHello(paths.socket, { t: 'hello', token: 'wrong', protocol: PTY_DAEMON_PROTOCOL })).toMatchObject({ ok: false, error: 'token' })
        expect(await rawHello(paths.socket, { t: 'hello', token, protocol: 999 })).toMatchObject({ ok: false, error: 'protocol', protocol: PTY_DAEMON_PROTOCOL })
        expect(await rawHello(paths.socket, { t: 'hello', token, protocol: PTY_DAEMON_PROTOCOL })).toMatchObject({ ok: true, protocol: PTY_DAEMON_PROTOCOL })
    })

    test('a second client attaching mid-stream gets history then live output with no gap and no repeat', async () => {
        const { client, paths } = await startClient()
        const ticking = await client.spawn({
            id: 'tick', file: '/bin/sh', args: ['-c', 'i=0; while [ $i -lt 400 ]; do i=$((i+1)); echo "T409-TICK $i"; sleep 0.005; done; sleep 30'],
            cwd: os.tmpdir(), cols: 80, rows: 24, env: { PATH: '/usr/bin:/bin' }
        })
        expect(ticking.pid).toBeGreaterThan(0)
        await new Promise((resolve) => setTimeout(resolve, 400))
        // A new app: its own client on the same daemon, while the ticks keep coming.
        const second = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        const taken = await second.attach('tick')
        expect(taken?.attach.pid).toBe(ticking.pid)
        let live = ''
        taken!.pty.onData((data) => { live += data })
        await new Promise((resolve) => setTimeout(resolve, 300)) // output keeps arriving and is held
        taken!.pty.confirmAttached()
        await expect.poll(() => /T409-TICK 400\b/.test(live), { timeout: 15_000 }).toBe(true)
        const ticks = [...(taken!.attach.snapshot + live).matchAll(/T409-TICK (\d+)/g)].map((m) => Number(m[1]))
        expect(ticks[0]).toBe(1)
        expect(ticks.at(-1)).toBe(400)
        expect(ticks.length, 'each tick exactly once, in order').toBe(400)
        expect(ticks.every((n, i) => n === i + 1)).toBe(true)
        second.disconnect()
        client.shutdown()
    })

    test('a daemon with no terminal and no app exits by itself; one with a terminal stays', async () => {
        const { client } = await startClient(1500)
        const daemonPid = client.daemon!.pid
        const shell = await client.spawn({ id: 'stay', file: '/bin/sh', args: ['-c', 'sleep 60'], cwd: os.tmpdir(), cols: 80, rows: 24, env: { PATH: '/usr/bin:/bin' } })
        pids.push(shell.pid)
        client.disconnect()
        await new Promise((resolve) => setTimeout(resolve, 3500))
        expect(alive(daemonPid), 'a terminal keeps it').toBe(true)
        const again = new PtyDaemonClient(client.paths, { execPath: electronBinary, entry })
        expect((await again.list())?.map((t) => t.id)).toEqual(['stay'])
        const taken = await again.attach('stay')
        taken!.pty.kill()
        again.disconnect()
        await expect.poll(() => alive(daemonPid), { timeout: 10_000 }).toBe(false)
        expect(alive(shell.pid)).toBe(false)
    })
})
