import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { createHash, randomBytes } from 'crypto'
import { PtyDaemonClient, ptyDaemonPaths } from '../../src/main/ptyDaemon/PtyDaemonClient'
import { REMOTE_CLAUDE_TOKEN_DIR, shQuote } from '../../src/shared/remoteSession'
import { launchAppWithWorkspaces, closeApp, type LaunchResult, APP_ROOT } from './helpers'

/**
 * T472 — the MacBook app opens daemon sessions (0024) on a host entry with a Claude account (0021): «One account» and
 * «Follow aswap». The host's daemon is started here as its app would; the MacBook reaches it through the built bridge
 * (`sh -c`, CLIMANAGER_TEST_REMOTE_BRIDGE). The session record keeps the account's name, the host shell gets the token,
 * and the token's value is in no file of either side, no API answer and no screen.
 */

// eslint-disable-next-line @typescript-eslint/no-var-requires
const electronBinary = require('electron') as unknown as string
const daemonEntry = path.join(APP_ROOT, 'out/main/ptyDaemon.js')
const bridgeEntry = path.join(APP_ROOT, 'out/main/ptyDaemonBridge.js')

const fakeToken = (): string => ['sk', 'ant', 'oat01', 'T472', randomBytes(16).toString('hex')].join('-')
const sha = (value: string): string => createHash('sha256').update(value).digest('hex')

type Api = <T = any>(method: string, route: string, body?: unknown) => Promise<{ status: number; json: T }>

async function controlApi(home: string): Promise<Api> {
    const file = path.join(home, 'control-api.json')
    await expect.poll(() => fs.existsSync(file), { timeout: 15_000 }).toBe(true)
    const discovery = JSON.parse(fs.readFileSync(file, 'utf-8')) as { url: string; token: string }
    return async (method, route, body) => {
        const res = await fetch(discovery.url + route, {
            method,
            headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't472' },
            body: body === undefined ? undefined : JSON.stringify(body)
        })
        const text = await res.text()
        return { status: res.status, json: text ? JSON.parse(text) : null }
    }
}

function filesUnder(dir: string): string[] {
    if (!fs.existsSync(dir)) return []
    return fs.readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((d) => d.isFile())
        .map((d) => path.join(d.parentPath ?? (d as unknown as { path: string }).path, d.name))
}

test.describe('T472 daemon sessions carry the host entry\'s Claude account', () => {
    let app: LaunchResult | null = null
    const temps: string[] = []
    let host: PtyDaemonClient | null = null
    const temp = (prefix: string): string => {
        const made = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
        temps.push(made)
        return made
    }

    test.afterEach(async () => {
        if (app) await closeApp(app).catch(() => undefined)
        app = null
        if (host) {
            await host.shutdown().catch(() => undefined)
            const pid = host.daemon?.pid
            host.disconnect()
            if (pid) {
                try {
                    process.kill(pid, 'SIGKILL')
                } catch { /* gone */ }
            }
        }
        host = null
        for (const made of temps.splice(0)) fs.rmSync(made, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    })

    test('One account and Follow aswap: the record keeps the name, the host shell has the token, its value is nowhere', async () => {
        test.setTimeout(180_000)
        const hostHome = temp('climanager-t472-host-home-')
        const hostUserData = temp('climanager-t472-host-ud-')
        const tokens = { work: fakeToken(), play: fakeToken() }
        const tokenDir = path.join(hostHome, REMOTE_CLAUDE_TOKEN_DIR)
        fs.mkdirSync(tokenDir, { recursive: true, mode: 0o700 })
        for (const [name, value] of Object.entries(tokens)) fs.writeFileSync(path.join(tokenDir, `token-${name}`), `${value}\n`, { mode: 0o600 })

        // the host's app starts its daemon (the bridge never does)
        const saved = process.env.CLIMANGER_TEST_USERDATA
        process.env.CLIMANGER_TEST_USERDATA = 'pty-daemon-test'
        host = new PtyDaemonClient(ptyDaemonPaths(hostUserData), { execPath: electronBinary, entry: daemonEntry })
        try {
            await host.ensure()
        } finally {
            if (saved === undefined) delete process.env.CLIMANGER_TEST_USERDATA
            else process.env.CLIMANGER_TEST_USERDATA = saved
        }

        // agent-swap on the MacBook: a fake login shell whose active account is «play»
        const swap = temp('climanager-t472-swap-')
        const fakeShell = path.join(swap, 'fake-login-shell')
        fs.writeFileSync(fakeShell, `#!/bin/sh\ncase "$3" in *"aswap status --json"*) printf '%s\\n' ${shQuote(JSON.stringify({ schemaVersion: 1, active: { number: 2, alias: 'play' } }))} ;; *) exit 9 ;; esac\n`, { mode: 0o755 })

        const macHome = temp('climanager-t472-mac-home-')
        const macApi = temp('climanager-t472-mac-api-')
        const bridge = `unset CLAUDE_CODE_OAUTH_TOKEN; HOME=${shQuote(hostHome)} SHELL=/bin/sh ELECTRON_RUN_AS_NODE=1 exec ${shQuote(electronBinary)} ${shQuote(bridgeEntry)} --user-data ${shQuote(hostUserData)}`
        app = await launchAppWithWorkspaces([{ id: 'ws-mac', name: 'MacBook work', sessions: [{ id: 'mac-own', name: 'MacBook own' }] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { HOME: macHome, CLIMANAGER_HOME: macApi, CLIMANAGER_TEST_REMOTE_BRIDGE: bridge, CLIMANAGER_AGENT_SWAP_FAKE: fakeShell },
            config: {
                remoteHosts: [
                    { id: 'h-fixed', name: 'Mini fixed', target: 'mini-host', enabled: true, runsCliManager: true, claudeAccount: { mode: 'fixed', name: 'work' }, createdAt: 1 },
                    { id: 'h-swap', name: 'Mini swap', target: 'mini-host', enabled: true, runsCliManager: true, claudeAccount: { mode: 'aswap' }, createdAt: 2 }
                ]
            }
        })
        const call = await controlApi(macApi)
        const config = (): any => JSON.parse(fs.readFileSync(path.join(app!.userDataDir, 'config.json'), 'utf-8'))
        const storedSession = (id: string): any => (config().workspaces as Array<{ sessions: any[] }>).flatMap((w) => w.sessions).find((s) => s.id === id)
        const tail = async (id: string): Promise<string> => (await call('GET', `/v1/sessions/${id}/output?mode=tail`)).json?.lines?.join('\n') ?? ''

        const answers: string[] = []
        for (const [hostName, expected] of [['Mini fixed', { via: 'fixed', name: 'work' }], ['Mini swap', { via: 'aswap', name: 'play' }]] as const) {
            const opened = await call('POST', '/v1/sessions', { workspaceId: 'ws-mac', host: hostName, name: `T472 ${expected.via}` })
            answers.push(JSON.stringify(opened.json))
            expect(opened.status, JSON.stringify(opened.json)).toBe(200)
            expect(opened.json.session.remote).toMatchObject({ runsIn: 'cli-manager', claudeAccount: expected })
            const id = opened.json.session.id as string
            expect(storedSession(id).remote).toMatchObject({ via: 'daemon', claudeAccount: expected })

            const seen = path.join(hostHome, `seen-${expected.name}`)
            const typed = await call('POST', `/v1/sessions/${id}/input`, { text: `printf '%s' "$CLAUDE_CODE_OAUTH_TOKEN" | shasum -a 256 | cut -c1-64 > ${shQuote(seen)}; echo T472-DONE-$((6*7))`, submit: true })
            expect(typed.status, JSON.stringify(typed.json)).toBe(200)
            await expect.poll(() => tail(id), { timeout: 15_000 }).toContain('T472-DONE-42')
            expect(fs.readFileSync(seen, 'utf8').trim()).toBe(sha(tokens[expected.name]))
            answers.push(JSON.stringify((await call('GET', `/v1/sessions/${id}`)).json), await tail(id))
        }

        // control: the account names are in the MacBook's record; the values are in no file, answer or screen
        const macFiles = [...filesUnder(app.userDataDir), ...filesUnder(macApi)]
        expect(macFiles.some((f) => /"name": *"play"/.test(fs.readFileSync(f, 'latin1')))).toBe(true)
        for (const value of Object.values(tokens)) {
            for (const file of [...macFiles, ...filesUnder(path.join(hostUserData, 'pty-daemon'))]) {
                expect(fs.readFileSync(file, 'latin1').includes(value), file).toBe(false)
            }
            for (const answer of answers) expect(answer).not.toContain(value)
        }
    })
})
