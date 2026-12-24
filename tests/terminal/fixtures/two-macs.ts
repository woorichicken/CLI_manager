import { expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { sandbox } from './fake-ssh-host'
import { launchAppWithWorkspaces, closeApp, resizeMainWindow, type LaunchResult, APP_ROOT, REPO_ROOT } from '../helpers'

/**
 * Two real apps for decision 0034: the «Mini», reached by the «MacBook» over a fake ssh and listed there twice. Each has
 * one agent session (chat-mock under the name `claude`); the Mini's shows on the MacBook too.
 */

// eslint-disable-next-line @typescript-eslint/no-var-requires
const electronBinary = require('electron') as unknown as string
const bridgeEntry = path.join(APP_ROOT, 'out/main/ptyDaemonBridge.js')
const q = (text: string): string => `'${text.replace(/'/g, `'\\''`)}'`

export type Api = (method: string, route: string, body?: unknown) => Promise<{ status: number; json: any }>
export async function controlApi(home: string): Promise<Api> {
    const file = path.join(home, 'control-api.json')
    await expect.poll(() => fs.existsSync(file), { timeout: 15_000 }).toBe(true)
    const { url, token } = JSON.parse(fs.readFileSync(file, 'utf8')) as { url: string; token: string }
    return async (method, route, body) => {
        const res = await fetch(url + route, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Client-Name': 'two-macs' }, body: body === undefined ? undefined : JSON.stringify(body) })
        const text = await res.text()
        return { status: res.status, json: text ? JSON.parse(text) : null }
    }
}

/** chat-mock under the name `claude`, with the registry entry Claude Code writes. */
export function agent(home: string, conversation: string): string {
    const file = path.join(home, 'claude')
    fs.writeFileSync(file, `#!/bin/sh
P="$HOME/.claude/projects/-h"; mkdir -p "$P" "$HOME/.claude/sessions"
printf '{"pid":%s,"sessionId":"%s","kind":"interactive","entrypoint":"cli"}' $$ ${conversation} > "$HOME/.claude/sessions/$$.json"
exec ${q(process.execPath)} ${q(path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs'))} --transcript "$P/${conversation}.jsonl" --work-ms 300
`, { mode: 0o755 })
    return file
}

export interface Pair {
    mini: LaunchResult
    mac: LaunchResult
    miniCall: Api
    macCall: Api
    miniSession: string
    macSession: string
    root: string
    /** The Mini's home folder. */
    miniHome: string
    /** The MacBook's own `~/.climanager`. */
    macApi: string
    /** The Mini's terminal daemon. */
    daemonPid: number
}

/** `seeds`: more of each Mac's config.json, of the MacBook's settings, of each one's environment, and files put in the Mini's userData before it starts. */
export async function withTwoMacs(miniAppRoot: string | undefined, run: (pair: Pair) => Promise<void>, seeds: { mini?: Record<string, unknown>; mac?: Record<string, unknown>; macSettings?: Record<string, unknown>; miniEnv?: Record<string, string>; macEnv?: Record<string, string>; miniBeforeLaunch?: (userDataDir: string) => Promise<void> } = {}): Promise<void> {
    const apps: LaunchResult[] = []
    const temps: string[] = []
    let daemonPid = 0
    const temp = (name: string): string => {
        temps.push(fs.mkdtempSync(path.join(os.tmpdir(), `climanager-two-macs-${name}-`)))
        return temps.at(-1)!
    }
    try {
        const box = sandbox({ tmux: false, apiForward: true })
        temps.push(box.root)
        const miniApi = path.join(box.home, '.climanager')
        const ticks = { CLIMANAGER_TEST_FOREIGN_SESSIONS_MS: '500', CLIMANAGER_TEST_NOTICE_TICK_MS: '400' }
        const mini = await launchAppWithWorkspaces([{ id: 'ws-mini', path: temp('mini'), name: 'Mini work', sessions: [] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { ...ticks, ...seeds.miniEnv, HOME: box.home, CLIMANAGER_HOME: miniApi, CLIMANAGER_TEST_PTY_DAEMON: '1', CLIMANAGER_TEST_MAC_NAME: 'Mini' },
            config: { sessionsFromOtherMacs: { enabled: true }, ...seeds.mini },
            ...(seeds.miniBeforeLaunch ? { beforeLaunch: seeds.miniBeforeLaunch } : {}),
            ...(miniAppRoot ? { appRoot: miniAppRoot } : {})
        })
        apps.push(mini)
        const pidFile = path.join(mini.userDataDir, 'pty-daemon', 'daemon.pid')
        await expect.poll(() => fs.existsSync(pidFile), { timeout: 15_000 }).toBe(true)
        daemonPid = Number(fs.readFileSync(pidFile, 'utf8').split('\n')[0])
        const miniCall = await controlApi(miniApi)
        const opened = await miniCall('POST', '/v1/sessions', { workspaceId: 'ws-mini', name: 'Mini lead', command: agent(box.home, '88588588-0000-4000-8000-000000000001') })
        expect(opened.status, JSON.stringify(opened.json)).toBe(200)

        const macHome = temp('mac-home')
        const macApi = temp('mac-api')
        const entry = { target: 'mini-host', enabled: true, runsCliManager: true, createdAt: 1 }
        const mac = await launchAppWithWorkspaces([{ id: 'ws-mac', path: temp('mac'), name: 'MacBook work', sessions: [] }], {
            settings: { controlApi: { enabled: true, port: 0 }, ...seeds.macSettings },
            env: {
                ...ticks, ...seeds.macEnv, HOME: macHome, CLIMANAGER_HOME: macApi, CLIMANAGER_TEST_MAC_NAME: 'MacBook', CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh'),
                CLIMANAGER_TEST_REMOTE_BRIDGE: `HOME=${q(box.home)} ELECTRON_RUN_AS_NODE=1 exec ${q(electronBinary)} ${q(bridgeEntry)} --user-data ${q(mini.userDataDir)}`
            },
            // one Mac under two names, as an alias and an address would be
            config: { ...seeds.mac, remoteHosts: [{ id: 'h-mini', name: 'Mini', ...entry }, { id: 'h-mini2', name: 'Mini by address', ...entry, target: 'mini-address' }] }
        })
        apps.push(mac)
        await resizeMainWindow(mac.app, 1200, 800)
        const macCall = await controlApi(macApi)
        const own = await macCall('POST', '/v1/sessions', { workspaceId: 'ws-mac', name: 'MacBook lead', command: agent(macHome, '88588588-0000-4000-8000-000000000002') })
        expect(own.status, JSON.stringify(own.json)).toBe(200)
        const miniSession = opened.json.session.id as string
        // the Mini's session shows here too: the case in which two Macs could type into it
        await expect.poll(async () => (await macCall('GET', '/v1/sessions?scope=all')).json.map((s: { id: string }) => s.id), { timeout: 40_000 }).toContain(miniSession)
        await run({ mini, mac, miniCall, macCall, miniSession, macSession: own.json.session.id, root: box.root, miniHome: box.home, macApi, daemonPid })
    } finally {
        for (const ctx of apps.splice(0).reverse()) await closeApp(ctx).catch(() => undefined)
        if (daemonPid) try { process.kill(daemonPid, 'SIGKILL') } catch { /* gone */ }
        for (const made of temps) fs.rmSync(made, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    }
}
