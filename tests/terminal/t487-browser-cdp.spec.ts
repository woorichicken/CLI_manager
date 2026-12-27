import { test, expect, type Page } from '@playwright/test'
import { removeTestPath } from '../runTemp'
import { execFileSync, spawnSync } from 'child_process'
import fs from 'fs'
import http from 'http'
import os from 'os'
import path from 'path'
import type { AddressInfo } from 'net'
import WebSocket from 'ws'
import { EventEmitter } from 'events'
import { launchAppWithWorkspaces, closeApp, type LaunchResult } from './helpers'
import { BrowserService } from '../../src/main/browser/BrowserService'
import type { BrowserHolder } from '../../src/shared/browser'

/**
 * T487 — a Browser tab's own CDP endpoint (decision 0026, Orca's per-tab proxy). The holder gets ws://127.0.0.1:<port>/<token>;
 * a raw CDP client drives the tab through it, a web page's request (Origin) and a wrong token are turned away, another
 * session waits (409 tab_in_use), and releasing ends the token and the connection. With agent-browser on PATH the same
 * endpoint is driven by it (Orca's `AGENT_BROWSER_CDP`). `T487_SHOTS=<dir>` keeps a capture of the in-use badge.
 */

const SHOTS = process.env.T487_SHOTS

const PAGE = `<!doctype html><html><head><title>CDP page</title></head><body style="margin:0;font:16px sans-serif">
<input id="name" placeholder="Your name"> <button id="add" onclick="document.getElementById('out').textContent='Hi ' + document.getElementById('name').value">Add</button>
<p id="out">nobody</p></body></html>`

async function startServer(): Promise<{ url: string; close: () => Promise<void> }> {
    const server = http.createServer((_req, res) => {
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        res.end(PAGE)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as AddressInfo
    return { url: `http://127.0.0.1:${port}/`, close: () => new Promise((resolve) => server.close(() => resolve())) }
}

async function controlApi(home: string, caller?: string): Promise<(method: string, route: string, body?: object) => Promise<{ status: number; json: any }>> {
    const file = path.join(home, 'control-api.json')
    await expect.poll(() => fs.existsSync(file), { timeout: 15_000 }).toBe(true)
    const discovery = JSON.parse(fs.readFileSync(file, 'utf-8')) as { url: string; token: string }
    return async (method, route, body) => {
        const headers: Record<string, string> = { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't487' }
        if (caller) headers['X-Caller-Session'] = caller
        const res = await fetch(discovery.url + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
        const text = await res.text()
        return { status: res.status, json: text ? JSON.parse(text) : null }
    }
}

class CdpClient {
    private next = 1
    private readonly pending = new Map<number, (message: any) => void>()
    readonly closed: Promise<number>
    private constructor(private readonly socket: WebSocket) {
        socket.on('message', (data) => {
            const message = JSON.parse(data.toString())
            if (typeof message.id === 'number') this.pending.get(message.id)?.(message)
        })
        this.closed = new Promise((resolve) => socket.on('close', (code) => resolve(code)))
    }
    static open(url: string, headers: Record<string, string> = {}): Promise<CdpClient> {
        return new Promise((resolve, reject) => {
            const socket = new WebSocket(url, { headers })
            socket.once('open', () => resolve(new CdpClient(socket)))
            socket.once('unexpected-response', (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)))
            socket.once('error', reject)
        })
    }
    send(method: string, params: object = {}, sessionId?: string): Promise<any> {
        const id = this.next++
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error(`no answer to ${method} within 10 s`)), 10_000)
            this.pending.set(id, (message) => {
                clearTimeout(timer)
                resolve(message)
            })
            this.socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
        })
    }
    close(): void {
        this.socket.close()
    }
}

function dropped(client: CdpClient, why: string): Promise<number> {
    return Promise.race([client.closed, new Promise<number>((_resolve, reject) => setTimeout(() => reject(new Error(`the CDP client was not dropped: ${why}`)), 5_000))])
}

function rawGet(url: string, headers: Record<string, string>): Promise<number> {
    return new Promise((resolve, reject) => {
        http.get(url, { headers }, (res) => {
            res.resume()
            resolve(res.statusCode ?? 0)
        }).on('error', reject)
    })
}

function agentBrowserPath(): string | null {
    try {
        return execFileSync('/bin/sh', ['-lc', 'command -v agent-browser'], { encoding: 'utf-8' }).trim() || null
    } catch {
        return null
    }
}

/** agent-browser 0.8.4 neither reads AGENT_BROWSER_CDP nor lists it in --help, and launches a browser of its own; 0.45.1 does both. */
function agentBrowserWithoutCdpEnv(binary: string): string | null {
    const help = spawnSync(binary, ['--help'], { encoding: 'utf-8', timeout: 20_000 })
    if (/\bAGENT_BROWSER_CDP\b/.test(`${help.stdout}${help.stderr}`)) return null
    const version = spawnSync(binary, ['--version'], { encoding: 'utf-8', timeout: 20_000 }).stdout?.trim() || 'this agent-browser'
    return `${version} does not read AGENT_BROWSER_CDP — it would launch its own browser`
}

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.screenshot({ path: path.join(SHOTS, `${name}.png`) })
}

const HOLDER_A: BrowserHolder = { key: 'session:a', label: 'Session A', sessionId: 'a' }
const HOLDER_B: BrowserHolder = { key: 'session:b', label: 'Session B', sessionId: 'b' }

function fakeGuest(host: object): any {
    const guest = new EventEmitter() as any
    Object.assign(guest, {
        isDestroyed: () => false, getType: () => 'webview', hostWebContents: host,
        getTitle: () => '', getURL: () => 'http://127.0.0.1/', isLoading: () => false,
        setWindowOpenHandler: () => undefined, close: () => undefined, getZoomFactor: () => 1, setZoomFactor: () => undefined,
        executeJavaScriptInIsolatedWorld: async () => { throw new Error('the page was asked although the hold was lost') }
    })
    return guest
}

function unitService(dir: string): { service: BrowserService; host: object } {
    const host = {}
    const service = new BrowserService({
        send: () => undefined, dataDir: dir, sessionName: (id) => `Session ${id}`,
        isBrowserSession: () => true, hostContents: () => host as any, attachTimeoutMs: 10_000
    })
    return { service, host }
}

test.describe('T487 unit — the hold across a wait', () => {
    const created: http.Server[] = []
    const realCreateServer = http.createServer
    let onCreate: (() => void) | null = null
    test.beforeEach(() => {
        ;(http as any).createServer = (...args: any[]) => {
            const server = (realCreateServer as any)(...args)
            created.push(server)
            const hook = onCreate
            onCreate = null
            hook?.()
            return server
        }
    })
    test.afterEach(() => {
        ;(http as any).createServer = realCreateServer
        for (const server of created.splice(0)) server.close()
    })
    const tempDir = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t487-unit-'))
    const listening = async (): Promise<number> => {
        await new Promise((resolve) => setTimeout(resolve, 50))
        return created.filter((server) => server.listening).length
    }

    test('a hold taken by another while the endpoint waits for the page is not handed back to the first', async () => {
        const { service, host } = unitService(tempDir())
        const tab = service.open({ url: 'http://127.0.0.1/', opener: { kind: 'person' } })
        const waiting = service.cdp(tab.id, HOLDER_A)
        service.release(tab.id)
        service.claim(tab.id, HOLDER_B)
        service.attach(tab.id, fakeGuest(host))
        await expect(waiting).rejects.toMatchObject({ status: 409, code: 'tab_in_use' })
        expect(service.tab(tab.id).inUse).toMatchObject({ key: HOLDER_B.key, cdp: false })
        expect(await listening()).toBe(0)
        service.close(tab.id)
    })

    test('a REST verb waiting for the page does not act once another holds the tab', async () => {
        const { service, host } = unitService(tempDir())
        const tab = service.open({ url: 'http://127.0.0.1/', opener: { kind: 'person' } })
        const waiting = service.snapshot(tab.id, HOLDER_A)
        service.release(tab.id)
        service.claim(tab.id, HOLDER_B)
        service.attach(tab.id, fakeGuest(host))
        await expect(waiting).rejects.toMatchObject({ status: 409, code: 'tab_in_use' })
        service.close(tab.id)
    })

    test('closing a tab ends a call still waiting for its page at once', async () => {
        const { service } = unitService(tempDir())
        const tab = service.open({ url: 'http://127.0.0.1/', opener: { kind: 'person' } })
        const started = Date.now()
        const waiting = service.cdp(tab.id, HOLDER_A)
        service.close(tab.id)
        await expect(waiting).rejects.toMatchObject({ status: 409, code: 'tab_not_ready' })
        expect(Date.now() - started).toBeLessThan(2_000)
    })

    test('a tab closed while its endpoint starts leaves no listener behind', async () => {
        const { service, host } = unitService(tempDir())
        const tab = service.open({ url: 'http://127.0.0.1/', opener: { kind: 'person' } })
        service.attach(tab.id, fakeGuest(host))
        onCreate = () => service.close(tab.id)
        await expect(service.cdp(tab.id, HOLDER_A)).rejects.toMatchObject({ status: 404 })
        expect(created.length).toBe(1)
        expect(await listening()).toBe(0)
    })

    test('two endpoint calls at once share one listener', async () => {
        const { service, host } = unitService(tempDir())
        const tab = service.open({ url: 'http://127.0.0.1/', opener: { kind: 'person' } })
        service.attach(tab.id, fakeGuest(host))
        const [first, second] = await Promise.all([service.cdp(tab.id, HOLDER_A), service.cdp(tab.id, HOLDER_A)])
        expect(first.endpoint).toBe(second.endpoint)
        expect(created.length).toBe(1)
        service.close(tab.id)
        expect(await listening()).toBe(0)
    })
})

test.describe('T487 Browser tab CDP', () => {
    let ctx: LaunchResult | undefined
    let server: { url: string; close: () => Promise<void> } | undefined
    const temps: string[] = []
    const temp = (prefix: string): string => {
        const made = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
        temps.push(made)
        return made
    }
    test.afterEach(async () => {
        if (ctx) await closeApp(ctx)
        ctx = undefined
        await server?.close()
        server = undefined
        for (const made of temps.splice(0)) fs.rmSync(made, { recursive: true, force: true })
    })

    test('the holder drives the tab over its own endpoint; strangers and other sessions are turned away; release ends it', async () => {
        test.setTimeout(150_000)
        server = await startServer()
        const apiHome = temp('climanager-t487-api-')
        const folder = temp('climanager-t487-ws-')
        ctx = await launchAppWithWorkspaces([{
            id: 'ws-t487', name: 'T487 project', path: folder,
            sessions: [{ id: 's-t487-agent', name: 'T487 agent' }, { id: 's-t487-other', name: 'T487 other' }]
        }], {
            settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 } },
            env: { CLIMANAGER_HOME: apiHome, CLIMANAGER_TEST_BROWSER_CLAIM_MS: '1500' }
        })
        const { page } = ctx
        await page.setViewportSize({ width: 1280, height: 860 })
        const agent = await controlApi(apiHome, 's-t487-agent')
        const other = await controlApi(apiHome, 's-t487-other')

        const opened = await agent('POST', '/v1/browser/tabs', { url: server.url })
        const tabId = opened.json.id as string
        const cdp = await agent('POST', `/v1/browser/tabs/${tabId}/cdp`)
        expect(cdp.status).toBe(200)
        const endpoint = cdp.json.endpoint as string
        expect(endpoint).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{48}$/)
        const port = Number(new URL(endpoint).port)
        const token = new URL(endpoint).pathname.slice(1)

        // discovery answers the token holder; a web page (Origin), a rebound host or a wrong token do not get in
        const version = await (await fetch(`${cdp.json.httpEndpoint}/json/version`)).json()
        expect(version.webSocketDebuggerUrl).toBe(endpoint)
        expect(await rawGet(`http://127.0.0.1:${port}/${token}/json/version`, { Origin: 'https://evil.example' })).toBe(403)
        expect(await rawGet(`http://127.0.0.1:${port}/${token}/json/version`, { Host: `evil.example:${port}` })).toBe(403)
        expect(await rawGet(`http://127.0.0.1:${port}/${'0'.repeat(48)}/json/version`, {})).toBe(404)
        await expect(CdpClient.open(endpoint, { Origin: 'https://evil.example' })).rejects.toThrow('HTTP 403')

        // a CDP client attaches like Playwright does and drives the page
        const client = await CdpClient.open(endpoint)
        const { result: { sessionId } } = await client.send('Target.attachToTarget', { targetId: `climanager-tab-${tabId}`, flatten: true })
        await expect.poll(async () => (await client.send('Runtime.evaluate', { expression: 'document.title', returnByValue: true }, sessionId)).result.result.value, { timeout: 10_000 }).toBe('CDP page')
        const title = await client.send('Runtime.evaluate', { expression: 'document.title', returnByValue: true }, sessionId)
        expect(title.sessionId).toBe(sessionId)
        expect((await client.send('Target.getTargets')).result.targetInfos[0]).toMatchObject({ type: 'page', url: server.url })
        await client.send('Runtime.evaluate', { expression: "document.getElementById('name').value='Ada'; document.getElementById('add').click()" }, sessionId)
        expect((await client.send('Runtime.evaluate', { expression: "document.getElementById('out').textContent", returnByValue: true }, sessionId)).result.result.value).toBe('Hi Ada')
        const picture = await client.send('Page.captureScreenshot', {}, sessionId)
        expect(Buffer.from(picture.result.data, 'base64').subarray(1, 4).toString()).toBe('PNG')
        // what the gate refuses at attach, CDP may not do either
        expect((await client.send('Page.navigate', { url: 'file:///etc/hosts' }, sessionId)).error?.message).toContain('Only http and https')
        expect((await client.send('Target.createTarget', { url: server.url })).error?.message).toContain('not available on an in-app Browser tab')
        expect((await client.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: '/tmp' })).error?.message).toContain('not available on an in-app Browser tab')
        for (const method of ['Browser.close', 'Target.createBrowserContext', 'Target.exposeDevToolsProtocol', 'Storage.getCookies', 'Storage.clearCookies']) {
            expect((await client.send(method)).error?.message, method).toContain('not available on an in-app Browser tab')
        }
        expect((await client.send('Page.navigate', { url: 'javascript:alert(1)' }, sessionId)).error?.message).toContain('Only http and https')
        // the partition's cookies (an imported login) are not read or wiped over CDP — on the page session either
        expect((await client.send('Network.setCookie', { name: 'other476', value: 'x', url: 'http://other.example/' }, sessionId)).result?.success).toBe(true)
        for (const method of ['Network.getCookies', 'Network.getAllCookies', 'Network.clearBrowserCookies']) {
            expect((await client.send(method, {}, sessionId)).error?.message, method).toContain('not available on an in-app Browser tab')
        }
        expect((await client.send('Network.deleteCookies', { name: 'other476', url: 'http://other.example/' }, sessionId)).error?.message).toContain('not available on an in-app Browser tab')
        // a command wrapped in Target.sendMessageToTarget does not get past the list
        const wrapped = JSON.stringify({ id: 9, method: 'Network.getAllCookies' })
        expect((await client.send('Target.sendMessageToTarget', { message: wrapped, sessionId }, sessionId)).error?.message).toContain('not available on an in-app Browser tab')
        expect((await client.send('Target.sendMessageToTarget', { message: wrapped, targetId: 'page' })).error?.message).toContain('not available on an in-app Browser tab')
        expect(await ctx.app.evaluate(async ({ session }) =>
            (await session.fromPartition('persist:climanager-browser').cookies.get({ name: 'other476' })).length)).toBe(1)

        // the person sees who is using it, over CDP
        await expect.poll(async () => (await agent('GET', '/v1/browser/tabs')).json.tabs[0].inUse, { timeout: 5_000 }).toMatchObject({ by: 'T487 agent', cdp: true })
        await page.locator(`[data-page-tab="app:browser:${tabId}"]`).click()
        await expect(page.locator(`[data-browser-tab="${tabId}"]`)).toHaveAttribute('data-in-use', 'T487 agent')
        // the address bar says what the agent has open
        await expect(page.locator('[data-browser-address]')).toHaveValue(server.url)
        await shot(page, 't487-in-use')
        // with the idle limit at 1.5 s, a connected client keeps the hold
        await page.waitForTimeout(3_500)
        expect((await agent('GET', '/v1/browser/tabs')).json.tabs[0].inUse).toMatchObject({ by: 'T487 agent', cdp: true })

        // another session waits, and an idle timer does not take it from a connected client
        const refused = await other('POST', `/v1/browser/tabs/${tabId}/cdp`)
        expect(refused.status).toBe(409)
        expect(refused.json.error?.code ?? refused.json.code).toBe('tab_in_use')

        // one client at a time: a second on the same token takes over
        const client2 = await CdpClient.open(endpoint)
        await dropped(client, 'a second client used the same token')
        const again = await client2.send('Target.attachToTarget', { targetId: `climanager-tab-${tabId}`, flatten: true })
        expect((await client2.send('Runtime.evaluate', { expression: '2 + 2', returnByValue: true }, again.result.sessionId)).result.result.value).toBe(4)

        // releasing ends the connection and the token; the other session then gets its own endpoint
        expect((await agent('DELETE', `/v1/browser/tabs/${tabId}/claim`)).status).toBe(200)
        await dropped(client2, 'the holder released')
        await expect(CdpClient.open(endpoint)).rejects.toThrow('HTTP 404')
        const second = await other('POST', `/v1/browser/tabs/${tabId}/cdp`)
        expect(second.status).toBe(200)
        expect(second.json.endpoint).not.toBe(endpoint)
        const otherClient = await CdpClient.open(second.json.endpoint)
        const attached = await otherClient.send('Target.attachToTarget', { targetId: `climanager-tab-${tabId}`, flatten: true })
        expect((await otherClient.send('Runtime.evaluate', { expression: '1 + 1', returnByValue: true }, attached.result.sessionId)).result.result.value).toBe(2)

        // the person takes it back: the client is dropped (a CDP hold never idles, so only the badge can have done it)
        await page.locator(`[data-browser-tab="${tabId}"] [data-browser-tab-release]`).click()
        await dropped(otherClient, 'the person clicked the badge')
        await expect.poll(async () => (await agent('GET', '/v1/browser/tabs')).json.tabs[0].inUse, { timeout: 5_000 }).toBeNull()

        // a session that closes lets go of what it holds
        const third = await agent('POST', `/v1/browser/tabs/${tabId}/cdp`)
        const thirdClient = await CdpClient.open(third.json.endpoint)
        await expect.poll(async () => (await other('GET', '/v1/browser/tabs')).json.tabs[0].inUse?.cdp, { timeout: 5_000 }).toBe(true)
        expect((await other('DELETE', '/v1/sessions/s-t487-agent')).status).toBe(200)
        await dropped(thirdClient, 'its session closed')
        await expect.poll(async () => (await other('GET', '/v1/browser/tabs')).json.tabs[0].inUse, { timeout: 5_000 }).toBeNull()
        await expect(CdpClient.open(third.json.endpoint)).rejects.toThrow('HTTP 404')
        const left = (await other('GET', '/v1/browser/tabs')).json.tabs
        expect(left).toHaveLength(1)
        expect(left[0]).toMatchObject({ id: tabId, sessionId: null })

        // a client that just disconnects (no release) leaves an ordinary hold, which idles out
        const fourth = await other('POST', `/v1/browser/tabs/${tabId}/cdp`)
        const fourthClient = await CdpClient.open(fourth.json.endpoint)
        await expect.poll(async () => (await other('GET', '/v1/browser/tabs')).json.tabs[0].inUse?.cdp, { timeout: 5_000 }).toBe(true)
        fourthClient.close()
        await expect.poll(async () => (await other('GET', '/v1/browser/tabs')).json.tabs[0].inUse, { timeout: 8_000 }).toBeNull()

        // the page itself going away (its <webview> removed) drops the client, so the hold can idle out
        const fifth = await other('POST', `/v1/browser/tabs/${tabId}/cdp`)
        const fifthClient = await CdpClient.open(fifth.json.endpoint)
        await expect.poll(async () => (await other('GET', '/v1/browser/tabs')).json.tabs[0].inUse?.cdp, { timeout: 5_000 }).toBe(true)
        await page.evaluate((id) => document.querySelector(`[data-browser-webview="${id}"]`)?.remove(), tabId)
        await dropped(fifthClient, 'its page was destroyed')
        await expect.poll(async () => (await other('GET', '/v1/browser/tabs')).json.tabs[0].inUse, { timeout: 8_000 }).toBeNull()
    })

    test('agent-browser drives the tab through the endpoint (as Orca hands it AGENT_BROWSER_CDP)', async () => {
        const binary = agentBrowserPath()
        test.skip(!binary, 'agent-browser is not on PATH')
        const tooOld = agentBrowserWithoutCdpEnv(binary!)
        test.skip(tooOld !== null, tooOld ?? '')
        test.setTimeout(150_000)
        server = await startServer()
        const apiHome = temp('climanager-t487-api-')
        const folder = temp('climanager-t487-ws-')
        ctx = await launchAppWithWorkspaces([{ id: 'ws-t487', name: 'T487 project', path: folder, sessions: [{ id: 's-t487-agent', name: 'T487 agent' }] }], {
            settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 } },
            env: { CLIMANAGER_HOME: apiHome }
        })
        const agent = await controlApi(apiHome, 's-t487-agent')
        const tabId = (await agent('POST', '/v1/browser/tabs', { url: server.url })).json.id as string
        const { endpoint } = (await agent('POST', `/v1/browser/tabs/${tabId}/cdp`)).json as { endpoint: string }
        const name = `t487-${process.pid}-${Date.now()}`
        // agent-browser keeps its state under HOME; a socket path there must stay under 104 bytes
        const home = fs.mkdtempSync('/tmp/t487-')
        const run = (...args: string[]): { status: number | null; out: string } => {
            const result = spawnSync(binary!, ['--session', name, ...args], { encoding: 'utf-8', timeout: 60_000, env: { ...process.env, HOME: home, AGENT_BROWSER_CDP: endpoint } })
            return { status: result.status, out: `${result.stdout}\n${result.stderr}` }
        }
        try {
            const title = run('get', 'title')
            expect(title.out, title.out).toContain('CDP page')
            const snapshot = run('snapshot', '-i')
            expect(snapshot.out, snapshot.out).toMatch(/textbox[^\n]*@?e\d+|ref=e\d+/i)
            const fill = run('fill', '#name', 'Grace')
            expect(fill.status, fill.out).toBe(0)
            const click = run('click', '#add')
            expect(click.status, click.out).toBe(0)
            const out = run('get', 'text', '#out')
            expect(out.out, out.out).toContain('Hi Grace')
        } finally {
            spawnSync(binary!, ['--session', name, 'close'], { encoding: 'utf-8', timeout: 20_000, env: { ...process.env, HOME: home, AGENT_BROWSER_CDP: endpoint } })
            removeTestPath(home)
        }
    })
})
