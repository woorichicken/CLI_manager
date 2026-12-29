import { test, expect } from '@playwright/test'
import { execFileSync } from 'child_process'
import { EventEmitter } from 'events'
import fs from 'fs'
import http from 'http'
import type { AddressInfo } from 'net'
import path from 'path'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { handleMcpBody } from '../../src/main/controlApiMcp'
import {
    parseRemoteDiscovery,
    RemoteApiError,
    remoteApiPath,
    remoteClientName,
    RemoteControlApi,
    REMOTE_API_SENTINEL,
    type RemoteApiRequest
} from '../../src/main/RemoteControlApi'
import type { RemoteHost } from '../../src/shared/remoteHosts'
import { sandbox, type Sandbox } from './fixtures/fake-ssh-host'

/**
 * T590 — this Mac's Control API reaches CLI Manager's Control API on a listed host over ssh (decision 0005, amended
 * 2026-12-17). Electron-free: the host is the fake ssh (fixtures/fake-ssh-host.ts, `-W` joins a port on this
 * machine) and a small HTTP server standing in for the host's API, with its Host and token checks.
 */

const TOKEN_A = 'tokenAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
const TOKEN_B = 'tokenBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB'

interface Seen {
    method: string
    url: string
    headers: http.IncomingHttpHeaders
    body: string
}

interface HostApi {
    port: number
    seen: Seen[]
    token: string
    reply: (req: http.IncomingMessage, res: http.ServerResponse, body: string) => void
    close: () => Promise<void>
}

async function hostApi(token: string): Promise<HostApi> {
    const api: HostApi = {
        port: 0,
        seen: [],
        token,
        reply: (_req, res) => {
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({ ok: true, app: 'CLI Manager', version: 'host' }))
        },
        close: async () => undefined
    }
    const server = http.createServer((req, res) => {
        const chunks: Buffer[] = []
        req.on('data', (c: Buffer) => chunks.push(c))
        req.on('end', () => {
            const body = Buffer.concat(chunks).toString('utf8')
            api.seen.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body })
            // the host app's own gate (ControlApiServer): its address only, its token only
            if (req.headers.host !== `127.0.0.1:${api.port}`) {
                res.writeHead(403, { 'Content-Type': 'application/json' })
                res.end(JSON.stringify({ error: { code: 'forbidden_host', message: 'Host not allowed' } }))
                return
            }
            if (req.headers.authorization !== `Bearer ${api.token}`) {
                res.writeHead(401, { 'Content-Type': 'application/json', 'WWW-Authenticate': 'Bearer' })
                res.end(JSON.stringify({ error: { code: 'unauthorized', message: 'Missing or wrong bearer token' } }))
                return
            }
            api.reply(req, res, body)
        })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    api.port = (server.address() as AddressInfo).port
    api.close = () => new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
    })
    return api
}

function writeDiscovery(box: Sandbox, port: number, token: string): void {
    const dir = path.join(box.home, '.climanager')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'control-api.json'), JSON.stringify({ url: `http://127.0.0.1:${port}`, mcpUrl: `http://127.0.0.1:${port}/mcp`, token, pid: 1 }))
}

function forwarder(box: Sandbox, options: { timeoutMs?: number; maxResponseBytes?: number; sshBinary?: string; killGraceMs?: number } = {}): RemoteControlApi {
    return new RemoteControlApi({
        sshBinary: options.sshBinary ?? path.join(box.bin, 'ssh'),
        controlDir: path.join(box.root, 'ssh-control'),
        thisMac: 'Test Mac',
        ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
        ...(options.maxResponseBytes ? { maxResponseBytes: options.maxResponseBytes } : {}),
        ...(options.killGraceMs ? { killGraceMs: options.killGraceMs } : {})
    })
}

const get = (requestPath: string): RemoteApiRequest => ({ method: 'GET', path: requestPath, client: 't590' })

async function refusedWith(run: () => Promise<unknown>): Promise<{ status: number; code: string; message: string }> {
    try {
        await run()
    } catch (error) {
        const e = error as RemoteApiError
        return { status: e.status, code: e.code, message: e.message }
    }
    throw new Error('expected a refusal')
}

/** The fake ssh processes of this sandbox still running. */
function fakeSshCount(box: Sandbox): number {
    try {
        return execFileSync('pgrep', ['-f', path.join(box.bin, 'ssh')], { encoding: 'utf8' }).split('\n').filter(Boolean).length
    } catch {
        return 0
    }
}

function alive(pid: number): boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch {
        return false
    }
}

const tokenReads = (box: Sandbox): number => fs.readFileSync(box.log, 'utf8').split('\n').filter((line) => line.startsWith('ssh-argv') && line.includes(REMOTE_API_SENTINEL)).length

test.describe('T590 remote Control API forwarding (unit)', () => {
    const boxes: Sandbox[] = []
    const apis: HostApi[] = []
    const box = (): Sandbox => {
        const made = sandbox({ tmux: false, apiForward: true })
        boxes.push(made)
        return made
    }
    const api = async (token = TOKEN_A): Promise<HostApi> => {
        const made = await hostApi(token)
        apis.push(made)
        return made
    }
    test.afterEach(async () => {
        for (const made of apis.splice(0)) await made.close()
        for (const made of boxes.splice(0)) fs.rmSync(made.root, { recursive: true, force: true })
    })

    test('paths, discovery and client names', () => {
        expect(remoteApiPath('/v1/health')).toBe('/v1/health')
        expect(remoteApiPath('/v1/crons?status=open')).toBe('/v1/crons?status=open')
        // the host's MCP would pass a call on again (host_api): never a forwarded path
        expect(remoteApiPath('/mcp')).toBeNull()
        expect(remoteApiPath('/v1/sessions/../crons')).toBe('/v1/crons')
        for (const bad of [
            '', 'v1/health', '/', '/v1', '/v2/x', '/v1/../etc', '//evil/v1/x', '/v1/a b', '/v1/hosts/mini/api/v1/health', '/v1/hosts/mini/api', 7,
            // the host's MCP and second hops, however they are spelled
            '/v1/../mcp', '//mcp', '/MCP', '/V1/health', '/v1%2F..%2Fmcp', '/v1/hosts%2Fmini%2Fapi/v1/health', '/v1/hosts%2fmini%2fapi',
            '/v1/HOSTS/mini/API/v1/health', '/v1\\..\\mcp', '/v1/hosts\\mini\\api\\v1\\health', '/v1/x%5c..%5cmcp', '/%2e%2e/mcp', '/v1/%2e%2e/mcp'
        ]) {
            expect(remoteApiPath(bad), String(bad)).toBeNull()
        }
        expect(remoteApiPath('/v1/hosts/mini/check')).toBe('/v1/hosts/mini/check')

        expect(parseRemoteDiscovery(`profile noise\n${REMOTE_API_SENTINEL}\n{"url":"http://127.0.0.1:47821","token":"${TOKEN_A}"}\n`)).toEqual({ port: 47821, token: TOKEN_A })
        expect(parseRemoteDiscovery(`${REMOTE_API_SENTINEL}\nnone\n`)).toBe('off')
        expect(parseRemoteDiscovery('Permission denied\n')).toBe('missing')
        expect(parseRemoteDiscovery(`${REMOTE_API_SENTINEL}\n{"url":"http://10.0.0.2:47821","token":"${TOKEN_A}"}`)).toBe('bad')
        expect(parseRemoteDiscovery(`${REMOTE_API_SENTINEL}\n{"url":"http://127.0.0.1:99999","token":"${TOKEN_A}"}`)).toBe('bad')
        expect(parseRemoteDiscovery(`${REMOTE_API_SENTINEL}\n{"url":"http://127.0.0.1:47821","token":"a b"}`)).toBe('bad')
        expect(parseRemoteDiscovery(`${REMOTE_API_SENTINEL}\n{not json`)).toBe('bad')

        expect(remoteClientName('clim', 'MacBook-Pro')).toBe('clim@MacBook-Pro')
        expect(remoteClientName('', 'Mac:<b>')).toBe('api@Macb')
        // a long client name gives way: who called from where stays readable
        const long = remoteClientName('x'.repeat(60), 'MacBook-Pro')
        expect(long.length).toBeLessThanOrEqual(40)
        expect(long.endsWith('@MacBook-Pro')).toBe(true)
        expect(remoteClientName('clim', 'y'.repeat(60))).toBe(`clim@${'y'.repeat(24)}`)
    })

    test('the service refuses unlisted, off and broken entries and bad paths without running ssh', async () => {
        const hosts: RemoteHost[] = [
            { id: 'mini', name: 'Mac mini', target: 'macmini', enabled: true, createdAt: 1 },
            { id: 'off', name: 'Old box', target: 'oldbox', enabled: false, createdAt: 2 },
            { id: 'evil', name: 'Edited', target: '-oProxyCommand=touch /tmp/t590', enabled: true, createdAt: 3 }
        ]
        const calls: Array<{ destination: string; label: string; request: RemoteApiRequest }> = []
        const keyStore = { get: () => undefined, set: () => undefined }
        const quiet = new Proxy({}, { get: () => () => false })
        const service = new ControlApiService({
            store: keyStore,
            terminals: Object.assign(new EventEmitter(), { events: new EventEmitter(), hasTerminal: () => false }),
            mirror: quiet,
            broadcast: () => {},
            hookStatus: () => null,
            relations: quiet,
            sessionFolders: { list: () => [] },
            inbox: quiet,
            checklists: quiet,
            remoteHosts: () => hosts,
            remoteApi: async (destination: string, label: string, request: RemoteApiRequest) => {
                calls.push({ destination, label, request })
                return { status: 200, headers: { 'content-type': 'application/json' }, body: Buffer.from('{"ok":true}') }
            }
        } as unknown as ControlApiDeps)
        const refusal = async (ref: string, method: string, requestPath: unknown): Promise<string> => {
            try {
                await service.forwardToHost(ref, { method, path: requestPath, client: 't590' })
            } catch (error) {
                return `${(error as { status: number }).status} ${(error as { code: string }).code}`
            }
            return 'ok'
        }
        expect(await refusal('nowhere', 'GET', '/v1/health')).toBe('404 unknown_host')
        // a raw destination is not a way in here, unlike open_session's host
        expect(await refusal('somebox', 'GET', '/v1/health')).toBe('404 unknown_host')
        expect(await refusal('Old box', 'GET', '/v1/health')).toBe('409 host_disabled')
        expect(await refusal('oldbox', 'GET', '/v1/health')).toBe('409 host_disabled')
        expect(await refusal('Edited', 'GET', '/v1/health')).toBe('409 bad_remote')
        expect(await refusal('mini', 'GET', '/v2/x')).toBe('400 bad_path')
        expect(await refusal('mini', 'GET', '/v1/hosts/mini/api/v1/health')).toBe('400 bad_path')
        expect(await refusal('mini', 'TRACE', '/v1/health')).toBe('400 bad_method')
        expect(await refusal('mini', 'POST', '/mcp')).toBe('400 bad_path')
        // a call this Mac got passed on from another Mac is not passed on again
        let forwardedRefusal = ''
        try {
            await service.forwardToHost('mini', { method: 'GET', path: '/v1/health', client: 't590', forwarded: true })
        } catch (error) {
            forwardedRefusal = `${(error as { status: number }).status} ${(error as { code: string }).code}`
        }
        expect(forwardedRefusal).toBe('403 forwarded_call')
        expect(calls).toEqual([])

        // id, name (any case) and target all name the entry
        for (const ref of ['mini', 'MAC MINI', 'macmini']) expect(await refusal(ref, 'get', '/v1/crons/../health?x=1')).toBe('ok')
        expect(calls.map((c) => [c.destination, c.label, c.request.method, c.request.path])).toEqual([
            ['macmini', 'Mac mini', 'GET', '/v1/health?x=1'],
            ['macmini', 'Mac mini', 'GET', '/v1/health?x=1'],
            ['macmini', 'Mac mini', 'GET', '/v1/health?x=1']
        ])

        // MCP host_api: the same path; an error answer is a tool error with the host's code
        const mcp = async (args: Record<string, unknown>): Promise<{ text: string; isError?: boolean }> => {
            const reply = await handleMcpBody(service, JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'host_api', arguments: args } }), 'test', 'mcp-t590', new AbortController().signal) as { result: { content: Array<{ text: string }>; isError?: boolean } }
            return { text: reply.result.content[0].text, isError: reply.result.isError }
        }
        const ok = await mcp({ host: 'Mac mini', method: 'POST', path: '/v1/crons', body: { name: 'x' } })
        expect(ok.isError).toBeUndefined()
        expect(JSON.parse(ok.text)).toEqual({ status: 200, body: { ok: true } })
        expect(calls.at(-1)?.request).toMatchObject({ method: 'POST', path: '/v1/crons', contentType: 'application/json', client: 'mcp-t590' })
        expect(calls.at(-1)?.request.body?.toString()).toBe('{"name":"x"}')
        expect(await mcp({ host: 'Old box', path: '/v1/health' })).toMatchObject({ isError: true, text: expect.stringContaining('host_disabled') })
        // MCP that reached this Mac as a forwarded call: host_api refuses, nothing goes on
        const before = calls.length
        const passedOn = await handleMcpBody(service, JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'host_api', arguments: { host: 'Mac mini', path: '/v1/health' } } }), 'test', 'mcp-t590', new AbortController().signal, undefined, true) as { result: { content: Array<{ text: string }>; isError?: boolean } }
        expect(passedOn.result.isError).toBe(true)
        expect(passedOn.result.content[0].text).toContain('forwarded_call')
        expect(calls.length).toBe(before)
    })

    function metadataService(sessions: object[], remoteApi: NonNullable<ControlApiDeps['remoteApi']>) {
        const host = { id: 'h', name: 'Mini', target: 'mini', enabled: true, runsCliManager: true, createdAt: 1 }
        const notifications: unknown[] = []
        let workspaces = [{ id: 'ws', sessions }]
        const service = new ControlApiService({
            store: {
                get: (key: string) => key === 'workspaces' ? structuredClone(workspaces) : undefined,
                set: (_key: string, next: typeof workspaces) => { workspaces = next }
            },
            terminals: { events: new EventEmitter(), hasTerminal: () => false },
            mirror: new Proxy({}, { get: () => () => false }),
            hookStatus: () => null,
            broadcast: (_channel: string, event: unknown) => notifications.push(event),
            remoteHosts: () => [host],
            remoteApi
        } as unknown as ControlApiDeps)
        return { host, service, notifications, stored: () => workspaces[0].sessions }
    }

    const remote = { host: 'mini', hostOwned: true, via: 'daemon' }

    test('a late list cannot undo a confirmed edit or touch a different host, and a disabled entry stops edits', async () => {
        const original = { id: 's1', name: 'Old', role: null, tags: [], remote: null, aiControlled: false, controlledBy: '', connectedAt: '' }
        const sessions = [
            { id: 's1', name: original.name, remote, memo: 'local note' },
            { id: 's2', name: 'Other', remote: { ...remote, host: 'elsewhere' } }
        ]
        const requests: string[] = []
        const delayed = Promise.withResolvers<void>()
        const { service, host, stored, notifications } = metadataService(sessions, async (_target, _name, request) => {
            requests.push(request.method + ' ' + request.path)
            const list = request.path.includes('?')
            if (list) await delayed.promise
            const body = list ? [original, { ...original, id: 's2' }] : { ...original, name: 'Saved by host' }
            return { status: 200, headers: {}, body: Buffer.from(JSON.stringify(body)) }
        })
        const poll = service.refreshHostMetadata(host.target)
        await service.refreshHostMetadata(host.target)
        const saved = await service.renameSession('s1', 'Requested')
        expect(saved.name).toBe('Saved by host')
        delayed.resolve()
        await poll
        expect(stored()).toEqual([{ ...sessions[0], name: saved.name }, sessions[1]])
        expect(notifications).toHaveLength(1)
        host.enabled = false
        await expect(service.renameSession('s1', 'Unconfirmed')).rejects.toMatchObject({ code: 'host_unavailable' })
        expect(requests).toEqual(['GET /v1/sessions?scope=all&view=host-metadata', 'POST /v1/sessions/s1/rename', 'GET /v1/sessions/s1'])
        expect(stored()[0]).toMatchObject({ name: saved.name })
    })

    test('edits on one session wait for readback, even if the preceding request fails', async () => {
        const row = { id: 's1', name: 'Before', role: null, tags: [], remote: null, aiControlled: false, controlledBy: '', connectedAt: '' }
        const sessions = [{ id: 's1', name: row.name, remote }]
        const requests: string[] = []
        const read = Promise.withResolvers<void>()
        const resume = Promise.withResolvers<void>()
        const { service } = metadataService(sessions, async (_target, _name, request) => {
            requests.push(request.method + ' ' + request.path)
            if (request.method === 'POST') {
                const change = JSON.parse(request.body!.toString())
                if (change.name === 'Rejected') return { status: 409, headers: {}, body: Buffer.alloc(0) }
                Object.assign(row, change)
            } else {
                read.resolve()
                await resume.promise
            }
            return { status: 200, headers: {}, body: Buffer.from(JSON.stringify(row)) }
        })
        const first = service.renameSession(row.id, 'After')
        const second = service.setSessionLabels(row.id, { tags: ['next'] })
        const results = Promise.all([first, second])
        await read.promise
        expect(requests).toEqual(['POST /v1/sessions/s1/rename', 'GET /v1/sessions/s1'])
        resume.resolve()
        const [renamed, labeled] = await results
        expect(renamed).toMatchObject({ name: 'After', tags: [] })
        expect(labeled).toMatchObject({ name: 'After', tags: ['next'] })
        expect(requests.slice(2)).toEqual(['POST /v1/sessions/s1/labels', 'GET /v1/sessions/s1'])
        const failed = service.renameSession(row.id, 'Rejected')
        const next = service.setSessionLabels(row.id, { role: 'watch' })
        await expect(failed).rejects.toMatchObject({ code: 'host_edit_failed' })
        expect(await next).toMatchObject({ name: 'After', role: 'watch', tags: ['next'] })
    })

    test('host AI marks need fresh confirmation after restart, offline time or disabling the host', async () => {
        const mark = { client: 'host', since: 1 }
        const row = { id: 's1', name: 'Updated', role: 'future-role', tags: ['fresh'], remote: null, aiControlled: true, controlledBy: mark.client, connectedAt: new Date(mark.since).toISOString() }
        const sessions = [
            { id: 's1', name: 'Old', role: 'work', remote, hostAiControl: mark },
            { id: 's2', name: 'Local AI', remote, hostAiControl: mark, aiControl: { client: 'viewer', since: 2 } }
        ]
        let online = true
        const { service, host, stored } = metadataService(sessions, async () => {
            if (!online) throw new RemoteApiError(502, 'ssh_failed', 'Offline')
            return { status: 200, headers: {}, body: Buffer.from(JSON.stringify([row, { ...row, id: 's2' }])) }
        })
        const aiIds = () => service.listSessions().map(session => session.id).sort()
        service.expireHostAiMarks()
        expect(aiIds()).toEqual(['s2'])
        await service.refreshHostMetadata(host.target)
        expect(service.getSession('s1')).toMatchObject({ name: 'Updated', role: 'work', tags: ['fresh'], aiControlled: true })
        online = false
        await service.refreshHostMetadata(host.target)
        service.expireHostAiMarks(Date.now() + 10_000)
        expect(aiIds()).toEqual(['s1', 's2'])
        service.expireHostAiMarks(Date.now() + 30_000)
        expect(aiIds()).toEqual(['s2'])
        expect(service.getSession('s2').controlledBy).toBe('viewer')
        expect(service.getSession('s1')).toMatchObject({ name: 'Updated', tags: ['fresh'], aiControlled: false })
        online = true
        await service.refreshHostMetadata(host.target)
        expect(aiIds()).toEqual(['s1', 's2'])
        host.enabled = false
        service.expireHostAiMarks()
        expect(aiIds()).toEqual(['s2'])
        expect(stored().every(session => !('hostAiControl' in session))).toBe(true)
    })

    test('GET through ssh -W: the host sees its own Host, the token, a client name — and the token is in no argv or log', async () => {
        const fake = box()
        const host = await api()
        writeDiscovery(fake, host.port, TOKEN_A)
        const remote = forwarder(fake)
        const printed: string[] = []
        const original = { log: console.log, error: console.error, warn: console.warn }
        for (const key of ['log', 'error', 'warn'] as const) console[key] = (...args: unknown[]) => void printed.push(args.map(String).join(' '))
        let answer
        try {
            answer = await remote.forward('fakehost', 'Mac mini', { ...get('/v1/health'), client: 't590' })
            const again = await remote.forward('fakehost', 'Mac mini', get('/v1/sessions?scope=all'))
            expect(again.status).toBe(200)
        } finally {
            Object.assign(console, original)
        }
        expect(answer.status).toBe(200)
        expect(JSON.parse(answer.body.toString())).toEqual({ ok: true, app: 'CLI Manager', version: 'host' })
        expect(answer.headers['content-type']).toBe('application/json; charset=utf-8')

        expect(host.seen.map((s) => s.url)).toEqual(['/v1/health', '/v1/sessions?scope=all'])
        const seen = host.seen[0]
        expect(seen.headers.host).toBe(`127.0.0.1:${host.port}`)
        expect(seen.headers.origin).toBeUndefined()
        expect(seen.headers['x-caller-session']).toBeUndefined()
        expect(seen.headers['x-client-name']).toBe('t590@Test Mac')
        expect(seen.headers['x-climanager-forwarded']).toBe('1')

        const log = fs.readFileSync(fake.log, 'utf8')
        expect(log).toContain(`ssh-W fakehost 127.0.0.1:${host.port}`)
        expect(log).toContain('ControlMaster=no')
        expect(log).not.toContain(TOKEN_A)
        expect(printed.join('\n')).not.toContain(TOKEN_A)
        // the token was read once and kept in memory for the second call
        expect(tokenReads(fake)).toBe(1)
    })

    test('a redirect is refused on its headers: a 307 whose body never ends, or is past the size cap, is still remote_redirect at once', async () => {
        const fake = box()
        const host = await api()
        writeDiscovery(fake, host.port, TOKEN_A)
        const timers: NodeJS.Timeout[] = []
        host.reply = (_req, res) => {
            res.writeHead(307, { Location: '/v1/settings', 'Content-Type': 'application/json' })
            res.write('{"a":"')
            const timer = setInterval(() => {
                if (res.destroyed || res.writableEnded) clearInterval(timer)
                else res.write('x'.repeat(4_096))
            }, 5)
            timers.push(timer)
        }
        try {
            const started = Date.now()
            const endless = await refusedWith(() => forwarder(fake, { timeoutMs: 3_000 }).forward('fakehost', 'Mac mini', get('/v1/health')))
            expect(endless).toMatchObject({ status: 502, code: 'remote_redirect' })
            expect(endless.message).toContain('307')
            expect(Date.now() - started).toBeLessThan(2_000)
            const overCap = await refusedWith(() => forwarder(fake, { timeoutMs: 3_000, maxResponseBytes: 2_000 }).forward('fakehost', 'Mac mini', get('/v1/health')))
            expect(overCap).toMatchObject({ status: 502, code: 'remote_redirect' })
        } finally {
            for (const timer of timers) clearInterval(timer)
        }
    })

    test('a body and its type pass on; hop-by-hop headers do not come back', async () => {
        const fake = box()
        const host = await api()
        host.reply = (req, res, body) => {
            res.writeHead(201, { 'Content-Type': 'application/json', 'X-Host-Note': 'kept', 'Keep-Alive': 'timeout=5', Connection: 'keep-alive', 'Transfer-Encoding': 'chunked' })
            res.end(JSON.stringify({ echoed: JSON.parse(body), type: req.headers['content-type'], method: req.method }))
        }
        writeDiscovery(fake, host.port, TOKEN_A)
        const answer = await forwarder(fake).forward('fakehost', 'Mac mini', {
            method: 'POST', path: '/v1/crons', body: Buffer.from('{"name":"nightly 한글"}'), contentType: 'application/json; charset=utf-8', client: 't590'
        })
        expect(answer.status).toBe(201)
        expect(JSON.parse(answer.body.toString())).toEqual({ echoed: { name: 'nightly 한글' }, type: 'application/json; charset=utf-8', method: 'POST' })
        expect(answer.headers['x-host-note']).toBe('kept')
        for (const dropped of ['connection', 'keep-alive', 'transfer-encoding', 'content-length']) expect(answer.headers[dropped]).toBeUndefined()
    })

    test('a redirect from the host is refused; headers that send a client elsewhere or leave state do not come back', async () => {
        const fake = box()
        const host = await api()
        writeDiscovery(fake, host.port, TOKEN_A)
        const remote = forwarder(fake)
        for (const status of [301, 302, 303, 307, 308]) {
            host.reply = (_req, res) => {
                res.writeHead(status, { Location: '/v1/settings', 'Set-Cookie': 'sid=from-host', 'Content-Type': 'application/json' })
                res.end('{}')
            }
            const refused = await refusedWith(() => remote.forward('fakehost', 'Mac mini', { method: 'PATCH', path: '/v1/x', body: Buffer.from('{"a":1}'), client: 't590' }))
            expect(refused, String(status)).toMatchObject({ status: 502, code: 'remote_redirect' })
            expect(refused.message).toContain(String(status))
        }
        let thrown: unknown
        host.reply = (_req, res) => {
            res.writeHead(307, { Location: '/v1/settings' })
            res.end()
        }
        try {
            await remote.forward('fakehost', 'Mac mini', get('/v1/health'))
        } catch (error) {
            thrown = error
        }
        expect((thrown as RemoteApiError).details).toEqual({ remoteStatus: 307 })

        host.reply = (_req, res) => {
            res.writeHead(200, {
                'Content-Type': 'application/json',
                Location: '/v1/settings',
                'Content-Location': '/v1/settings',
                Refresh: '0; url=/v1/settings',
                'Set-Cookie': ['a=1', 'b=2'],
                Connection: 'close, X-Hop-Secret',
                'X-Hop-Secret': 'not-for-the-caller',
                'X-Kept': 'yes'
            })
            res.end('{"ok":true}')
        }
        const answer = await remote.forward('fakehost', 'Mac mini', get('/v1/health'))
        expect(answer.status).toBe(200)
        for (const dropped of ['location', 'content-location', 'refresh', 'set-cookie', 'x-hop-secret', 'connection']) {
            expect(answer.headers[dropped], dropped).toBeUndefined()
        }
        expect(answer.headers['x-kept']).toBe('yes')
    })

    test('401 reads the token file again once; a host app that moved its port is found again', async () => {
        const fake = box()
        const host = await api(TOKEN_A)
        writeDiscovery(fake, host.port, TOKEN_A)
        const remote = forwarder(fake)
        expect((await remote.forward('fakehost', 'Mac mini', get('/v1/health'))).status).toBe(200)
        expect(tokenReads(fake)).toBe(1)

        // regenerate there: the kept token is refused, the file has the new one
        host.token = TOKEN_B
        writeDiscovery(fake, host.port, TOKEN_B)
        expect((await remote.forward('fakehost', 'Mac mini', get('/v1/health'))).status).toBe(200)
        expect(tokenReads(fake)).toBe(2)
        expect(host.seen.map((s) => s.headers.authorization)).toEqual([`Bearer ${TOKEN_A}`, `Bearer ${TOKEN_A}`, `Bearer ${TOKEN_B}`])

        // the host app restarted on another port: the kept port is refused, the file has the new one
        const moved = await api(TOKEN_B)
        await host.close()
        writeDiscovery(fake, moved.port, TOKEN_B)
        expect((await remote.forward('fakehost', 'Mac mini', get('/v1/health'))).status).toBe(200)
        expect(tokenReads(fake)).toBe(3)
        expect(moved.seen).toHaveLength(1)

        // a token the host itself refuses after a fresh read is not this Mac's 401
        moved.token = 'tokenDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD'
        writeDiscovery(fake, moved.port, 'tokenCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC')
        const rejected = await refusedWith(() => remote.forward('fakehost', 'Mac mini', get('/v1/health')))
        expect(rejected).toMatchObject({ status: 502, code: 'remote_token_rejected' })
    })

    test('the host API off: no discovery file, or a file but nothing listening', async () => {
        const fake = box()
        const off = await refusedWith(() => forwarder(fake).forward('fakehost', 'Mac mini', get('/v1/health')))
        expect(off).toMatchObject({ status: 409, code: 'remote_api_off' })

        const gone = await api()
        const port = gone.port
        await gone.close()
        writeDiscovery(fake, port, TOKEN_A)
        const refused = await refusedWith(() => forwarder(fake).forward('fakehost', 'Mac mini', get('/v1/health')))
        expect(refused).toMatchObject({ status: 409, code: 'remote_api_off' })
        expect(refused.message).toContain('Mac mini')

        fs.writeFileSync(path.join(fake.home, '.climanager', 'control-api.json'), '{"url":"http://127.0.0.1:1"')
        expect(await refusedWith(() => forwarder(fake).forward('fakehost', 'Mac mini', get('/v1/health')))).toMatchObject({ status: 502, code: 'remote_bad_discovery' })
    })

    test('a time limit and a size limit; ssh’s last line is the error', async () => {
        const fake = box()
        const host = await api()
        writeDiscovery(fake, host.port, TOKEN_A)
        host.reply = () => undefined
        const started = Date.now()
        const slow = await refusedWith(() => forwarder(fake, { timeoutMs: 1_500 }).forward('fakehost', 'Mac mini', get('/v1/sessions/x/wait')))
        expect(slow).toMatchObject({ status: 504, code: 'remote_timeout' })
        expect(Date.now() - started).toBeLessThan(5_000)

        host.reply = (_req, res) => {
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ blob: 'x'.repeat(4_000) }))
        }
        expect(await refusedWith(() => forwarder(fake, { maxResponseBytes: 1_000 }).forward('fakehost', 'Mac mini', get('/v1/health')))).toMatchObject({ status: 502, code: 'remote_too_large' })
        expect((await forwarder(fake, { maxResponseBytes: 10_000 }).forward('fakehost', 'Mac mini', get('/v1/health'))).status).toBe(200)

        const failing = path.join(fake.bin, 'ssh-fails')
        fs.writeFileSync(failing, `#!/bin/sh\necho 'ssh: connect to host t590.invalid port 22: Connection refused' >&2\nexit 255\n`, { mode: 0o755 })
        const down = await refusedWith(() => forwarder(fake, { sshBinary: failing }).forward('t590.invalid', 'Mac mini', get('/v1/health')))
        expect(down).toMatchObject({ status: 502, code: 'ssh_failed' })
        expect(down.message).toContain('ssh: connect to host t590.invalid port 22: Connection refused')

        // an argument ssh would read as an option never reaches it
        const option = await refusedWith(() => forwarder(fake, { sshBinary: failing }).forward('-oProxyCommand=x', 'Edited', get('/v1/health')))
        expect(option).toMatchObject({ status: 409, code: 'bad_remote' })
    })

    test('a host turned off or removed drops its token at once; a read that ends after clear() is not kept', async () => {
        const fake = box()
        const host = await api()
        writeDiscovery(fake, host.port, TOKEN_A)
        let live = ['fakehost']
        const remote = new RemoteControlApi({
            sshBinary: path.join(fake.bin, 'ssh'),
            controlDir: path.join(fake.root, 'ssh-control'),
            thisMac: 'Test Mac',
            liveDestinations: () => live
        })
        await remote.forward('fakehost', 'Mac mini', get('/v1/health'))
        await remote.forward('fakehost', 'Mac mini', get('/v1/health'))
        expect(tokenReads(fake)).toBe(1)
        expect(remote.heldDestinations()).toEqual(['fakehost'])

        // the list changed (main calls hostsChanged on remote-hosts-changed): gone without another call
        live = []
        remote.hostsChanged()
        expect(remote.heldDestinations()).toEqual([])
        // an entry that is off is not kept even by a call already under way
        await remote.forward('fakehost', 'Mac mini', get('/v1/health'))
        expect(remote.heldDestinations()).toEqual([])

        // the API switched off while a token read is under way: what it reads is used once, not kept
        live = ['fakehost']
        const hold = path.join(fake.root, 'ssh-hold')
        fs.writeFileSync(hold, '')
        const pending = remote.forward('fakehost', 'Mac mini', get('/v1/health'))
        await new Promise((resolve) => setTimeout(resolve, 400))
        remote.clear()
        fs.rmSync(hold)
        expect((await pending).status).toBe(200)
        expect(remote.heldDestinations()).toEqual([])
        const reads = tokenReads(fake)
        await remote.forward('fakehost', 'Mac mini', get('/v1/health'))
        expect(tokenReads(fake)).toBe(reads + 1)
        expect(remote.heldDestinations()).toEqual(['fakehost'])
    })

    test('a host turned off and on while its first token read is under way: that read is not kept', async () => {
        const fake = box()
        const host = await api()
        writeDiscovery(fake, host.port, TOKEN_A)
        let live = ['fakehost']
        const remote = new RemoteControlApi({
            sshBinary: path.join(fake.bin, 'ssh'),
            controlDir: path.join(fake.root, 'ssh-control'),
            thisMac: 'Test Mac',
            liveDestinations: () => live
        })
        const hold = path.join(fake.root, 'ssh-hold')
        fs.writeFileSync(hold, '')
        const pending = remote.forward('fakehost', 'Mac mini', get('/v1/health'))
        await expect.poll(() => fakeSshCount(fake), { timeout: 5_000 }).toBeGreaterThan(0)
        // nothing is kept yet, so nothing to drop — the change itself must stop the read from being kept
        live = []
        remote.hostsChanged()
        live = ['fakehost']
        remote.hostsChanged()
        fs.rmSync(hold)
        expect((await pending).status).toBe(200)
        expect(remote.heldDestinations()).toEqual([])
    })

    test('a read that printed the token and then was aborted keeps nothing when ssh closes', async () => {
        const fake = box()
        const pidFile = path.join(fake.root, 'late.pid')
        const late = path.join(fake.bin, 'ssh-late')
        fs.writeFileSync(late, [
            '#!/bin/sh',
            `echo $$ > '${pidFile}'`,
            `printf '%s\\n' '${REMOTE_API_SENTINEL}'`,
            `printf '%s\\n' '{"url":"http://127.0.0.1:47821","token":"${TOKEN_A}"}'`,
            'sleep 5',
            ''
        ].join('\n'), { mode: 0o755 })
        const remote = forwarder(fake, { sshBinary: late, killGraceMs: 300 })
        const controller = new AbortController()
        const pending = refusedWith(() => remote.forward('fakehost', 'Mac mini', { ...get('/v1/health'), signal: controller.signal }))
        await expect.poll(() => fs.existsSync(pidFile), { timeout: 5_000 }).toBe(true)
        await new Promise((resolve) => setTimeout(resolve, 300))
        controller.abort()
        expect(await pending).toMatchObject({ status: 499, code: 'aborted' })
        const pid = Number(fs.readFileSync(pidFile, 'utf8'))
        await expect.poll(() => alive(pid), { timeout: 5_000 }).toBe(false)
        // ssh's close comes after the abort; give its handler a turn
        await new Promise((resolve) => setTimeout(resolve, 200))
        expect(remote.heldDestinations()).toEqual([])

        // the same with a timeout
        fs.rmSync(pidFile)
        const timed = forwarder(fake, { sshBinary: late, killGraceMs: 300, timeoutMs: 800 })
        expect(await refusedWith(() => timed.forward('fakehost', 'Mac mini', get('/v1/health')))).toMatchObject({ status: 504, code: 'remote_timeout' })
        await expect.poll(() => alive(Number(fs.readFileSync(pidFile, 'utf8'))), { timeout: 5_000 }).toBe(false)
        await new Promise((resolve) => setTimeout(resolve, 200))
        expect(timed.heldDestinations()).toEqual([])
    })

    test('every ssh -W process is gone after an abort, a timeout and an answer over the limit', async () => {
        const fake = box()
        const host = await api()
        writeDiscovery(fake, host.port, TOKEN_A)
        const forwardPids = (): number[] => (fs.existsSync(path.join(fake.root, 'forward-pids')) ? fs.readFileSync(path.join(fake.root, 'forward-pids'), 'utf8') : '').split('\n').filter(Boolean).map(Number)

        // abort while the host is answering slowly
        host.reply = () => undefined
        const controller = new AbortController()
        const remote = forwarder(fake, { killGraceMs: 300 })
        const aborting = refusedWith(() => remote.forward('fakehost', 'Mac mini', { ...get('/v1/health'), signal: controller.signal }))
        await expect.poll(() => forwardPids().length, { timeout: 5_000 }).toBe(1)
        controller.abort()
        expect(await aborting).toMatchObject({ status: 499, code: 'aborted' })

        // timeout
        expect(await refusedWith(() => forwarder(fake, { timeoutMs: 1_000, killGraceMs: 300 }).forward('fakehost', 'Mac mini', get('/v1/health')))).toMatchObject({ status: 504, code: 'remote_timeout' })

        // over the size limit, with the host still sending
        host.reply = (_req, res) => {
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.write('x'.repeat(4_000))
        }
        expect(await refusedWith(() => forwarder(fake, { maxResponseBytes: 1_000, killGraceMs: 300 }).forward('fakehost', 'Mac mini', get('/v1/health')))).toMatchObject({ status: 502, code: 'remote_too_large' })

        const pids = forwardPids()
        expect(pids).toHaveLength(3)
        await expect.poll(() => pids.filter(alive), { timeout: 5_000 }).toEqual([])
    })

    test('a caller gone while the token is read: the read ssh ends, nothing reaches the host', async () => {
        const fake = box()
        const host = await api()
        writeDiscovery(fake, host.port, TOKEN_A)
        const hold = path.join(fake.root, 'ssh-hold')
        fs.writeFileSync(hold, '')
        const controller = new AbortController()
        const pending = refusedWith(() => forwarder(fake, { killGraceMs: 300 }).forward('fakehost', 'Mac mini', {
            method: 'POST', path: '/v1/crons', body: Buffer.from('{"name":"never"}'), client: 't590', signal: controller.signal
        }))
        await expect.poll(() => fakeSshCount(fake), { timeout: 5_000 }).toBeGreaterThan(0)
        controller.abort()
        expect(await pending).toMatchObject({ status: 499, code: 'aborted' })
        fs.rmSync(hold)
        await expect.poll(() => fakeSshCount(fake), { timeout: 5_000 }).toBe(0)
        await new Promise((resolve) => setTimeout(resolve, 1_000))
        expect(host.seen).toEqual([])

        // already gone before the call: no ssh at all
        const gone = new AbortController()
        gone.abort()
        const before = fs.readFileSync(fake.log, 'utf8')
        expect(await refusedWith(() => forwarder(fake).forward('fakehost', 'Mac mini', { ...get('/v1/health'), signal: gone.signal }))).toMatchObject({ code: 'aborted' })
        expect(fs.readFileSync(fake.log, 'utf8')).toBe(before)
    })

    test('a timeout ends ssh and a helper that ignore SIGTERM', async () => {
        const fake = box()
        const pids = path.join(fake.root, 'pids')
        const stubborn = path.join(fake.bin, 'ssh-stubborn')
        fs.writeFileSync(stubborn, [
            '#!/bin/sh',
            "trap '' TERM",
            "(trap '' TERM; exec sleep 30) &",
            `echo "$$ $!" > '${pids}'`,
            'wait',
            ''
        ].join('\n'), { mode: 0o755 })
        const slow = await refusedWith(() => forwarder(fake, { sshBinary: stubborn, timeoutMs: 800, killGraceMs: 300 }).forward('fakehost', 'Mac mini', get('/v1/health')))
        expect(slow).toMatchObject({ status: 504, code: 'remote_timeout' })
        const [sshPid, helperPid] = fs.readFileSync(pids, 'utf8').trim().split(' ').map(Number)
        await expect.poll(() => [alive(sshPid), alive(helperPid)], { timeout: 5_000 }).toEqual([false, false])
    })

    test('ssh that cannot be started for the call itself is an error answer, not a crash', async () => {
        const fake = box()
        const host = await api()
        writeDiscovery(fake, host.port, TOKEN_A)
        const ssh = path.join(fake.root, 'ssh-gone')
        fs.copyFileSync(path.join(fake.bin, 'ssh'), ssh)
        fs.chmodSync(ssh, 0o755)
        const remote = forwarder(fake, { sshBinary: ssh })
        expect((await remote.forward('fakehost', 'Mac mini', get('/v1/health'))).status).toBe(200)
        // the token is kept; the next call's `ssh -W` cannot start (EACCES)
        fs.chmodSync(ssh, 0o000)
        const failed = await refusedWith(() => remote.forward('fakehost', 'Mac mini', get('/v1/health')))
        expect(failed).toMatchObject({ status: 502, code: 'ssh_failed' })
        fs.rmSync(ssh)
        const missing = await refusedWith(() => remote.forward('fakehost', 'Mac mini', get('/v1/health')))
        expect(missing).toMatchObject({ status: 502, code: 'ssh_failed' })
        // a token read whose ssh cannot start either: an error answer, and no process of this sandbox left
        const unread = forwarder(fake, { sshBinary: path.join(fake.root, 'no-such-ssh') })
        expect(await refusedWith(() => unread.forward('fakehost', 'Mac mini', get('/v1/health')))).toMatchObject({ status: 502, code: 'ssh_failed' })
        expect(fakeSshCount(fake)).toBe(0)
        // the first call's -W process is gone too
        const firstForward = fs.readFileSync(path.join(fake.root, 'forward-pids'), 'utf8').split('\n').filter(Boolean).map(Number)
        expect(firstForward).toHaveLength(1)
        await expect.poll(() => firstForward.filter(alive), { timeout: 5_000 }).toEqual([])
        // this process is still here and still answers
        expect((await forwarder(fake).forward('fakehost', 'Mac mini', get('/v1/health'))).status).toBe(200)
    })
})
