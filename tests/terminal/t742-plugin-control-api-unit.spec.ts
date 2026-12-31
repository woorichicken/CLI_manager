import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { ControlApiServer } from '../../src/main/ControlApiServer'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { handleMcpBody } from '../../src/main/controlApiMcp'
import { PluginInstaller } from '../../src/main/plugins/pluginInstall'
import { PluginManager } from '../../src/main/plugins/PluginManager'
import type { PluginInstallPreview } from '../../src/shared/plugins'
import { DEFAULT_CONTROL_API } from '../../src/shared/types'

/**
 * T742 — Plugin control API without Electron: POST /v1/plugins/install opens the person's approval dialog (never installs
 * by itself), POST /v1/plugins/:id/restart · enable · disable, and the MCP tools plugin_install · plugin_restart ·
 * plugin_set_enabled answering the same.
 */

const FIXTURE = path.resolve(__dirname, '../fixtures/plugins/hello-todos')
const roots: string[] = []
const tmp = (): string => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't742-')))
    roots.push(dir)
    return dir
}

test.afterAll(() => {
    for (const dir of roots) fs.rmSync(dir, { recursive: true, force: true })
})

class MemoryStore {
    data = new Map<string, unknown>()
    get(key: string): unknown {
        return this.data.get(key)
    }
    set(key: string, value: unknown): void {
        this.data.set(key, JSON.parse(JSON.stringify(value)))
    }
}

async function makeManager(root: string, onInstallRequest?: (preview: PluginInstallPreview) => boolean) {
    const store = new MemoryStore()
    store.set('plugins', { enabled: true, list: [] })
    const manager = new PluginManager({
        store,
        installer: new PluginInstaller({ pluginsRoot: path.join(root, 'plugins'), stagingRoot: path.join(root, 'staging') }),
        appVersion: '1.55.0',
        dataRoot: path.join(root, 'data'),
        onChange: () => undefined,
        onInstallRequest
    })
    await manager.start()
    return manager
}

function makeService(plugins: PluginManager): ControlApiService {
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
        plugins: () => plugins
    } as unknown as ControlApiDeps
    return new ControlApiService(deps)
}

async function serve(service: ControlApiService) {
    const home = tmp()
    const kept: Record<string, unknown> = {}
    const server = new ControlApiServer({
        service,
        store: { get: (key: string) => kept[key], set: (key: string, value: unknown) => void (kept[key] = value) },
        appVersion: 't742',
        homeDir: home
    })
    const state = await server.apply({ ...DEFAULT_CONTROL_API, enabled: true, port: 0 })
    expect(state.running, state.error).toBe(true)
    const post = async (route: string, body: unknown = {}, auth = true) => {
        const res = await fetch(state.url + route, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: `Bearer ${state.token}`, 'X-Client-Name': 't742' } : {}) },
            body: JSON.stringify(body)
        })
        const text = await res.text()
        return { status: res.status, json: text ? JSON.parse(text) : null }
    }
    return { post, stop: () => server.apply({ ...DEFAULT_CONTROL_API, enabled: false }) }
}

const copyFixture = (to: string): string => {
    fs.cpSync(FIXTURE, to, { recursive: true })
    return to
}

test('POST /v1/plugins/install shows the dialog and installs nothing until the person approves', async () => {
    const root = tmp()
    const asked: PluginInstallPreview[] = []
    const manager = await makeManager(root, (preview) => {
        asked.push(preview)
        return true
    })
    const api = await serve(makeService(manager))
    try {
        const folder = copyFixture(path.join(root, 'hello-todos'))
        expect((await api.post('/v1/plugins/install', { folder }, false)).status).toBe(401)

        const res = await api.post('/v1/plugins/install', { folder })
        expect(res.status).toBe(202)
        expect(res.json).toMatchObject({ status: 'awaiting_approval', id: 'hello-todos', name: 'Hello Todos', kind: 'install', source: { kind: 'folder', path: folder } })
        expect(res.json.warnings.length).toBeGreaterThan(0)
        expect(asked).toHaveLength(1)
        expect((await manager.overview()).plugins).toEqual([])

        expect(await manager.approve(asked[0].token)).toEqual({ status: 'ok' })
        expect((await manager.overview()).plugins.map((p) => p.id)).toEqual(['hello-todos'])

        const again = await api.post('/v1/plugins/install', { folder })
        expect(again.status).toBe(400)
        expect(again.json.error.code).toBe('install_refused')
        expect(asked).toHaveLength(1)
    } finally {
        manager.stopAll(true)
        await api.stop()
    }
})

test('POST /v1/plugins/install refuses bad sources and says when no window can ask', async () => {
    const root = tmp()
    const asked: PluginInstallPreview[] = []
    const manager = await makeManager(root, (preview) => {
        asked.push(preview)
        return true
    })
    const api = await serve(makeService(manager))
    try {
        const folder = copyFixture(path.join(root, 'hello-todos'))
        for (const body of [{}, { folder, repo: 'a/b' }, { folder: 'relative/path' }, { folder: 5 }, { folder: path.join(root, 'missing') }]) {
            const res = await api.post('/v1/plugins/install', body)
            expect(res.status, JSON.stringify(body)).toBe(400)
            expect(res.json.error.code).toBe('install_refused')
        }
        expect(asked).toEqual([])
    } finally {
        await api.stop()
    }

    const windowless = await makeManager(tmp(), () => false)
    const api2 = await serve(makeService(windowless))
    try {
        const res = await api2.post('/v1/plugins/install', { folder: copyFixture(path.join(tmp(), 'hello-todos')) })
        expect(res.status).toBe(409)
        expect(res.json.error.code).toBe('no_window')
        expect((await windowless.overview()).plugins).toEqual([])
    } finally {
        await api2.stop()
    }
})

test('restart · disable · enable answer the plugin, and an unknown id is 404', async () => {
    const root = tmp()
    let asked: PluginInstallPreview | null = null
    const manager = await makeManager(root, (preview) => {
        asked = preview
        return true
    })
    await manager.requestInstall({ folder: copyFixture(path.join(root, 'hello-todos')) })
    expect(await manager.approve(asked!.token)).toEqual({ status: 'ok' })
    const api = await serve(makeService(manager))
    try {
        await expect.poll(async () => (await manager.statusById('hello-todos'))?.state).toBe('running')

        const off = await api.post('/v1/plugins/hello-todos/disable')
        expect(off.status).toBe(200)
        expect(off.json).toMatchObject({ id: 'hello-todos', enabled: false, state: 'off' })
        expect(off.json).not.toHaveProperty('log')

        const on = await api.post('/v1/plugins/hello-todos/enable')
        expect(on.status).toBe(200)
        expect(on.json).toMatchObject({ id: 'hello-todos', enabled: true })
        await expect.poll(async () => (await manager.statusById('hello-todos'))?.state).toBe('running')

        await expect.poll(async () => (await manager.statusById('hello-todos'))!.log).toContain('hello-todos server started')
        expect(manager.recordPanelLog('hello-todos', 'T742-BEFORE-RESTART')).toBe(true)
        const restarted = await api.post('/v1/plugins/hello-todos/restart')
        expect(restarted.status).toBe(200)
        expect(restarted.json).toMatchObject({ id: 'hello-todos', enabled: true })
        // a restart starts a new process with a new log: the line from before is gone, the new start is there
        await expect.poll(async () => (await manager.statusById('hello-todos'))!.log).toContain('hello-todos server started')
        expect((await manager.statusById('hello-todos'))!.log.join('\n')).not.toContain('T742-BEFORE-RESTART')

        for (const route of ['/v1/plugins/nope/restart', '/v1/plugins/nope/enable', '/v1/plugins/nope/disable']) {
            const res = await api.post(route)
            expect(res.status, route).toBe(404)
            expect(res.json.error.code).toBe('plugin_not_found')
        }
    } finally {
        manager.stopAll(true)
        await api.stop()
    }
})

test('T2129 restarting a plugin that is off is refused: it stays off and keeps its log', async () => {
    const root = tmp()
    let asked: PluginInstallPreview | null = null
    const manager = await makeManager(root, (preview) => {
        asked = preview
        return true
    })
    await manager.requestInstall({ folder: copyFixture(path.join(root, 'hello-todos')) })
    expect(await manager.approve(asked!.token)).toEqual({ status: 'ok' })
    const api = await serve(makeService(manager))
    const state = async () => (await manager.statusById('hello-todos'))!
    try {
        // turned off by the app: its server stopped four times within a minute
        await expect.poll(async () => {
            await manager.call('hello-todos', 'crash', null)
            return (await state()).state
        }, { timeout: 15_000 }).toBe('crashed')
        const crashed = await state()
        expect(crashed.reason).toContain('Turned off')
        const own = await api.post('/v1/plugins/hello-todos/restart')
        expect(own.status).toBe(409)
        expect(own.json.error).toMatchObject({ code: 'plugin_refused', message: 'This plugin is off — turn it on first' })
        expect(await state()).toEqual(crashed)

        expect((await api.post('/v1/plugins/hello-todos/enable')).status).toBe(200)
        await expect.poll(async () => (await state()).state).toBe('running')
        expect((await api.post('/v1/plugins/hello-todos/restart')).status).toBe(200)

        await manager.setGlobal(false)
        const global = await api.post('/v1/plugins/hello-todos/restart')
        expect(global.status).toBe(409)
        expect(global.json.error).toMatchObject({ code: 'plugin_refused', message: 'Plugins are off — turn them on in Settings › Plugins first' })
        expect(await state()).toMatchObject({ enabled: true, state: 'off' })
    } finally {
        manager.stopAll(true)
        await api.stop()
    }
})

test('MCP plugin_install · plugin_restart · plugin_set_enabled match REST', async () => {
    const root = tmp()
    const asked: PluginInstallPreview[] = []
    const manager = await makeManager(root, (preview) => {
        asked.push(preview)
        return true
    })
    const service = makeService(manager)
    const rpc = async (method: string, params?: unknown) =>
        (await handleMcpBody(service, JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), 't742', 't742', new AbortController().signal)) as {
            result?: { tools?: Array<{ name: string }>; content?: Array<{ text: string }>; isError?: boolean }
            error?: { code: number; message: string }
        } | null
    const call = async (name: string, args: Record<string, unknown>) => {
        const out = await rpc('tools/call', { name, arguments: args })
        return { error: out?.result?.isError === true || !!out?.error, text: out?.result?.content?.[0]?.text ?? out?.error?.message ?? '' }
    }
    try {
        const names = ((await rpc('tools/list'))?.result?.tools ?? []).map((tool) => tool.name)
        for (const name of ['plugin_install', 'plugin_restart', 'plugin_set_enabled']) expect(names).toContain(name)

        const folder = copyFixture(path.join(root, 'hello-todos'))
        const install = await call('plugin_install', { folder })
        expect(install.error).toBe(false)
        expect(JSON.parse(install.text)).toMatchObject({ status: 'awaiting_approval', id: 'hello-todos' })
        expect((await manager.overview()).plugins).toEqual([])
        expect(await manager.approve(asked[0].token)).toEqual({ status: 'ok' })

        const off = await call('plugin_set_enabled', { plugin_id: 'hello-todos', enabled: false })
        expect(JSON.parse(off.text)).toMatchObject({ enabled: false, state: 'off' })
        const missing = await call('plugin_set_enabled', { plugin_id: 'hello-todos' })
        expect(missing.error).toBe(true)
        const restart = await call('plugin_restart', { plugin_id: 'nope' })
        expect(restart.error).toBe(true)
        expect(restart.text).toContain('nope')
        const bad = await call('plugin_install', { folder, repo: 'a/b' })
        expect(bad.error).toBe(true)
    } finally {
        manager.stopAll(true)
    }
})
