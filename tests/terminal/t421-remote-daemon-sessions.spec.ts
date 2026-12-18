import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, termText, type LaunchResult, APP_ROOT } from './helpers'

/**
 * T421 — a remote session in another Mac's CLI Manager (decision 0024, slices 2–3), with two real apps on this Mac:
 * the «Mini» app (Settings › Remote hosts «Sessions from other Macs» on) and the «MacBook» app, whose host entry says
 * «Open new sessions in CLI Manager». The MacBook reaches the Mini's daemon through the built bridge run by `sh -c`
 * (CLIMANAGER_TEST_REMOTE_BRIDGE — what `ssh <host> <bridge>` gives), so the «host» is this Mac and its pids are real.
 */

// eslint-disable-next-line @typescript-eslint/no-var-requires
const electronBinary = require('electron') as unknown as string
const bridgeEntry = path.join(APP_ROOT, 'out/main/ptyDaemonBridge.js')

const q = (text: string): string => `'${text.replace(/'/g, `'\\''`)}'`
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
/** Screen lines joined back where the terminal wrapped them (a wrapped line's last cell reads as `·`). */
const flat = (text: string): string => text.replace(/·/g, ' ').replace(/\n/g, '')

function alive(pid: number): boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch {
        return false
    }
}

type Api = <T = any>(method: string, route: string, body?: unknown) => Promise<{ status: number; json: T }>

async function controlApi(home: string): Promise<Api> {
    const file = path.join(home, 'control-api.json')
    await expect.poll(() => fs.existsSync(file), { timeout: 15_000 }).toBe(true)
    const discovery = JSON.parse(fs.readFileSync(file, 'utf-8')) as { url: string; token: string }
    return async (method, route, body) => {
        const res = await fetch(discovery.url + route, {
            method,
            headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't421' },
            body: body === undefined ? undefined : JSON.stringify(body)
        })
        const text = await res.text()
        return { status: res.status, json: text ? JSON.parse(text) : null }
    }
}

const stored = (userDataDir: string): { sessions: any[]; folders: any[] } => {
    const config = JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8'))
    return { sessions: (config.workspaces as Array<{ sessions: any[] }>).flatMap((w) => w.sessions ?? []), folders: config.sessionFolders ?? [] }
}

test.describe('T421 remote sessions in another Mac\'s CLI Manager', () => {
    const apps: LaunchResult[] = []
    const temps: string[] = []
    const daemonPids: number[] = []
    const shellPids: number[] = []
    const temp = (prefix: string): string => {
        const made = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
        temps.push(made)
        return made
    }

    test.afterEach(async () => {
        for (const ctx of apps.splice(0)) await closeApp(ctx).catch(() => undefined)
        for (const pid of [...shellPids.splice(0), ...daemonPids.splice(0)]) {
            try {
                process.kill(pid, 'SIGKILL')
            } catch { /* gone */ }
        }
        for (const made of temps.splice(0)) fs.rmSync(made, { recursive: true, force: true })
    })

    test('the MacBook opens a session in the Mini\'s daemon; the Mini shows and drives it; each side quitting leaves it running', async () => {
        test.setTimeout(240_000)
        const miniHome = temp('climanager-t421-mini-home-')
        const miniApi = temp('climanager-t421-mini-api-')
        const mini = await launchAppWithWorkspaces([{ id: 'ws-mini', path: temp('climanager-t421-mini-ws-'), name: 'Mini work', sessions: [{ id: 'mini-own', name: 'Mini own' }] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { HOME: miniHome, CLIMANAGER_HOME: miniApi, CLIMANAGER_TEST_FOREIGN_SESSIONS_MS: '500' },
            config: { sessionsFromOtherMacs: { enabled: true } }
        })
        apps.push(mini)
        // the switch alone starts the Mini's daemon (its own terminal stays in the app)
        const pidFile = path.join(mini.userDataDir, 'pty-daemon', 'daemon.pid')
        await expect.poll(() => fs.existsSync(pidFile), { timeout: 15_000 }).toBe(true)
        const daemonPid = Number(fs.readFileSync(pidFile, 'utf8').split('\n')[0])
        daemonPids.push(daemonPid)
        const miniCall = await controlApi(miniApi)

        const macHome = temp('climanager-t421-mac-home-')
        const macApi = temp('climanager-t421-mac-api-')
        // ssh lands in the host's home: the bridge runs with the Mini's HOME
        const bridge = `HOME=${q(miniHome)} ELECTRON_RUN_AS_NODE=1 exec ${q(electronBinary)} ${q(bridgeEntry)} --user-data ${q(mini.userDataDir)}`
        const mac = await launchAppWithWorkspaces([{ id: 'ws-mac', path: temp('climanager-t421-mac-ws-'), name: 'MacBook work', sessions: [{ id: 'mac-own', name: 'MacBook own' }] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { HOME: macHome, CLIMANAGER_HOME: macApi, CLIMANAGER_TEST_REMOTE_BRIDGE: bridge },
            config: { remoteHosts: [{ id: 'h-mini', name: 'Mini', target: 'mini-host', enabled: true, runsCliManager: true, createdAt: 1 }] }
        })
        apps.push(mac)
        const macCall = await controlApi(macApi)

        // ① the MacBook opens it: the session says where it runs, and its shell is the Mini daemon's child
        const opened = await macCall('POST', '/v1/sessions', { workspaceId: 'ws-mac', host: 'Mini', name: '배포 점검' })
        expect(opened.status, JSON.stringify(opened.json)).toBe(200)
        expect(opened.json.session.remote.runsIn).toBe('cli-manager')
        const id = opened.json.session.id as string
        expect(opened.json.terminalStarted).toBe(true)
        expect(stored(mac.userDataDir).sessions.find((s) => s.id === id)?.remote).toMatchObject({ host: 'mini-host', hostId: 'h-mini', via: 'daemon' })
        const macTail = async (sessionId = id): Promise<string> => (await macCall('GET', `/v1/sessions/${sessionId}/output?mode=tail`)).json?.lines?.join('\n') ?? ''
        const miniTail = async (sessionId = id): Promise<string> => (await miniCall('GET', `/v1/sessions/${sessionId}/output?mode=tail`)).json?.lines?.join('\n') ?? ''
        const typed = await macCall('POST', `/v1/sessions/${id}/input`, { text: 'echo FROM-MAC-$((40+2)) PID=$$ HOME=$HOME', submit: true })
        expect(typed.status, JSON.stringify(typed.json)).toBe(200)
        await expect.poll(() => macTail(), { timeout: 15_000 }).toContain('FROM-MAC-42')
        const shellPid = Number(/PID=(\d+)/.exec(await macTail())![1])
        shellPids.push(shellPid)
        expect(alive(shellPid)).toBe(true)
        // the host's environment: the Mini's HOME, not the MacBook's
        expect(flat(await macTail())).toContain(`HOME=${miniHome}`)
        // the MacBook's own terminal is still on the MacBook
        expect(stored(mac.userDataDir).sessions.find((s) => s.id === 'mac-own')?.remote).toBeUndefined()

        // ② the Mini shows it under the same id, in «From other Macs», and types into the same shell
        await expect.poll(() => stored(mini.userDataDir).sessions.find((s) => s.id === id)?.fromOtherMac?.from ?? null, { timeout: 15_000 }).not.toBeNull()
        const shown = stored(mini.userDataDir).sessions.find((s) => s.id === id)
        expect(shown.name).toBe('배포 점검')
        expect(shown.aiControl).toBeUndefined()
        expect(stored(mini.userDataDir).folders.find((f: any) => f.id === shown.sessionFolderId)?.name).toBe('From other Macs')
        await expect.poll(() => miniTail(), { timeout: 15_000 }).toContain('FROM-MAC-42')
        expect((await miniCall('POST', `/v1/sessions/${id}/input`, { text: 'echo FROM-MINI-$((6*7))', submit: true })).status).toBe(200)
        await expect.poll(() => macTail(), { timeout: 10_000 }).toContain('FROM-MINI-42')

        // ③ a second one, ended by the MacBook: its shell ends on the Mini, and the Mini's app lets go of it
        const second = await macCall('POST', '/v1/sessions', { workspaceId: 'ws-mac', host: 'Mini', name: 'second' })
        const secondId = second.json.session.id as string
        expect((await macCall('POST', `/v1/sessions/${secondId}/input`, { text: 'echo PID=$$', submit: true })).status).toBe(200)
        await expect.poll(() => macTail(secondId), { timeout: 15_000 }).toMatch(/PID=\d+/)
        const secondPid = Number(/PID=(\d+)/.exec(await macTail(secondId))![1])
        await expect.poll(() => stored(mini.userDataDir).sessions.some((s) => s.id === secondId), { timeout: 15_000 }).toBe(true)
        expect((await macCall('DELETE', `/v1/sessions/${secondId}`)).status).toBe(200)
        await expect.poll(() => alive(secondPid), { timeout: 10_000 }).toBe(false)
        await expect.poll(() => stored(mini.userDataDir).sessions.some((s) => s.id === secondId), { timeout: 15_000 }).toBe(false)

        // ④ closing it on the Mini only lets go: the MacBook keeps typing, and it is not shown again
        expect((await miniCall('DELETE', `/v1/sessions/${id}`)).status).toBe(200)
        await sleep(1_500)
        expect(stored(mini.userDataDir).sessions.some((s) => s.id === id)).toBe(false)
        expect(alive(shellPid)).toBe(true)
        expect((await macCall('POST', `/v1/sessions/${id}/input`, { text: 'echo STILL-$((1+2))', submit: true })).status).toBe(200)
        await expect.poll(() => macTail(), { timeout: 10_000 }).toContain('STILL-3')

        // ⑤ the Mini's app quits: its own shell ends, the MacBook's runs on in the daemon
        await mini.app.close()
        apps.splice(apps.indexOf(mini), 1)
        await sleep(800)
        expect(alive(daemonPid)).toBe(true)
        expect(alive(shellPid)).toBe(true)
        expect((await macCall('POST', `/v1/sessions/${id}/input`, { text: 'echo AFTER-MINI-QUIT', submit: true })).status).toBe(200)
        await expect.poll(() => macTail(), { timeout: 10_000 }).toContain('AFTER-MINI-QUIT')

        // ⑥ the MacBook's app quits too: nothing is ended on the host
        await closeApp(mac)
        apps.splice(apps.indexOf(mac), 1)
        await sleep(800)
        expect(alive(shellPid)).toBe(true)
        fs.rmSync(mini.userDataDir, { recursive: true, force: true })
    })

    test('a host without the daemon running: one line in the terminal, no shell on this Mac, Enter tries again', async () => {
        test.setTimeout(120_000)
        const emptyHost = temp('climanager-t421-empty-')
        const macApi = temp('climanager-t421-mac-api-')
        const bridge = `ELECTRON_RUN_AS_NODE=1 exec ${q(electronBinary)} ${q(bridgeEntry)} --user-data ${q(emptyHost)}`
        const mac = await launchAppWithWorkspaces([{ id: 'ws-mac', path: temp('climanager-t421-mac-ws-'), name: 'MacBook work', sessions: [{ id: 'mac-own', name: 'MacBook own' }] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { HOME: temp('climanager-t421-mac-home-'), CLIMANAGER_HOME: macApi, CLIMANAGER_TEST_REMOTE_BRIDGE: bridge },
            config: { remoteHosts: [{ id: 'h-mini', name: 'Mini', target: 'mini-host', enabled: true, runsCliManager: true, createdAt: 1 }] }
        })
        apps.push(mac)
        const macCall = await controlApi(macApi)
        const opened = await macCall('POST', '/v1/sessions', { workspaceId: 'ws-mac', host: 'Mini', name: 'refused', command: 'echo TYPED-HERE' })
        expect(opened.status).toBe(200)
        const id = opened.json.session.id as string
        // no pty runs for it, so the API has no screen to read: the window's terminal shows the line
        const tail = (): Promise<string> => termText(mac.page, id)
        await expect.poll(async () => flat(await tail()), { timeout: 15_000 }).toContain('is not running, or «Sessions from other Macs» is off there')
        await sleep(1_500)
        // the command was never typed anywhere, and no shell runs for it on this Mac
        expect(await tail()).not.toContain('TYPED-HERE')
        // the person can try again with Enter: the refusal comes back, still without a shell here
        const before = (await tail()).split('is not running').length
        await mac.page.evaluate((sessionId) => (window as any).api.writeTerminal(sessionId, '\r'), id)
        await expect.poll(async () => (await tail()).split('is not running').length, { timeout: 15_000 }).toBeGreaterThan(before)
    })
})
