import { test, expect } from '@playwright/test'
import fs from 'fs'
import { sandbox } from './fixtures/fake-ssh-host'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, chooseSidebarView, saveMetrics, type LaunchResult, APP_ROOT } from './helpers'

/**
 * T804 — decision 0030 (the person, 2026-12-21): every Mac shows every Mac's sessions; a Mac it cannot reach is shown as
 * of its last answer, read only. Two real apps as T481: the «Mini» (its daemon, «Sessions from other Macs») and the
 * «MacBook» (host entry «Open new sessions in CLI Manager», the Mini's API and daemon through the fake ssh).
 *  ① a Mini session held by its app (its daemon switch turned off) is a read-only list row on the MacBook, from the copy
 *    kept in userData/host-catalog/<hostId>.json (0600);
 *  ② the Mini stops answering (its app and daemon frozen, as a Mac asleep): the rows stay, dimmed, «Can't reach Mini ·
 *    as of …», the session shows its last screen under the band with Retry, input is refused;
 *  ③ the Mini answers again: cleared, the same sessions, nothing taken over.
 * Fails on the code before 0030: no list row, no mark.
 */

// eslint-disable-next-line @typescript-eslint/no-var-requires
const electronBinary = require('electron') as unknown as string
const bridgeEntry = path.join(APP_ROOT, 'out/main/ptyDaemonBridge.js')
const q = (text: string): string => `'${text.replace(/'/g, `'\\''`)}'`
const SHOTS = process.env.T804_SHOTS
const LABEL = process.env.T804_LABEL ?? 'after'
/** An older build: the same steps, captured, nothing asserted (for the before/after review). */
const BEFORE = process.env.T804_BEFORE === '1'

type Api = <T = any>(method: string, route: string, body?: unknown) => Promise<{ status: number; json: T }>

async function controlApi(home: string): Promise<Api> {
    const file = path.join(home, 'control-api.json')
    await expect.poll(() => fs.existsSync(file), { timeout: 15_000 }).toBe(true)
    const discovery = JSON.parse(fs.readFileSync(file, 'utf-8')) as { url: string; token: string }
    return async (method, route, body) => {
        const res = await fetch(discovery.url + route, {
            method,
            headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't804' },
            body: body === undefined ? undefined : JSON.stringify(body)
        })
        const text = await res.text()
        return { status: res.status, json: text ? JSON.parse(text) : null }
    }
}

const storedSessions = (userDataDir: string): any[] => {
    const config = JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8'))
    return (config.workspaces as Array<{ sessions: any[] }>).flatMap((w) => w.sessions ?? [])
}

async function shot(page: LaunchResult['page'], name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.screenshot({ path: path.join(SHOTS, `t804-${name}-${LABEL}.png`) })
}

test.describe('T804 every Mac shows every Mac\'s sessions', () => {
    const apps: LaunchResult[] = []
    const temps: string[] = []
    const frozen: number[] = []
    const pids: number[] = []
    const temp = (prefix: string): string => {
        const made = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
        temps.push(made)
        return made
    }

    test.afterEach(async () => {
        for (const pid of frozen.splice(0)) {
            try {
                process.kill(pid, 'SIGCONT')
            } catch { /* gone */ }
        }
        for (const ctx of apps.splice(0)) await closeApp(ctx).catch(() => undefined)
        for (const pid of pids.splice(0)) {
            try {
                process.kill(pid, 'SIGKILL')
            } catch { /* gone */ }
        }
        for (const made of temps.splice(0)) fs.rmSync(made, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    })

    test('a session the daemon cannot give is a list row; a host that stops answering stays in view, read only, until it answers', async () => {
        test.setTimeout(360_000)
        const box = sandbox({ tmux: false, apiForward: true })
        temps.push(box.root)
        const miniApi = path.join(box.home, '.climanager')
        const mini = await launchAppWithWorkspaces([{ id: 'ws-mini', path: temp('climanager-t804-mini-ws-'), name: 'Mini work', sessions: [{ id: 'mini-seed', name: 'Mini seed' }] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { HOME: box.home, CLIMANAGER_HOME: miniApi, CLIMANAGER_TEST_PTY_DAEMON: '1', CLIMANAGER_TEST_FOREIGN_SESSIONS_MS: '500' },
            config: { sessionsFromOtherMacs: { enabled: true } }
        })
        apps.push(mini)
        const pidFile = path.join(mini.userDataDir, 'pty-daemon', 'daemon.pid')
        await expect.poll(() => fs.existsSync(pidFile), { timeout: 15_000 }).toBe(true)
        const daemonPid = Number(fs.readFileSync(pidFile, 'utf8').split('\n')[0])
        pids.push(daemonPid)
        const miniCall = await controlApi(miniApi)

        const inDaemon = await miniCall('POST', '/v1/sessions', { workspaceId: 'ws-mini', name: 'Daemon held' })
        expect(inDaemon.status, JSON.stringify(inDaemon.json)).toBe(200)
        const daemonId = inDaemon.json.session.id as string
        // the Mini's daemon switch off: its next session is held by its app, which no other Mac can attach to
        expect((await miniCall('PATCH', '/v1/settings', { keepSessionsAcrossRestarts: false })).status).toBe(200)
        const inApp = await miniCall('POST', '/v1/sessions', { workspaceId: 'ws-mini', name: 'App held' })
        expect(inApp.status, JSON.stringify(inApp.json)).toBe(200)
        const appId = inApp.json.session.id as string
        expect((await miniCall('POST', `/v1/sessions/${appId}/input`, { text: 'echo T804-APP-LINE', submit: true })).status).toBe(200)

        const macHome = temp('climanager-t804-mac-home-')
        const macApi = temp('climanager-t804-mac-api-')
        const bridge = `HOME=${q(box.home)} ELECTRON_RUN_AS_NODE=1 exec ${q(electronBinary)} ${q(bridgeEntry)} --user-data ${q(mini.userDataDir)}`
        const mac = await launchAppWithWorkspaces([{ id: 'ws-mac', path: temp('climanager-t804-mac-ws-'), name: 'MacBook work', sessions: [{ id: 'mac-own', name: 'MacBook own' }] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { HOME: macHome, CLIMANAGER_HOME: macApi, CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh'), CLIMANAGER_TEST_REMOTE_BRIDGE: bridge, CLIMANAGER_TEST_FOREIGN_SESSIONS_MS: '500' },
            config: { remoteHosts: [{ id: 'h-mini', name: 'Mini', target: 'mini-host', enabled: true, runsCliManager: true, createdAt: 1 }] }
        })
        apps.push(mac)
        const macCall = await controlApi(macApi)
        await chooseSidebarView(mac.page, 'list')

        // ① the daemon one is a session here; the app-held one is a list row only
        await expect.poll(() => storedSessions(mac.userDataDir).find((s) => s.id === daemonId)?.remote?.hostOwned ?? null, { timeout: 20_000 }).toBe(true)
        if (BEFORE) {
            await mac.page.waitForTimeout(6000)
            await shot(mac.page, 'list-row')
            for (const pid of [mini.app.process().pid!, daemonPid]) {
                process.kill(pid, 'SIGSTOP')
                frozen.push(pid)
            }
            await mac.page.waitForTimeout(45_000)
            await mac.page.locator(`[data-session-item="${daemonId}"]`).first().click()
            await mac.page.waitForTimeout(2000)
            await shot(mac.page, 'unreachable')
            return
        }
        const section = mac.page.locator('[data-sidebar-host-catalog]')
        const appRow = section.locator(`[data-host-catalog-row="${appId}"]`)
        await expect(appRow).toBeVisible({ timeout: 20_000 })
        await expect(appRow).toContainText('App held')
        expect(storedSessions(mac.userDataDir).some((s) => s.id === appId)).toBe(false)
        await expect(section.locator(`[data-host-catalog-row="${daemonId}"]`)).toHaveCount(0)
        await expect(section.locator('[data-host-catalog-row="mini-seed"]')).toHaveCount(0)
        // slice 5: every Mac's rows in one store, keyed by owner and versioned by it
        const copyFile = path.join(mac.userDataDir, 'host-catalog', 'store.json')
        expect(fs.statSync(copyFile).mode & 0o777).toBe(0o600)
        expect(fs.statSync(path.dirname(copyFile)).mode & 0o777).toBe(0o700)
        const copy = JSON.parse(fs.readFileSync(copyFile, 'utf8')).store
        const miniRows = (copy.rows as any[]).filter((row) => row.owner !== copy.me.id && !row.deleted)
        expect(miniRows.map((s: any) => s.id)).toEqual(expect.arrayContaining([daemonId, appId, 'mini-seed']))
        expect(Object.keys(miniRows[0]).sort()).toEqual(['awaitingInput', 'bot', 'from', 'id', 'lastLine', 'lastOutputAt', 'name', 'openedBy', 'owner', 'role', 'seq', 'sessionFolder', 'state', 'tags', 'version', 'via', 'workspaceName'])
        await appRow.locator('button').first().click()
        await expect(appRow.locator('[data-host-catalog-note]')).toContainText('CLI Manager on Mini holds this one itself')
        await expect(section.locator('[data-host-unreachable-label]')).toHaveCount(0)
        await shot(mac.page, 'list-row')

        // ② the Mini stops answering: its app and its daemon frozen
        const miniPid = mini.app.process().pid!
        for (const pid of [miniPid, daemonPid]) {
            process.kill(pid, 'SIGSTOP')
            frozen.push(pid)
        }
        const daemonRow = mac.page.locator(`[data-session-item="${daemonId}"]`).first()
        await expect(daemonRow.locator('[data-host-unreachable="true"]').first()).toBeAttached({ timeout: 60_000 })
        await expect(daemonRow.locator('[data-session-host][data-host-unreachable="true"]')).toContainText('as of')
        await expect(section.locator('[data-host-catalog-host="h-mini"] [data-host-unreachable-label]')).toContainText("Can't reach · as of")
        await expect(appRow).toBeVisible()
        expect(storedSessions(mac.userDataDir).some((s) => s.id === daemonId)).toBe(true)
        await daemonRow.click()
        const band = mac.page.locator('[data-host-unreachable-bar]')
        await expect(band).toBeVisible({ timeout: 10_000 })
        await expect(band).toContainText("Can't reach Mini · as of")
        await expect(band.locator('[data-host-retry]')).toBeVisible()
        const refused = await macCall('POST', `/v1/sessions/${daemonId}/input`, { text: 'echo should-not-run', submit: true })
        expect(refused.status).toBe(409)
        expect(refused.json.error.code ?? refused.json.error).toBe('remote_disconnected')
        expect(JSON.stringify(refused.json)).toContain("Can't reach Mini")
        await shot(mac.page, 'unreachable')
        // the same mark on the Board card (Board and Map draw the host mark of the sidebar row)
        await mac.page.getByTestId('sidebar-view-menu').click()
        await mac.page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="board"]').click()
        await expect(mac.page.locator(`[data-board-card="${daemonId}"] [data-host-unreachable="true"]`)).toHaveAttribute('title', /as of/, { timeout: 10_000 })
        await shot(mac.page, 'board')
        await mac.page.locator('[data-page-tab-close="app:board"]').click()
        await daemonRow.click()
        await expect(band).toBeVisible({ timeout: 10_000 })

        // Retry while it still does not answer: asks now, the band stays
        await band.locator('[data-host-retry]').click()
        await expect(band.locator('[data-host-retry]')).toHaveText('Trying…')
        await expect(band).toBeVisible()

        // ③ it answers again: cleared, the same sessions here, nothing taken over
        for (const pid of frozen.splice(0)) process.kill(pid, 'SIGCONT')
        await expect(band).toHaveCount(0, { timeout: 60_000 })
        await expect(daemonRow.locator('[data-host-unreachable="true"]')).toHaveCount(0)
        await expect(section.locator('[data-host-unreachable-label]')).toHaveCount(0)
        expect(storedSessions(mac.userDataDir).find((s) => s.id === daemonId)?.remote?.hostOwned).toBe(true)
        expect(storedSessions(mac.userDataDir).some((s) => s.id === appId)).toBe(false)
        await shot(mac.page, 'back')
    })
})

/**
 * HOST_CATALOG_PERF=1 (about 3 minutes, either build — `CLIMANAGER_TEST_APP_ROOT` for the old one): the MacBook's window,
 * the real 10 s rounds, one minute with nothing changing on the Mini, one with a line printed there every 10 s. Counts
 * the catalog's IPC to the window, React commits, App renders (0 expected) and «OTHER MACS» host group renders.
 * results/<METRICS_LABEL>/t804-host-catalog-window.json.
 */
const RENDER_HOOK = `(() => {
    const PERFORMED_WORK = 1
    const stats = { commits: 0, appRenders: 0, hostGroupRenders: 0, ipc: 0 }
    const lastGroup = new Map()
    let lastApp = null
    window.__perfRenders = stats
    window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
        supportsFiber: true,
        renderers: new Map(),
        inject(renderer) { const id = this.renderers.size + 1; this.renderers.set(id, renderer); return id },
        onScheduleFiberRoot() {},
        onCommitFiberRoot(_id, root) {
            stats.commits++
            const stack = [root.current]
            let sawApp = false
            while (stack.length) {
                const fiber = stack.pop()
                if (!fiber) continue
                const props = fiber.memoizedProps
                if (fiber.tag === 0 && !sawApp) {
                    sawApp = true
                    if (fiber !== lastApp && (fiber.flags & PERFORMED_WORK)) stats.appRenders++
                    lastApp = fiber
                }
                if (props && props.host && typeof props.host.hostId === 'string' && 'collapsed' in props && fiber.tag === 0) {
                    const key = props.host.hostId
                    if (lastGroup.get(key) !== fiber && (fiber.flags & PERFORMED_WORK)) stats.hostGroupRenders++
                    lastGroup.set(key, fiber)
                }
                if (fiber.sibling) stack.push(fiber.sibling)
                if (fiber.child) stack.push(fiber.child)
            }
        },
        onPostCommitFiberRoot() {},
        onCommitFiberUnmount() {},
        checkDCE() {},
        isDisabled: false
    }
})()`

test.describe('T804 the window while lists come in (opt-in)', () => {
    test.skip(process.env.HOST_CATALOG_PERF !== '1', 'opt-in: HOST_CATALOG_PERF=1')
    const apps: LaunchResult[] = []
    const temps: string[] = []
    const pids: number[] = []
    test.afterEach(async () => {
        for (const ctx of apps.splice(0)) await closeApp(ctx).catch(() => undefined)
        for (const pid of pids.splice(0)) {
            try {
                process.kill(pid, 'SIGKILL')
            } catch { /* gone */ }
        }
        for (const made of temps.splice(0)) fs.rmSync(made, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    })

    test('IPC and sidebar renders a minute: nothing changes · a line every 10 s', async () => {
        test.setTimeout(420_000)
        const temp = (prefix: string): string => {
            const made = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
            temps.push(made)
            return made
        }
        const box = sandbox({ tmux: false, apiForward: true })
        temps.push(box.root)
        const miniApi = path.join(box.home, '.climanager')
        const mini = await launchAppWithWorkspaces([{ id: 'ws-mini', path: temp('climanager-t804p-mini-ws-'), name: 'Mini work', sessions: [] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { HOME: box.home, CLIMANAGER_HOME: miniApi }
        })
        apps.push(mini)
        const miniCall = await controlApi(miniApi)
        const ids: string[] = []
        for (let i = 0; i < 20; i += 1) {
            const made = await miniCall('POST', '/v1/sessions', { workspaceId: 'ws-mini', name: `Mini ${i}` })
            expect(made.status).toBe(200)
            ids.push(made.json.session.id)
        }
        const mac = await launchAppWithWorkspaces([{ id: 'ws-mac', path: temp('climanager-t804p-mac-ws-'), name: 'MacBook work', sessions: [{ id: 'mac-own', name: 'MacBook own' }] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { HOME: temp('climanager-t804p-mac-home-'), CLIMANAGER_HOME: temp('climanager-t804p-mac-api-'), CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh') },
            config: { remoteHosts: [{ id: 'h-mini', name: 'Mini', target: 'mini-host', enabled: true, runsCliManager: true, createdAt: 1 }] }
        })
        apps.push(mac)
        await mac.app.context().addInitScript(RENDER_HOOK)
        await mac.page.reload()
        await chooseSidebarView(mac.page, 'list')
        await expect(mac.page.locator(`[data-host-catalog-row="${ids[0]}"]`)).toBeVisible({ timeout: 40_000 })
        await mac.page.evaluate(() => {
            const stats = (window as unknown as { __perfRenders: Record<string, number> }).__perfRenders
            ;(window as unknown as { api: { onHostCatalog(cb: () => void): void } }).api.onHostCatalog(() => { stats.ipc++ })
        })
        const reset = () => mac.page.evaluate(() => { const s = (window as unknown as { __perfRenders: Record<string, number> }).__perfRenders; for (const k of Object.keys(s)) s[k] = 0 })
        const read = () => mac.page.evaluate(() => ({ ...(window as unknown as { __perfRenders: Record<string, number> }).__perfRenders }))
        const WINDOW_MS = 60_000
        await mac.page.waitForTimeout(12_000)
        await reset()
        await mac.page.waitForTimeout(WINDOW_MS)
        const steady = await read()
        await reset()
        for (let i = 0; i < 6; i += 1) {
            await miniCall('POST', `/v1/sessions/${ids[0]}/input`, { text: `echo T804-TICK-${i}`, submit: true })
            await mac.page.waitForTimeout(WINDOW_MS / 6)
        }
        const changing = await read()
        const result = { build: APP_ROOT, sessionsOnMini: ids.length, windowMs: WINDOW_MS, steady, oneLineEvery10s: changing }
        saveMetrics('t804-host-catalog-window', result)
        console.log(`[T804-PERF] ${JSON.stringify(result)}`)
        expect(steady.appRenders).toBe(0)
    })
})
