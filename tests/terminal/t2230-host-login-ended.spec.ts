import { test, expect, type Page } from '@playwright/test'
import { spawn } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { PtyDaemonClient, ptyDaemonPaths } from '../../src/main/ptyDaemon/PtyDaemonClient'
import { APP_ROOT, closeApp, launchAppWithWorkspaces, type LaunchResult, resizeMainWindow } from './helpers'

/**
 * T2230 — the app finds a terminal host whose login has ended (fixtures/ended-login.py starts a real one that way): the
 * band, the phone and GET /v1/health say so, and its button ends everything, another Mac's session too, and reopens.
 * `T2230_SHOTS=<dir>` leaves `<T2230_LABEL>-<scene>.png`; `T2230_BEFORE=1` takes them on an older build and stops.
 */

const SHOTS = process.env.T2230_SHOTS
const LABEL = process.env.T2230_LABEL ?? 'after'
const BEFORE_ONLY = process.env.T2230_BEFORE === '1'
const OWNER = 'owner-t2230@example.com'
// eslint-disable-next-line @typescript-eslint/no-var-requires
const electronBinary = require('electron') as unknown as string
const ENDED_LOGIN = path.join(__dirname, 'fixtures/ended-login.py')

let ctx: LaunchResult | null = null
const dirs: string[] = []
const pids: number[] = []
test.afterEach(async () => {
    if (ctx) await closeApp(ctx).catch(() => undefined)
    ctx = null
    for (const pid of pids.splice(0)) try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

const alive = (pid: number): boolean => {
    try {
        process.kill(pid, 0)
        return true
    } catch {
        return false
    }
}

async function startHost(userData: string, loginEnded: boolean): Promise<void> {
    const paths = ptyDaemonPaths(userData)
    const entry = path.join(APP_ROOT, 'out/main/ptyDaemon.js')
    fs.mkdirSync(paths.dir, { recursive: true, mode: 0o700 })
    fs.mkdirSync(path.dirname(paths.socket), { recursive: true, mode: 0o700 })
    const log = fs.openSync(paths.log, 'a', 0o600)
    const [file, args] = loginEnded ? ['/usr/bin/python3', [ENDED_LOGIN, electronBinary, entry]] : [electronBinary, [entry]]
    spawn(file, args, {
        detached: true,
        stdio: ['ignore', log, log],
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', CLIMANGER_TEST_USERDATA: userData, CLIMANAGER_PTY_DAEMON_DIR: paths.dir, CLIMANAGER_PTY_DAEMON_SOCKET: paths.socket }
    }).unref()
    fs.closeSync(log)
    await expect.poll(() => fs.existsSync(paths.token), { timeout: 20_000 }).toBe(true)
    const client = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
    await client.ensure()
    const shell = { file: '/bin/sh', args: ['-c', 'exec sleep 600'], cwd: os.tmpdir(), cols: 80, rows: 24, env: { PATH: '/usr/bin:/bin' } }
    const own = await client.spawn({ id: 's-t2230-build', ...shell })
    const others = await client.spawn({ id: 's-t2230-theirs', ...shell, meta: { name: 'Their session', from: 'Other Mac' } })
    pids.push(client.daemon!.pid, own.pid, others.pid)
    client.disconnect()
}

async function launch(loginEnded: boolean): Promise<{ c: LaunchResult; home: string; daemonPid: number; othersPid: number }> {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t2230-'))
    dirs.push(home)
    const tailscale = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(tailscale, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w-t2230', name: 'Shop', path: home, sessions: [{ id: 's-t2230-build', name: 'Checkout build' }, { id: 's-t2230-plan', name: 'Plan' }] }],
        {
            settings: { keepSessionsAcrossRestarts: true, controlApi: { enabled: true, port: 0 }, phone: { enabled: true, port: 0 }, showHomeWorkspace: false },
            env: { CLIMANAGER_HOME: path.join(home, 'clim'), CLIMANAGER_PHONE_TAILSCALE_STATUS: tailscale },
            beforeLaunch: (userData) => startHost(userData, loginEnded)
        }
    )
    await resizeMainWindow(ctx.app, 1200, 800)
    return { c: ctx, home, daemonPid: pids[0], othersPid: pids[2] }
}

async function hostLoginInHealth(home: string): Promise<string> {
    const { url, token } = JSON.parse(fs.readFileSync(path.join(home, 'clim/control-api.json'), 'utf8')) as { url: string; token: string }
    const answer = await fetch(`${url}/v1/health`, { headers: { Authorization: `Bearer ${token}` } })
    return (await answer.json()).terminalHostLogin
}

async function openPhone(c: LaunchResult): Promise<Page> {
    await expect.poll(() => c.page.evaluate(() => window.api.getPhoneState().then((s) => s.running)), { timeout: 15_000 }).toBe(true)
    const port = (await c.page.evaluate(() => window.api.getPhoneState())).port
    const opened = c.app.waitForEvent('window')
    await c.app.evaluate(({ BrowserWindow, session }, o) => {
        session.fromPartition('t2230-phone').webRequest.onBeforeSendHeaders((details, callback) => {
            callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } })
        })
        const win = new BrowserWindow({ width: 390, height: 844, useContentSize: true, show: false, webPreferences: { partition: 't2230-phone', backgroundThrottling: false } })
        void win.loadURL(o.url)
    }, { url: `http://127.0.0.1:${port}/`, owner: OWNER })
    const phone = await opened
    await expect(phone.locator('[data-session-id="s-t2230-plan"]').first()).toBeVisible({ timeout: 20_000 })
    return phone
}

async function shot(page: Page, scene: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(500)
    await page.screenshot({ path: path.join(SHOTS, `${LABEL}-${scene}.png`) })
}

test('T2230 app: a terminal host of an ended login is named, and «End all and reopen» ends it', async () => {
    test.setTimeout(120_000)
    const { c, home, daemonPid, othersPid } = await launch(true)
    const band = c.page.getByTestId('host-login-ended')
    if (BEFORE_ONLY) {
        await c.page.waitForTimeout(6_000)
        await shot(c.page, 'mac-1200')
        return shot(await openPhone(c), 'phone-390')
    }
    await expect(band).toBeVisible({ timeout: 30_000 })
    await expect(c.page.getByTestId('host-login-working')).toHaveText('None of them is working now.')
    expect(await hostLoginInHealth(home)).toBe('ended')
    await shot(c.page, 'mac-1200')
    const told = () => c.page.evaluate(() => window.api.getInbox().then((rows) => rows.map((row) => [row.sessionId, row.text])))
    expect(await told()).toEqual([['about-mac_this', expect.stringContaining('was logged out while its sessions kept running')]])
    const phone = await openPhone(c)
    await expect(phone.getByTestId('phone-host-login-ended')).toBeVisible()
    await shot(phone, 'phone-390')
    await phone.close()

    const reopened = path.join(home, 'reopened')
    await c.app.evaluate(({ app, dialog }, file) => {
        const g = globalThis as unknown as { __answer: string; __asked: string[] }
        g.__answer = 'Cancel'
        g.__asked = []
        dialog.showMessageBox = (async (...args: unknown[]) => {
            const box = args[args.length - 1] as { buttons: string[]; detail: string }
            g.__asked.push(box.detail)
            return { response: box.buttons.indexOf(g.__answer), checkboxChecked: false }
        }) as unknown as typeof dialog.showMessageBox
        app.relaunch = () => process.getBuiltinModule('fs').writeFileSync(file, 'yes')
    }, reopened)
    await c.page.getByTestId('host-login-reopen').click()
    await expect.poll(() => c.app.evaluate(() => (globalThis as unknown as { __asked: string[] }).__asked)).toHaveLength(1)
    const [said] = await c.app.evaluate(() => (globalThis as unknown as { __asked: string[] }).__asked)
    expect(said).toContain('3 sessions end.')
    expect(said).toContain('1 session that other Macs opened here ends too.')
    expect(alive(daemonPid) && alive(othersPid), 'Cancel ends nothing').toBe(true)

    const gone = new Promise((resolve) => c.app.process().once('exit', resolve))
    await c.app.evaluate(() => { (globalThis as unknown as { __answer: string }).__answer = 'End All and Reopen' })
    await c.page.getByTestId('host-login-reopen').click()
    await gone
    expect(fs.existsSync(reopened)).toBe(true)
    await expect.poll(() => alive(daemonPid) || alive(othersPid), { timeout: 15_000 }).toBe(false)
})

test('T2230 what the host is asked is no session, while it runs too', async () => {
    test.skip(BEFORE_ONLY)
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t2230-ask-'))
    dirs.push(userData)
    await startHost(userData, false)
    const client = new PtyDaemonClient(ptyDaemonPaths(userData), { execPath: electronBinary, entry: path.join(APP_ROOT, 'out/main/ptyDaemon.js') })
    await client.ensure()
    const asked = client.outputOf('/bin/sh', ['-c', 'sleep 1; echo heard'])
    const ids = ['s-t2230-build', 's-t2230-theirs']
    for (const list of [() => client.list(), () => client.listIfListening(), () => client.listForTakeover()]) {
        expect(((await list()) as Array<{ id: string }>).map(({ id }) => id).sort()).toEqual(ids)
    }
    expect(await asked).toBe('heard')
    expect(await client.outputOf('/bin/sh', ['-c', 'echo no; exit 3'])).toBeNull()
    client.disconnect()
    expect(await client.outputOf('/bin/sh', ['-c', 'echo late'])).toBeNull()
})

test('T2230 app: a terminal host of this login says nothing', async () => {
    test.skip(BEFORE_ONLY)
    const { c, home } = await launch(false)
    await expect.poll(() => hostLoginInHealth(home), { timeout: 30_000 }).toBe('ok')
    await expect(c.page.getByTestId('host-login-ended')).toHaveCount(0)
    const phone = await openPhone(c)
    await expect(phone.getByTestId('phone-host-login-ended')).toHaveCount(0)
})
