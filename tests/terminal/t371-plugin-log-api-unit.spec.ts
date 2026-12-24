import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import fs from 'fs'
import os from 'os'
import path from 'path'
import vm from 'vm'
import { ControlApiServer } from '../../src/main/ControlApiServer'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { handleMcpBody } from '../../src/main/controlApiMcp'
import { PluginInstaller } from '../../src/main/plugins/pluginInstall'
import { PluginManager } from '../../src/main/plugins/PluginManager'
import { PLUGIN_PANEL_BRIDGE, pluginPanelBase, pluginPanelContentSecurityPolicy } from '../../src/main/plugins/pluginPanel'
import { PLUGIN_LOG_LINES, PLUGIN_PANEL_SANDBOX } from '../../src/shared/plugins'
import { DEFAULT_CONTROL_API } from '../../src/shared/types'

/**
 * T371 — Plugin log API (GET /v1/plugins · GET /v1/plugins/:id/log · MCP list_plugins · plugin_log)
 * and panel error forwarding through the bridge, without Electron:
 *
 *  - auth gates (401 without token) and 404 plugin_not_found / 400 bad_request / 503 unavailable
 *  - installed plugins list with global switch, state, reason, capabilities and logCount (no raw logs)
 *  - server stderr/stdout + [panel] console.error / uncaught error / unhandled rejection in one log
 *  - 200-line and 500-char caps (existing PluginServer rules) and ?lines= slicing
 *  - secret masking via maskSecrets (vendor keys, Bearer, assignments, URL credentials, PEM blocks)
 *  - bridge script captures panel errors without leaking the panel token or relaxing sandbox/CSP
 *  - MCP list_plugins and plugin_log match REST and return domain errors as tool errors
 */

const FIXTURE = path.resolve(__dirname, '../fixtures/plugins/hello-todos')

const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 't371-'))

class MemoryStore {
    data = new Map<string, unknown>()
    get(key: string): unknown {
        return this.data.get(key)
    }
    set(key: string, value: unknown): void {
        this.data.set(key, JSON.parse(JSON.stringify(value)))
    }
}

function copyPlugin(to: string, edit?: (manifest: Record<string, unknown>) => void): string {
    fs.cpSync(FIXTURE, to, { recursive: true })
    if (edit) {
        const file = path.join(to, 'climanager-plugin.json')
        const manifest = JSON.parse(fs.readFileSync(file, 'utf8'))
        edit(manifest)
        fs.writeFileSync(file, JSON.stringify(manifest, null, 2))
    }
    return to
}

async function until(check: () => boolean | Promise<boolean>, timeoutMs = 8000): Promise<void> {
    const end = Date.now() + timeoutMs
    while (Date.now() < end) {
        if (await check()) return
        await new Promise((resolve) => setTimeout(resolve, 50))
    }
    throw new Error('timed out')
}

async function makeManager(root: string): Promise<PluginManager> {
    const store = new MemoryStore()
    const installer = new PluginInstaller({ pluginsRoot: path.join(root, 'plugins'), stagingRoot: path.join(root, 'staging') })
    const manager = new PluginManager({
        store,
        installer,
        appVersion: '1.47.0',
        dataRoot: path.join(root, 'data'),
        onChange: () => undefined
    })
    await manager.start()
    return manager
}

async function installFolder(manager: PluginManager, folder: string): Promise<void> {
    const preview = await manager.previewFolder(folder)
    if (preview.status !== 'ok') throw new Error(JSON.stringify(preview))
    expect(await manager.approve(preview.preview.token)).toEqual({ status: 'ok' })
}

function makeService(plugins?: PluginManager | null): ControlApiService {
    const data: Record<string, unknown> = { workspaces: [] }
    const store = { get: (key: string) => data[key], set: (key: string, value: unknown) => void (data[key] = value) }
    const quiet = new Proxy({}, { get: () => () => false })
    const deps = {
        store,
        terminals: Object.assign(new EventEmitter(), { events: new EventEmitter(), hasTerminal: () => false }),
        mirror: new Proxy({ lastOutputAt: () => 0 }, { get: (target, key) => (key in target ? (target as Record<string | symbol, unknown>)[key] : () => false) }),
        broadcast: () => {},
        hookStatus: () => null,
        relations: quiet,
        sessionFolders: { list: () => [] },
        inbox: quiet,
        checklists: quiet,
        ...(plugins === undefined ? {} : { plugins: () => plugins })
    } as unknown as ControlApiDeps
    return new ControlApiService(deps)
}

async function serve(service: ControlApiService) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t371-'))
    const kept: Record<string, unknown> = {}
    const server = new ControlApiServer({
        service,
        store: { get: (key: string) => kept[key], set: (key: string, value: unknown) => void (kept[key] = value) },
        appVersion: 't371',
        homeDir: home
    })
    const state = await server.apply({ ...DEFAULT_CONTROL_API, enabled: true, port: 0 })
    expect(state.running, state.error).toBe(true)
    const call = async (route: string, auth = true) => {
        const res = await fetch(state.url + route, { headers: auth ? { Authorization: `Bearer ${state.token}`, 'X-Client-Name': 't371' } : {} })
        const text = await res.text()
        return { status: res.status, json: text ? JSON.parse(text) : null }
    }
    const stop = async () => {
        await server.apply({ ...DEFAULT_CONTROL_API, enabled: false })
        fs.rmSync(home, { recursive: true, force: true })
    }
    return { call, stop }
}

/** Runs PLUGIN_PANEL_BRIDGE in a lightweight DOM-like VM with a controllable clock and timers. */
function runBridgeInVm() {
    const posted: Array<Record<string, unknown>> = []
    const listeners = new Map<string, Array<(event: unknown) => void>>()
    const origConsoleErrors: unknown[][] = []
    let nowMs = 10_000
    let nextTimerId = 1
    const timers = new Map<number, { fn: () => void; at: number }>()
    const windowObj: Record<string, unknown> = {
        addEventListener: (type: string, fn: (event: unknown) => void) => {
            const list = listeners.get(type) ?? []
            list.push(fn)
            listeners.set(type, list)
        }
    }
    const parentObj = {
        postMessage: (msg: Record<string, unknown>) => posted.push(msg)
    }
    const consoleObj = {
        error: (...args: unknown[]) => origConsoleErrors.push(args)
    }
    const documentObj = {
        addEventListener: () => undefined
    }
    const FakeDate = { now: () => nowMs }
    const setTimer = (fn: () => void, ms: number): number => {
        const id = nextTimerId++
        timers.set(id, { fn, at: nowMs + Math.max(0, ms) })
        return id
    }
    const clearTimer = (id: number): void => {
        timers.delete(id)
    }
    const context = vm.createContext({
        window: windowObj,
        parent: parentObj,
        document: documentObj,
        console: consoleObj,
        Date: FakeDate,
        setTimeout: setTimer,
        clearTimeout: clearTimer,
        Math,
        Object,
        String,
        Error,
        Promise,
        JSON,
        Array
    })
    vm.runInContext(PLUGIN_PANEL_BRIDGE, context)
    const dispatch = (type: string, event: unknown) => {
        for (const fn of listeners.get(type) ?? []) fn(event)
    }
    const advance = (ms: number) => {
        nowMs += ms
        for (const [id, entry] of [...timers.entries()]) {
            if (entry.at <= nowMs) {
                timers.delete(id)
                entry.fn()
            }
        }
    }
    return { posted, origConsoleErrors, consoleObj, dispatch, advance, windowObj }
}

test.describe('T371 Plugin log API', () => {
    test('GET /v1/plugins and GET /v1/plugins/:id/log enforce 401, 404, 400 and 503', async () => {
        const root = tmp()
        const manager = await makeManager(root)
        await installFolder(manager, copyPlugin(path.join(root, 'a')))
        const service = makeService(manager)
        const { call, stop } = await serve(service)
        try {
            expect((await call('/v1/plugins', false)).status).toBe(401)
            expect((await call('/v1/plugins/hello-todos/log', false)).status).toBe(401)

            const offList = await call('/v1/plugins')
            expect(offList.status).toBe(200)
            expect(offList.json).toMatchObject({
                enabled: false,
                plugins: [
                    {
                        id: 'hello-todos',
                        name: 'Hello Todos',
                        version: '0.1.0',
                        enabled: true,
                        state: 'off',
                        reason: null,
                        panel: { title: 'Todos' },
                        mentions: { title: 'Todos' },
                        network: [],
                        logCount: 0
                    }
                ]
            })
            expect(offList.json.plugins[0]).not.toHaveProperty('log')

            const missing = await call('/v1/plugins/no-such-plugin/log')
            expect([missing.status, missing.json.error.code]).toEqual([404, 'plugin_not_found'])

            for (const bad of ['0', '-2', '1.5', 'abc']) {
                const refused = await call(`/v1/plugins/hello-todos/log?lines=${bad}`)
                expect([refused.status, refused.json.error.code], bad).toEqual([400, 'bad_request'])
            }
        } finally {
            await stop()
            manager.stopAll(true)
        }

        // a build without plugins collaborator answers 503 unavailable
        const missingCollab = await serve(makeService(null))
        try {
            for (const route of ['/v1/plugins', '/v1/plugins/hello-todos/log']) {
                const res = await missingCollab.call(route)
                expect([res.status, res.json.error.code], route).toEqual([503, 'unavailable'])
            }
        } finally {
            await missingCollab.stop()
        }
    })

    test('server logs + [panel] errors share one 200-line log and secrets are masked on output', async () => {
        const root = tmp()
        const manager = await makeManager(root)
        const folder = copyPlugin(path.join(root, 'a'))
        // extend fixture server with a method that prints synthetic secrets (built at runtime per T32) and many lines
        const fakeAnthropic = ['sk', 'ant', 'secret1234567890abcdef'].join('-')
        const fakeGithub = ['ghp', '1234567890abcdefghij123456'].join('_')
        const fakeBearer = 'super_secret_token_value_12345'
        const fakeApiKey = 'my_very_secret_key_999'
        const fakeUrlPass = 'hunter2'
        const fakePemBegin = '-----BEGIN ' + 'RSA PRIVATE KEY-----'
        const fakePemBody = 'MIIEpAIBAAKCAQEAsecretbodyline'
        const fakePemEnd = '-----END ' + 'RSA PRIVATE KEY-----'
        const extra = `
            if (request.method === 'logSecrets') {
                console.error('vendor key ' + ${JSON.stringify(fakeAnthropic)} + ' and ' + ${JSON.stringify(fakeGithub)})
                console.error('Authorization: Bearer ' + ${JSON.stringify(fakeBearer)})
                console.error('API_KEY=' + ${JSON.stringify(fakeApiKey)} + ' https://alice:' + ${JSON.stringify(fakeUrlPass)} + '@db.example.com/app')
                console.error(${JSON.stringify(fakePemBegin)})
                console.error(${JSON.stringify(fakePemBody)})
                console.error(${JSON.stringify(fakePemEnd)})
                process.stdout.write(JSON.stringify({ id: request.id, result: 'ok' }) + '\\n')
                return
            }
            if (request.method === 'flood') {
                for (let i = 1; i <= 230; i++) console.error('line-' + i + '-' + 'x'.repeat(550))
                process.stdout.write(JSON.stringify({ id: request.id, result: 'ok' }) + '\\n')
                return
            }
        `
        const serverFile = path.join(folder, 'server.js')
        fs.writeFileSync(
            serverFile,
            fs.readFileSync(serverFile, 'utf8').replace('const method = methods[request.method]', `${extra}\nconst method = methods[request.method]`)
        )
        await installFolder(manager, folder)
        await manager.setGlobal(true)
        const service = makeService(manager)
        const { call, stop } = await serve(service)
        try {
            await until(async () => (await manager.call('hello-todos', 'echo', 1)).ok)
            expect(await manager.call('hello-todos', 'logSecrets', null)).toEqual({ ok: true, result: 'ok' })
            // record a panel error carrying a secret too
            expect(manager.recordPanelLog('hello-todos', 'Render failed with token=secret_panel_token_42')).toBe(true)

            await until(async () => {
                const res = await call('/v1/plugins/hello-todos/log')
                return res.status === 200 && res.json.lines.some((line: string) => line.includes('[panel]'))
            })

            const list = await call('/v1/plugins')
            expect(list.status).toBe(200)
            expect(list.json.enabled).toBe(true)
            expect(list.json.plugins[0].state).toBe('running')
            expect(list.json.plugins[0].logCount).toBeGreaterThanOrEqual(8)

            const logRes = await call('/v1/plugins/hello-todos/log')
            expect(logRes.status).toBe(200)
            expect(logRes.json).toMatchObject({ id: 'hello-todos', name: 'Hello Todos', state: 'running', reason: null })
            const joined = (logRes.json.lines as string[]).join('\n')
            expect(joined).toContain('hello-todos server started')
            expect(joined).toContain('[panel] Render failed with token=[REDACTED]')
            expect(joined).toContain('[REDACTED]')
            for (const leaked of [fakeAnthropic, fakeGithub, fakeBearer, fakeApiKey, fakeUrlPass, fakePemBody, 'secret_panel_token_42']) {
                expect(joined, leaked).not.toContain(leaked)
            }

            // slicing inside a private key block still redacts the body line (masking runs before slice)
            const tailRes = await call('/v1/plugins/hello-todos/log?lines=3')
            expect(tailRes.status).toBe(200)
            expect(tailRes.json.lines).toHaveLength(3)
            expect(tailRes.json.total).toBe(logRes.json.total)
            expect((tailRes.json.lines as string[]).join('\n')).not.toContain(fakePemBody)

            // 200-line cap & 500-char line cap (PluginServer rules)
            expect(await manager.call('hello-todos', 'flood', null)).toEqual({ ok: true, result: 'ok' })
            await until(async () => {
                const res = await call('/v1/plugins/hello-todos/log')
                return res.json.lines.some((line: string) => line.startsWith('line-230-'))
            })
            const capped = await call('/v1/plugins/hello-todos/log')
            expect(capped.json.total).toBe(200)
            expect(capped.json.lines).toHaveLength(200)
            expect(capped.json.lines[0]).toMatch(/^line-31-/)
            expect(capped.json.lines.at(-1)).toMatch(/^line-230-/)
            expect(capped.json.lines.every((line: string) => line.length <= 500)).toBe(true)

            // ?lines=9999 clamps cleanly to kept lines
            const allClamped = await call('/v1/plugins/hello-todos/log?lines=9999')
            expect(allClamped.status).toBe(200)
            expect(allClamped.json.lines).toHaveLength(200)
        } finally {
            await stop()
            manager.stopAll(true)
        }
    })

    test('a private key whose first line left the log stays hidden, and what follows it does not', async () => {
        const root = tmp()
        const manager = await makeManager(root)
        await installFolder(manager, copyPlugin(path.join(root, 'a')))
        await manager.setGlobal(true)
        const { call, stop } = await serve(makeService(manager))
        try {
            const body = Array.from({ length: 30 }, (_, row) => `${row}`.padStart(2, '0').repeat(32))
            const after = Array.from({ length: PLUGIN_LOG_LINES - 10 }, (_, row) => `after ${row}.`)
            for (const line of ['-----BEGIN ' + 'RSA PRIVATE KEY-----', ...body, '-----END RSA PRIVATE KEY-----', ...after]) expect(manager.recordPanelLog('hello-todos', line)).toBe(true)
            const { lines } = (await call('/v1/plugins/hello-todos/log')).json as { lines: string[] }
            for (const row of body) expect(lines.join('\n')).not.toContain(row)
            expect(lines.filter((line) => line.startsWith('[panel] after '))).toHaveLength(after.length)

            const words = Array.from({ length: PLUGIN_LOG_LINES + 130 }, () => 'a'.repeat(40))
            for (const line of ['-----BEGIN ' + 'RSA PRIVATE KEY-----', ...words]) manager.recordPanelLog('hello-todos', line)
            const later = (await call('/v1/plugins/hello-todos/log')).json.lines as string[]
            // the server's own first line may come at any time
            expect(later.filter((line) => line !== `[panel] ${words[0]}`).filter((line) => /REDACTED|PRIVATE/.test(line))).toEqual([])
            expect(later.filter((line) => line === `[panel] ${words[0]}`).length).toBeGreaterThan(PLUGIN_LOG_LINES - 5)
        } finally {
            await stop()
            manager.stopAll(true)
            fs.rmSync(root, { recursive: true, force: true })
        }
    })

    test('bridge forwards console.error, uncaught error and unhandledrejection without leaking token or weakening CSP', async () => {
        // sandbox and CSP stay unchanged
        expect(PLUGIN_PANEL_SANDBOX).not.toContain('allow-same-origin')
        expect(pluginPanelContentSecurityPolicy(pluginPanelBase('tok123'), [])).toContain("connect-src 'none'")
        expect(/^[\x09\x0a\x0d\x20-\x7e]*$/.test(PLUGIN_PANEL_BRIDGE)).toBe(true)
        expect(PLUGIN_PANEL_BRIDGE.toLowerCase()).not.toContain('</script')

        const { posted, origConsoleErrors, consoleObj, dispatch } = runBridgeInVm()
        consoleObj.error('panel boom', { code: 500 })
        expect(origConsoleErrors).toHaveLength(1)
        dispatch('error', {
            message: 'Uncaught ReferenceError: missing is not defined',
            filename: 'climanager-plugin://plugin/secretTokenValue99/panel/panel.js',
            lineno: 14,
            colno: 9
        })
        dispatch('unhandledrejection', { reason: new Error('fetch failed at climanager-plugin://plugin/secretTokenValue99/panel/app.js:3:1') })

        const logMessages = posted.filter((m) => m.type === 'clim-plugin-log').map((m) => String(m.text))
        expect(logMessages).toHaveLength(3)
        expect(logMessages[0]).toContain('panel boom')
        expect(logMessages[0]).toContain('"code":500')
        expect(logMessages[1]).toContain('Uncaught ReferenceError: missing is not defined')
        expect(logMessages[1]).toContain('panel/panel.js:14:9')
        expect(logMessages[2]).toContain('Unhandled rejection:')
        expect(logMessages[2]).toContain('fetch failed')
        for (const msg of logMessages) expect(msg).not.toContain('secretTokenValue99')

        // panel-only plugin (no server, state = ready) still receives these bridge errors into its log
        const root = tmp()
        const manager = await makeManager(root)
        const panelOnly = copyPlugin(path.join(root, 'panel-only'), (m) => {
            m.id = 'panel-only'
            delete m.server
            delete m.mentions
        })
        await installFolder(manager, panelOnly)
        await manager.setGlobal(true)
        const service = makeService(manager)
        const { call, stop } = await serve(service)
        try {
            for (const msg of logMessages) expect(manager.recordPanelLog('panel-only', msg)).toBe(true)
            const logRes = await call('/v1/plugins/panel-only/log')
            expect(logRes.status).toBe(200)
            expect(logRes.json).toMatchObject({ id: 'panel-only', state: 'ready', total: 3 })
            expect(logRes.json.lines).toEqual([
                expect.stringMatching(/^\[panel\] panel boom/),
                expect.stringMatching(/^\[panel\] Uncaught ReferenceError: missing is not defined \(panel\/panel\.js:14:9\)$/),
                expect.stringMatching(/^\[panel\] Unhandled rejection:/)
            ])
            // off plugin ignores panel logs
            await manager.setGlobal(false)
            expect(manager.recordPanelLog('panel-only', 'should not record')).toBe(false)
        } finally {
            await stop()
            manager.stopAll(true)
        }
    })

    test('bridge rate-limits panel error bursts to 20/sec and reports the suppressed count in one line', () => {
        const { posted, consoleObj, advance } = runBridgeInVm()
        for (let i = 1; i <= 50; i++) consoleObj.error(`burst-${i}`)
        const during = posted.filter((m) => m.type === 'clim-plugin-log').map((m) => String(m.text))
        expect(during).toHaveLength(20)
        expect(during[0]).toBe('burst-1')
        expect(during[19]).toBe('burst-20')

        advance(1000)
        const after = posted.filter((m) => m.type === 'clim-plugin-log').map((m) => String(m.text))
        expect(after).toHaveLength(21)
        expect(after[20]).toBe('30 more panel errors suppressed in the last second')

        // next window accepts logs again
        consoleObj.error('after-window')
        const resumed = posted.filter((m) => m.type === 'clim-plugin-log').map((m) => String(m.text))
        expect(resumed).toHaveLength(22)
        expect(resumed[21]).toBe('after-window')
    })

    test('MCP: list_plugins and plugin_log are listed, match REST and report domain errors', async () => {
        const root = tmp()
        const manager = await makeManager(root)
        await installFolder(manager, copyPlugin(path.join(root, 'a')))
        await manager.setGlobal(true)
        const service = makeService(manager)
        try {
            await until(async () => (await manager.call('hello-todos', 'echo', 1)).ok)
            await until(async () => (await manager.overview()).plugins[0].log.includes('hello-todos server started'))

            const rpc = async (method: string, params?: unknown) => {
                const out = await handleMcpBody(service, JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), 't371', 't371', new AbortController().signal)
                return out as {
                    result?: { tools?: Array<{ name: string; inputSchema: { required?: string[] } }>; content?: Array<{ text: string }>; isError?: boolean }
                    error?: { code: number; message: string }
                } | null
            }

            const listed = (await rpc('tools/list'))?.result?.tools ?? []
            expect(listed.map((t) => t.name)).toContain('list_plugins')
            expect(listed.map((t) => t.name)).toContain('plugin_log')
            expect(listed.find((t) => t.name === 'plugin_log')?.inputSchema.required).toEqual(['plugin_id'])

            const pluginsOut = await rpc('tools/call', { name: 'list_plugins', arguments: {} })
            expect(pluginsOut?.result?.isError).not.toBe(true)
            const pluginsJson = JSON.parse(pluginsOut?.result?.content?.[0]?.text ?? 'null')
            expect(pluginsJson).toMatchObject({ enabled: true, plugins: [{ id: 'hello-todos', state: 'running' }] })

            const logOut = await rpc('tools/call', { name: 'plugin_log', arguments: { plugin_id: 'hello-todos', lines: 5 } })
            expect(logOut?.result?.isError).not.toBe(true)
            const logJson = JSON.parse(logOut?.result?.content?.[0]?.text ?? 'null')
            expect(logJson).toMatchObject({ id: 'hello-todos', state: 'running' })
            expect(logJson.lines).toContain('hello-todos server started')

            const missingOut = await rpc('tools/call', { name: 'plugin_log', arguments: { plugin_id: 'nope' } })
            expect(missingOut?.result?.isError).toBe(true)
            expect(missingOut?.result?.content?.[0]?.text).toContain('plugin_not_found')

            // crashed plugin keeps its reason and log readable over the API
            for (let crash = 1; crash <= 4; crash++) {
                await until(async () => (await manager.call('hello-todos', 'echo', crash)).ok)
                void manager.call('hello-todos', 'crash', null)
                if (crash < 4) await until(async () => !(await manager.call('hello-todos', 'echo', 0)).ok, 3000).catch(() => undefined)
            }
            await until(async () => (await manager.overview()).plugins[0].state === 'crashed')
            const crashedOut = await rpc('tools/call', { name: 'plugin_log', arguments: { plugin_id: 'hello-todos' } })
            expect(crashedOut?.result?.isError).not.toBe(true)
            const crashedJson = JSON.parse(crashedOut?.result?.content?.[0]?.text ?? 'null')
            expect(crashedJson.state).toBe('crashed')
            expect(crashedJson.reason).toContain('stopped 4 times within a minute')
            expect(crashedJson.lines).toContain('[app] exited with code 3')
        } finally {
            manager.stopAll(true)
        }
    })
})
