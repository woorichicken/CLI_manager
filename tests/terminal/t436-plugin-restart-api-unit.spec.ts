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
import { DEFAULT_CONTROL_API } from '../../src/shared/types'

/**
 * T436 — Plugin Restart Control API (POST /v1/plugins/:id/restart · MCP restart_plugin), without Electron.
 *
 *  - 401 without bearer token, 404 plugin_not_found, 503 unavailable
 *  - 409 plugins_off when the global Plugins switch is off, 409 plugin_off when the plugin's own switch is off
 *    (decision 0016: Restart never flips switches on)
 *  - 200 returns only { id, state, reason }, replaces the running server process with a new PID, and picks up folder edits
 *  - broken manifest after edit returns { id, state: 'broken', reason }
 *  - MCP restart_plugin matches REST and returns domain errors as tool errors
 */

const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 't436-'))

class MemoryStore {
    data = new Map<string, unknown>()
    get(key: string): unknown {
        return this.data.get(key)
    }
    set(key: string, value: unknown): void {
        this.data.set(key, JSON.parse(JSON.stringify(value)))
    }
}

function makePluginFolder(dir: string, versionTag = 'v1'): string {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(
        path.join(dir, 'climanager-plugin.json'),
        JSON.stringify(
            {
                id: 'restart-demo',
                name: 'Restart Demo',
                version: '0.1.0',
                server: 'server.cjs'
            },
            null,
            2
        )
    )
    fs.writeFileSync(
        path.join(dir, 'server.cjs'),
        `const readline = require('readline')
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', (line) => {
    const req = JSON.parse(line)
    if (req.method === 'info') {
        process.stdout.write(JSON.stringify({ id: req.id, result: { pid: process.pid, tag: ${JSON.stringify(versionTag)} } }) + '\\n')
    } else {
        process.stdout.write(JSON.stringify({ id: req.id, error: { message: 'unknown' } }) + '\\n')
    }
})
`
    )
    return dir
}

async function makeManager(root: string, onRestart?: (id: string) => void): Promise<PluginManager> {
    const store = new MemoryStore()
    const installer = new PluginInstaller({ pluginsRoot: path.join(root, 'plugins'), stagingRoot: path.join(root, 'staging') })
    const manager = new PluginManager({
        store,
        installer,
        appVersion: '1.49.0',
        dataRoot: path.join(root, 'data'),
        onChange: () => undefined,
        onRestart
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
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t436-'))
    const kept: Record<string, unknown> = {}
    const server = new ControlApiServer({
        service,
        store: { get: (key: string) => kept[key], set: (key: string, value: unknown) => void (kept[key] = value) },
        appVersion: 't436',
        homeDir: home
    })
    const state = await server.apply({ ...DEFAULT_CONTROL_API, enabled: true, port: 0 })
    expect(state.running, state.error).toBe(true)
    const post = async (route: string, auth = true) => {
        const res = await fetch(state.url + route, {
            method: 'POST',
            headers: auth ? { Authorization: `Bearer ${state.token}`, 'X-Client-Name': 't436' } : {}
        })
        const text = await res.text()
        return { status: res.status, json: text ? JSON.parse(text) : null }
    }
    const stop = async () => {
        await server.apply({ ...DEFAULT_CONTROL_API, enabled: false })
        fs.rmSync(home, { recursive: true, force: true })
    }
    return { post, stop }
}

async function waitInfo(manager: PluginManager, id: string): Promise<{ pid: number; tag: string }> {
    const deadline = Date.now() + 8_000
    while (Date.now() < deadline) {
        const res = await manager.call(id, 'info', {})
        if (res.ok) return res.result as { pid: number; tag: string }
        await new Promise((r) => setTimeout(r, 50))
    }
    throw new Error('plugin server did not answer info')
}

async function mcpCall(service: ControlApiService, name: string, args: Record<string, unknown>) {
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
    const raw = await handleMcpBody(service, body, '1.49.0', 't436', new AbortController().signal)
    return raw as { result: { isError?: boolean; content: Array<{ text: string }> } }
}

test.describe('T436 Plugin Restart Control API & MCP', () => {
    test('REST enforces 401, 404, 503, 409 (global off / plugin off), restarts with new PID, and reports broken manifest', async () => {
        const root = tmp()
        const restartedEvents: string[] = []
        const manager = await makeManager(root, (id) => restartedEvents.push(id))
        const folder = makePluginFolder(path.join(root, 'demo'), 'v1')
        await installFolder(manager, folder)
        const service = makeService(manager)
        const { post, stop } = await serve(service)

        try {
            // 401 without bearer token
            expect((await post('/v1/plugins/restart-demo/restart', false)).status).toBe(401)

            // 404 for unknown plugin id
            const missing = await post('/v1/plugins/no-such-plugin/restart')
            expect([missing.status, missing.json.error.code]).toEqual([404, 'plugin_not_found'])

            // 409 when global Plugins switch is off (decision 0016: nothing starts)
            const globalOff = await post('/v1/plugins/restart-demo/restart')
            expect([globalOff.status, globalOff.json.error.code]).toEqual([409, 'plugins_off'])
            expect((await manager.statusById('restart-demo'))?.state).toBe('off')

            // Turn global switch ON, turn this plugin's own switch OFF → 409 plugin_off
            await manager.setGlobal(true)
            await manager.setEnabled('restart-demo', false)
            const pluginOff = await post('/v1/plugins/restart-demo/restart')
            expect([pluginOff.status, pluginOff.json.error.code]).toEqual([409, 'plugin_off'])
            expect((await manager.statusById('restart-demo'))?.state).toBe('off')

            // Turn plugin ON → running with PID1
            await manager.setEnabled('restart-demo', true)
            const first = await waitInfo(manager, 'restart-demo')
            expect(first.tag).toBe('v1')

            // Edit folder plugin on disk, then restart via REST → new PID & picks up edit, returns only { id, state, reason }
            makePluginFolder(folder, 'v2')
            const restarted = await post('/v1/plugins/restart-demo/restart')
            expect(restarted.status).toBe(200)
            expect(Object.keys(restarted.json).sort()).toEqual(['id', 'reason', 'state'])
            expect(restarted.json).toEqual({ id: 'restart-demo', state: 'running', reason: null })

            const second = await waitInfo(manager, 'restart-demo')
            expect(second.pid).not.toBe(first.pid)
            expect(second.tag).toBe('v2')
            expect(restartedEvents).toEqual(['restart-demo'])

            // MCP restart_plugin: succeeds and spawns PID3
            makePluginFolder(folder, 'v3')
            const mcpRes = await mcpCall(service, 'restart_plugin', { plugin_id: 'restart-demo' })
            expect(mcpRes.result.isError).toBeFalsy()
            expect(JSON.parse(mcpRes.result.content[0].text)).toEqual({ id: 'restart-demo', state: 'running', reason: null })
            const third = await waitInfo(manager, 'restart-demo')
            expect(third.pid).not.toBe(second.pid)
            expect(third.tag).toBe('v3')
            expect(restartedEvents).toEqual(['restart-demo', 'restart-demo'])

            // MCP domain errors return isError
            const mcpMissing = await mcpCall(service, 'restart_plugin', { plugin_id: 'no-such' })
            expect(mcpMissing.result.isError).toBe(true)

            // Broken manifest after edit: returns state='broken' and non-null reason (does NOT emit onRestart)
            fs.writeFileSync(path.join(folder, 'climanager-plugin.json'), '{not valid json')
            const broken = await post('/v1/plugins/restart-demo/restart')
            expect(broken.status).toBe(200)
            expect(broken.json.id).toBe('restart-demo')
            expect(broken.json.state).toBe('broken')
            expect(typeof broken.json.reason).toBe('string')
            expect(broken.json.reason.length).toBeGreaterThan(0)
            expect(restartedEvents).toEqual(['restart-demo', 'restart-demo'])
        } finally {
            await stop()
            manager.stopAll(true)
            fs.rmSync(root, { recursive: true, force: true })
        }

        // 503 when plugins collaborator is not wired
        const unwired = await serve(makeService(null))
        try {
            const res = await unwired.post('/v1/plugins/restart-demo/restart')
            expect([res.status, res.json.error.code]).toEqual([503, 'unavailable'])
        } finally {
            await unwired.stop()
        }
    })
})
