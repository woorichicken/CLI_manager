import { test, expect } from '@playwright/test'
import { execFileSync } from 'child_process'
import http from 'http'
import type { AddressInfo } from 'net'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, LaunchResult } from './helpers'
import { sandbox, type Sandbox } from './fixtures/fake-ssh-host'
import { remoteClientName } from '../../src/main/RemoteControlApi'

/**
 * T591 — this Mac's Control API calls CLI Manager's Control API on a host from Settings › Remote hosts (decision 0005,
 * amended 2026-12-17): two apps — «MacBook» (the caller, its host entry `fakehost` on) and «Mac mini» (the host). The
 * fake ssh runs the host's side under the sandbox HOME, where the Mac mini app keeps its discovery file, and `-W` joins
 * the Mac mini app's port. Checks: health, sessions, an Autocron job made from the MacBook lands in the Mac mini's
 * config.json, refusals (off · not listed · no token), MCP `host_api`, no new listening port on either app, and the
 * Mac mini's token nowhere on the MacBook's side.
 */

interface Api {
    (method: string, route: string, body?: object, headers?: Record<string, string>): Promise<{ status: number; json: any }>
}

async function controlApi(home: string, client: string): Promise<{ call: Api; token: string; url: string }> {
    const file = path.join(home, 'control-api.json')
    await expect.poll(() => fs.existsSync(file), { timeout: 20_000 }).toBe(true)
    const discovery = JSON.parse(fs.readFileSync(file, 'utf-8')) as { url: string; token: string }
    const call: Api = async (method, route, body, headers) => {
        const res = await fetch(discovery.url + route, {
            method,
            headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': client, ...(headers ?? {}) },
            body: body === undefined ? undefined : JSON.stringify(body)
        })
        const text = await res.text()
        let json: unknown = null
        try {
            json = text ? JSON.parse(text) : null
        } catch {
            json = text
        }
        return { status: res.status, json }
    }
    return { call, token: discovery.token, url: discovery.url }
}

/** The app's main process and everything under it. */
function processTree(root: number): number[] {
    const table = execFileSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' })
        .split('\n')
        .map((line) => line.trim().split(/\s+/).map(Number))
        .filter((pair) => pair.length === 2 && pair.every(Number.isFinite))
    const tree = new Set([root])
    let grew = true
    while (grew) {
        grew = false
        for (const [pid, ppid] of table) {
            if (tree.has(ppid) && !tree.has(pid)) {
                tree.add(pid)
                grew = true
            }
        }
    }
    return [...tree]
}

/** `pid:port` for every TCP socket listening in the two apps' process trees. */
function listening(roots: number[]): string[] {
    const pids = roots.flatMap(processTree)
    let out = ''
    try {
        out = execFileSync('lsof', ['-nP', '-a', '-p', pids.join(','), '-iTCP', '-sTCP:LISTEN', '-Fpn'], { encoding: 'utf8' })
    } catch (error) {
        // lsof exits 1 when it found nothing
        out = String((error as { stdout?: string }).stdout ?? '')
    }
    const found: string[] = []
    let pid = ''
    for (const line of out.split('\n')) {
        if (line.startsWith('p')) pid = line.slice(1)
        if (line.startsWith('n')) found.push(`${pid} ${line.slice(1)}`)
    }
    return found.sort()
}

test.describe('T591 remote Control API through ssh', () => {
    let host: LaunchResult | undefined
    let mac: LaunchResult | undefined
    let box: Sandbox | undefined
    const temps: string[] = []
    const temp = (prefix: string): string => {
        const made = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
        temps.push(made)
        return made
    }
    test.afterEach(async () => {
        if (mac) await closeApp(mac)
        if (host) await closeApp(host)
        mac = undefined
        host = undefined
        if (box) fs.rmSync(box.root, { recursive: true, force: true })
        box = undefined
        for (const made of temps.splice(0)) fs.rmSync(made, { recursive: true, force: true })
    })

    test('health, sessions and a new Autocron job on the other Mac; refusals; no new port; the token stays there', async () => {
        test.setTimeout(180_000)
        box = sandbox({ tmux: false, apiForward: true })
        const hostApiHome = path.join(box.home, '.climanager')
        const hostFolder = temp('climanager-t591-host-ws-')
        host = await launchAppWithWorkspaces(
            [{ id: 'ws-host', name: 'Mini project', path: hostFolder, sessions: [{ id: 's-t591-host', name: 'T591 on the mini' }] }],
            {
                settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 } },
                env: { HOME: box.home, CLIMANAGER_HOME: hostApiHome }
            }
        )
        const hostApi = await controlApi(hostApiHome, 't591-host')

        const macApiHome = temp('climanager-t591-api-')
        const macHome = temp('climanager-t591-home-')
        const macFolder = temp('climanager-t591-ws-')
        mac = await launchAppWithWorkspaces(
            [{ id: 'ws-mac', name: 'Book project', path: macFolder, sessions: [{ id: 's-t591-mac', name: 'T591 on the book' }] }],
            {
                settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 } },
                config: {
                    remoteHosts: [
                        { id: 'mini', name: 'Mac mini', target: 'fakehost', enabled: true, createdAt: 1 },
                        { id: 'old', name: 'Old box', target: 'oldbox', enabled: false, createdAt: 2 }
                    ]
                },
                env: { HOME: macHome, CLIMANAGER_HOME: macApiHome, CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh') }
            }
        )
        const mainOutput: string[] = []
        mac.app.process().stdout?.on('data', (chunk: Buffer) => mainOutput.push(chunk.toString('utf8')))
        mac.app.process().stderr?.on('data', (chunk: Buffer) => mainOutput.push(chunk.toString('utf8')))
        const { call } = await controlApi(macApiHome, 't591')
        const roots = [mac.app.process().pid!, host.app.process().pid!]
        const before = listening(roots)
        expect(before.length).toBeGreaterThanOrEqual(2)

        // health, as the Mac mini answers it
        const health = await call('GET', '/v1/hosts/Mac%20mini/api/v1/health')
        expect(health.status).toBe(200)
        expect(health.json).toMatchObject({ ok: true, app: 'CLI Manager' })
        expect(fs.readFileSync(box.log, 'utf8')).toContain(`ssh-W fakehost ${hostApi.url.replace('http://', '')}`)

        // the Mac mini's sessions, not this Mac's
        const sessions = await call('GET', '/v1/hosts/mini/api/v1/sessions?scope=all')
        expect(sessions.status).toBe(200)
        const names = (sessions.json as Array<{ name: string }>).map((s) => s.name)
        expect(names).toContain('T591 on the mini')
        expect(names).not.toContain('T591 on the book')

        // an Autocron job made from here is saved by the Mac mini, marked with who called
        const made = await call('POST', '/v1/hosts/Mac%20mini/api/v1/crons', { name: 'T591 nightly', schedule: '0 3 * * *', agent: 'claude', cwd: hostFolder, prompt: 'p', enabled: false })
        expect(made.status).toBe(201)
        // the name rules are T590's; here: main gives it this Mac's name and the host stores what arrives
        const expectedClient = remoteClientName('t591', os.hostname().replace(/\.local$/, ''))
        expect(made.json.cron).toMatchObject({ name: 'T591 nightly', createdBy: expectedClient })
        const hostConfig = JSON.parse(fs.readFileSync(path.join(host.userDataDir, 'config.json'), 'utf8'))
        expect((hostConfig.autocrons as Array<{ name: string }>).map((c) => c.name)).toEqual(['T591 nightly'])
        const macConfig = JSON.parse(fs.readFileSync(path.join(mac.userDataDir, 'config.json'), 'utf8'))
        expect(macConfig.autocrons ?? []).toEqual([])
        expect((await hostApi.call('GET', '/v1/crons')).json.crons.map((c: { name: string }) => c.name)).toEqual(['T591 nightly'])

        // the Mac mini's own error answers come back as they are
        const missing = await call('GET', '/v1/hosts/Mac%20mini/api/v1/crons/nope')
        expect(missing.status).toBe(404)
        expect(missing.json.error.code).toBe('cron_not_found')

        // refusals on this Mac run no ssh
        const sshCalls = (): number => fs.readFileSync(box!.log, 'utf8').split('\n').filter((line) => line.startsWith('ssh-argv')).length
        const callsBefore = sshCalls()
        const off = await call('GET', '/v1/hosts/Old%20box/api/v1/health')
        expect(off.status).toBe(409)
        expect(off.json.error.code).toBe('host_disabled')
        const unlisted = await call('GET', '/v1/hosts/somewhere/api/v1/health')
        expect(unlisted.status).toBe(404)
        expect(unlisted.json.error.code).toBe('unknown_host')
        const nested = await call('GET', '/v1/hosts/mini/api/v1/hosts/mini/api/v1/health')
        expect(nested.status).toBe(400)
        expect(nested.json.error.code).toBe('bad_path')
        // the host's MCP is not a way to pass a call on (host_api there would reach hosts not in this Mac's list)
        const viaMcp = await call('POST', '/v1/hosts/mini/api/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'host_api', arguments: { host: 'x', path: '/v1/health' } } })
        expect(viaMcp.status).toBe(400)
        expect(viaMcp.json.error.code).toBe('bad_path')
        const noToken = await fetch(`${(await controlApi(macApiHome, 't591')).url}/v1/hosts/mini/api/v1/health`)
        expect(noToken.status).toBe(401)
        expect(sshCalls()).toBe(callsBefore)

        // what the Mac mini does with a call it got passed on: never passes it on again, by route or by MCP
        const forwardedHeader = { 'X-Climanager-Forwarded': '1' }
        const again = await hostApi.call('GET', '/v1/hosts/anything/api/v1/health', undefined, forwardedHeader)
        expect(again.status).toBe(403)
        expect(again.json.error.code).toBe('forwarded_call')
        const againMcp = await hostApi.call('POST', '/mcp', { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'host_api', arguments: { host: 'anything', path: '/v1/health' } } }, forwardedHeader)
        expect(againMcp.json.result.isError).toBe(true)
        expect(againMcp.json.result.content[0].text).toContain('forwarded_call')

        // turning the entry off drops the kept token at once: off and on again, the next call reads the file again
        const reads = (): number => fs.readFileSync(box!.log, 'utf8').split('\n').filter((line) => line.startsWith('ssh-argv') && line.includes('__CLIM_REMOTE_API__')).length
        const readsBefore = reads()
        expect((await call('GET', '/v1/hosts/mini/api/v1/health')).status).toBe(200)
        expect(reads()).toBe(readsBefore)
        expect((await call('POST', '/v1/hosts/mini', { enabled: false })).status).toBe(200)
        expect((await call('POST', '/v1/hosts/mini', { enabled: true })).status).toBe(200)
        expect((await call('GET', '/v1/hosts/mini/api/v1/health')).status).toBe(200)
        expect(reads()).toBe(readsBefore + 1)

        // MCP host_api
        const mcp = await call('POST', '/mcp', { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'host_api', arguments: { host: 'Mac mini', path: '/v1/crons' } } })
        expect(mcp.status).toBe(200)
        expect(mcp.json.result.isError).toBeUndefined()
        expect(JSON.parse(mcp.json.result.content[0].text)).toMatchObject({ status: 200, body: { crons: [expect.objectContaining({ name: 'T591 nightly' })] } })

        // no port was opened for any of it, here or there
        expect(listening(roots)).toEqual(before)

        // the Mac mini's token is nowhere on this Mac's side: not in its storage, its discovery file, ssh's argv or its log
        const macFiles = [path.join(mac.userDataDir, 'config.json'), path.join(macApiHome, 'control-api.json')]
        for (const file of macFiles) expect(fs.readFileSync(file, 'utf8')).not.toContain(hostApi.token)
        expect(fs.readFileSync(box.log, 'utf8')).not.toContain(hostApi.token)
        expect(mainOutput.join('')).not.toContain(hostApi.token)
    })

    test('a real host (opt-in REAL_REMOTE_HOST=<ssh alias>, CLI Manager running there with its API on)', async () => {
        test.skip(!process.env.REAL_REMOTE_HOST, 'set REAL_REMOTE_HOST to an ssh alias with a key and CLI Manager running there')
        test.setTimeout(120_000)
        const macApiHome = temp('climanager-t591-api-')
        mac = await launchAppWithWorkspaces(
            [{ id: 'ws-mac', name: 'Book project', path: temp('climanager-t591-ws-'), sessions: [{ id: 's-t591-mac', name: 'T591 on the book' }] }],
            {
                settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 } },
                config: { remoteHosts: [{ id: 'real', name: 'Real host', target: process.env.REAL_REMOTE_HOST!, enabled: true, createdAt: 1 }] },
                // the real HOME: ssh needs its keys and config
                env: { CLIMANAGER_HOME: macApiHome }
            }
        )
        const { call } = await controlApi(macApiHome, 't591')
        const health = await call('GET', '/v1/hosts/real/api/v1/health')
        expect(health.status).toBe(200)
        expect(health.json).toMatchObject({ ok: true, app: 'CLI Manager' })
        const again = await call('GET', '/v1/hosts/real/api/v1/crons')
        expect(again.status).toBe(200)
    })

    test('a redirect from the host never brings a following client back to this Mac\'s API', async () => {
        test.setTimeout(120_000)
        box = sandbox({ tmux: false, apiForward: true })
        // a host API that answers every call with a relative redirect: back to this Mac's settings, or to a second hop
        const seen: string[] = []
        let target = '/v1/settings'
        const fakeHost = http.createServer((req, res) => {
            req.resume()
            req.on('end', () => {
                seen.push(`${req.method} ${req.url}`)
                res.writeHead(307, { Location: target, 'Set-Cookie': 'sid=from-host', 'Content-Type': 'application/json' })
                res.end('{}')
            })
        })
        await new Promise<void>((resolve) => fakeHost.listen(0, '127.0.0.1', resolve))
        const port = (fakeHost.address() as AddressInfo).port
        fs.mkdirSync(path.join(box.home, '.climanager'), { recursive: true })
        fs.writeFileSync(path.join(box.home, '.climanager', 'control-api.json'), JSON.stringify({ url: `http://127.0.0.1:${port}`, token: 'tokenRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRR', pid: 1 }))
        try {
            const macApiHome = temp('climanager-t591-api-')
            mac = await launchAppWithWorkspaces(
                [{ id: 'ws-mac', name: 'Book project', path: temp('climanager-t591-ws-'), sessions: [{ id: 's-t591-mac', name: 'T591 on the book' }] }],
                {
                    settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 } },
                    config: { remoteHosts: [{ id: 'mini', name: 'Mac mini', target: 'fakehost', enabled: true, createdAt: 1 }] },
                    env: { HOME: temp('climanager-t591-home-'), CLIMANAGER_HOME: macApiHome, CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh') }
                }
            )
            const { url, token } = await controlApi(macApiHome, 't591')
            // fetch follows redirects by default and keeps the token on a same-origin one
            const back = await fetch(`${url}/v1/hosts/mini/api/v1/x`, {
                method: 'PATCH',
                headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({ statusCommand: 't591-redirected' })
            })
            expect(back.status).toBe(502)
            expect(back.redirected).toBe(false)
            expect(back.headers.get('location')).toBeNull()
            expect(back.headers.get('set-cookie')).toBeNull()
            expect((await back.json()).error).toMatchObject({ code: 'remote_redirect', remoteStatus: 307 })
            const settings = JSON.parse(fs.readFileSync(path.join(mac.userDataDir, 'config.json'), 'utf8')).settings
            expect(settings.statusCommand).not.toBe('t591-redirected')

            // to a second hop through this Mac: the host is asked once, not twice
            target = '/v1/hosts/mini/api/v1/health'
            const hop = await fetch(`${url}/v1/hosts/mini/api/v1/health`, { headers: { Authorization: `Bearer ${token}` } })
            expect(hop.status).toBe(502)
            expect(seen).toEqual(['PATCH /v1/x', 'GET /v1/health'])
        } finally {
            await new Promise<void>((resolve) => {
                fakeHost.close(() => resolve())
                fakeHost.closeAllConnections()
            })
        }
    })

    test('the other Mac\'s API switched off: a clear 409', async () => {
        test.setTimeout(120_000)
        box = sandbox({ tmux: false, apiForward: true })
        const macApiHome = temp('climanager-t591-api-')
        mac = await launchAppWithWorkspaces(
            [{ id: 'ws-mac', name: 'Book project', path: temp('climanager-t591-ws-'), sessions: [{ id: 's-t591-mac', name: 'T591 on the book' }] }],
            {
                settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 } },
                config: { remoteHosts: [{ id: 'mini', name: 'Mac mini', target: 'fakehost', enabled: true, createdAt: 1 }] },
                env: { HOME: temp('climanager-t591-home-'), CLIMANAGER_HOME: macApiHome, CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh') }
            }
        )
        const { call } = await controlApi(macApiHome, 't591')
        const off = await call('GET', '/v1/hosts/mini/api/v1/health')
        expect(off.status).toBe(409)
        expect(off.json.error.code).toBe('remote_api_off')
        expect(off.json.error.message).toContain('Mac mini')
    })
})
