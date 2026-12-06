import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import fs from 'fs'
import os from 'os'
import path from 'path'
import vm from 'vm'
import { ControlApiServer } from '../../src/main/ControlApiServer'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { handleMcpBody } from '../../src/main/controlApiMcp'
import { PluginFeedbackStore } from '../../src/main/plugins/PluginFeedbackStore'
import { PluginInstaller } from '../../src/main/plugins/pluginInstall'
import { PluginManager } from '../../src/main/plugins/PluginManager'
import { parsePluginManifest } from '../../src/main/plugins/pluginManifest'
import { PLUGIN_PANEL_BRIDGE } from '../../src/main/plugins/pluginPanel'
import { PLUGIN_FEEDBACK_MESSAGE, pluginFeedbackEnabled } from '../../src/shared/plugins'
import { DEFAULT_CONTROL_API } from '../../src/shared/types'

/**
 * T372 — plugin panel feedback without Electron (decision 0016, amended 2026-12-06):
 *  - the store: userData/plugin-feedback/<id>/<fid>.json 0600 in 0700 folders, a picture beside it, Edit/Reopen/Delete,
 *    open → working → done (done refuses working and done again), ids that cannot reach the disk
 *  - the default: on for a folder plugin, off from GitHub, the manifest's `feedback` wins; a non-boolean is refused
 *  - the log kept with an item is masked; the API masks the person's words and the spot's text
 *  - GET /v1/plugins/:id/feedback?open=1 · POST …/working · POST …/done: 401 · 404 · 400 · 409, signed with the caller's name
 *  - MCP plugin_feedback_list · plugin_feedback_working · plugin_feedback_done
 *  - the panel bridge: `window.climanager.feedback.open()` only asks the window to open; a pick is swallowed and reported
 */

const FIXTURE = path.resolve(__dirname, '../fixtures/plugins/hello-todos')
// assembled at run time: the secret scan reads test files too
const FAKE_KEY = ['sk', 'ant', 'api03', 'T372fakefakefakefakefakefakefakefake'].join('-')
const PNG = `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]).toString('base64')}`

const tmp = (): string => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't372-')))
const mode = (file: string): number => fs.statSync(file).mode & 0o777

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

async function makeManager(root: string): Promise<{ manager: PluginManager; changes: () => number }> {
    let changed = 0
    const manager = new PluginManager({
        store: new MemoryStore(),
        installer: new PluginInstaller({ pluginsRoot: path.join(root, 'plugins'), stagingRoot: path.join(root, 'staging') }),
        appVersion: '1.47.0',
        dataRoot: path.join(root, 'plugin-data'),
        onChange: () => void changed++
    })
    await manager.start()
    return { manager, changes: () => changed }
}

async function installFolder(manager: PluginManager, folder: string): Promise<void> {
    const preview = await manager.previewFolder(folder)
    if (preview.status !== 'ok') throw new Error(JSON.stringify(preview))
    expect(await manager.approve(preview.preview.token)).toEqual({ status: 'ok' })
}

function makeService(plugins?: PluginManager | null, sessions: Array<{ id: string; name: string }> = []): ControlApiService {
    const data: Record<string, unknown> = { workspaces: [{ id: 'ws', name: 'WS', path: '/tmp', sessions: sessions.map((s) => ({ ...s, cwd: '/tmp', type: 'regular' })) }] }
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
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t372-'))
    const kept: Record<string, unknown> = {}
    const server = new ControlApiServer({
        service,
        store: { get: (key: string) => kept[key], set: (key: string, value: unknown) => void (kept[key] = value) },
        appVersion: 't372',
        homeDir: home
    })
    const state = await server.apply({ ...DEFAULT_CONTROL_API, enabled: true, port: 0 })
    expect(state.running, state.error).toBe(true)
    const call = async (route: string, init: { method?: string; body?: unknown; auth?: boolean; caller?: string } = {}) => {
        const res = await fetch(state.url + route, {
            method: init.method ?? 'GET',
            headers: {
                ...(init.auth === false ? {} : { Authorization: `Bearer ${state.token}` }),
                'X-Client-Name': 't372',
                ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
                ...(init.caller ? { 'X-Caller-Session': init.caller } : {})
            },
            body: init.body !== undefined ? JSON.stringify(init.body) : undefined
        })
        const text = await res.text()
        return { status: res.status, json: text ? JSON.parse(text) : null }
    }
    const stop = async () => {
        await server.apply({ ...DEFAULT_CONTROL_API, enabled: false })
        fs.rmSync(home, { recursive: true, force: true })
    }
    return { call, stop }
}

const NEW = { text: 'Show the due date', target: { selector: '#list > li:nth-child(1)', text: 'Write the release notes' }, capture: null, log: ['a'], version: { version: '0.1.0', source: { kind: 'folder' as const, path: '/p' } } }

test.describe('T372 feedback store', () => {
    test('kept as 0600 files in 0700 folders, newest first, a picture beside it only when it is a PNG', () => {
        const root = path.join(tmp(), 'plugin-feedback')
        let clock = 1_000
        const store = new PluginFeedbackStore(root, () => clock)
        const first = store.add('hello-todos', { ...NEW, capture: PNG })
        clock += 10
        const second = store.add('hello-todos', { ...NEW, text: '  second\nline  ', capture: 'data:image/png;base64,AAAA' })
        const folder = path.join(root, 'hello-todos')
        expect(mode(root)).toBe(0o700)
        expect(mode(folder)).toBe(0o700)
        expect(mode(path.join(folder, `${first.id}.json`))).toBe(0o600)
        expect(mode(path.join(folder, `${first.id}.png`))).toBe(0o600)
        expect(first.capture).toBe(true)
        expect(second.capture).toBe(false)
        expect(fs.existsSync(path.join(folder, `${second.id}.png`))).toBe(false)
        expect(second.text).toBe('second\nline')
        expect(store.list('hello-todos').map((item) => item.id)).toEqual([second.id, first.id])
        expect(store.capturePath('hello-todos', first.id)).toBe(path.join(folder, `${first.id}.png`))
        expect(store.openCount('hello-todos')).toBe(2)
        // a hand-broken file is skipped, not trusted
        fs.writeFileSync(path.join(folder, 'fb-broken000001.json'), '{nope')
        expect(store.list('hello-todos')).toHaveLength(2)
        expect(() => store.add('hello-todos', { ...NEW, text: '   ' })).toThrow('Write a line first')
    })

    test('open → working → done; done refuses working and done; reopen clears the marks; edit and delete', () => {
        const store = new PluginFeedbackStore(path.join(tmp(), 'fb'))
        const item = store.add('hello-todos', NEW)
        expect(store.markWorking('hello-todos', item.id, 'plugin dev')).toMatchObject({ status: 'working', working: { by: 'plugin dev' } })
        expect(store.markWorking('hello-todos', item.id, 'again').status).toBe('working')
        expect(() => store.markDone('hello-todos', item.id, 'x', '  ')).toThrow('note is required')
        expect(store.markDone('hello-todos', item.id, 'plugin dev', 'Added a due date')).toMatchObject({ status: 'done', done: { by: 'plugin dev', note: 'Added a due date' } })
        expect(() => store.markWorking('hello-todos', item.id, 'x')).toThrow(expect.objectContaining({ code: 'feedback_done' }))
        expect(() => store.markDone('hello-todos', item.id, 'x', 'y')).toThrow(expect.objectContaining({ code: 'feedback_done' }))
        expect(store.openCount('hello-todos')).toBe(0)
        expect(store.reopen('hello-todos', item.id)).toMatchObject({ status: 'open', working: null, done: null })
        expect(store.edit('hello-todos', item.id, 'Changed words').text).toBe('Changed words')
        store.remove('hello-todos', item.id)
        expect(store.list('hello-todos')).toEqual([])
        expect(() => store.remove('hello-todos', item.id)).toThrow(expect.objectContaining({ code: 'feedback_not_found' }))
    })

    test('an id that is not ours never reaches the disk', () => {
        const root = tmp()
        const store = new PluginFeedbackStore(path.join(root, 'fb'))
        fs.writeFileSync(path.join(root, 'secret.json'), JSON.stringify({ id: '../secret', status: 'open' }))
        for (const bad of ['../secret', '..%2Fsecret', 'fb-../../x', 'FB-ABCDEF', 'fb-ab', '']) {
            expect(() => store.get('hello-todos', bad), bad).toThrow(expect.objectContaining({ code: 'feedback_not_found' }))
            expect(store.capturePath('hello-todos', bad)).toBeNull()
        }
        expect(() => store.add('../x', NEW)).toThrow(expect.objectContaining({ code: 'bad_request' }))
        expect(store.list('../x')).toEqual([])
    })
})

test.describe('T372 default and manifest', () => {
    test('on for a folder plugin, off from GitHub, the manifest decides; a non-boolean is refused', () => {
        const folder = { kind: 'folder' as const, path: '/p' }
        const github = { kind: 'github' as const, repo: 'a/b', commit: 'c' }
        expect(pluginFeedbackEnabled(folder, { feedback: null })).toBe(true)
        expect(pluginFeedbackEnabled(folder, null)).toBe(true)
        expect(pluginFeedbackEnabled(folder, { feedback: false })).toBe(false)
        expect(pluginFeedbackEnabled(github, { feedback: null })).toBe(false)
        expect(pluginFeedbackEnabled(github, { feedback: true })).toBe(true)
        const base = { id: 'abc', name: 'A', version: '1.0.0' }
        expect(parsePluginManifest(JSON.stringify({ ...base, feedback: true }))).toMatchObject({ manifest: { feedback: true } })
        expect(parsePluginManifest(JSON.stringify(base))).toMatchObject({ manifest: { feedback: null } })
        for (const bad of ['yes', 1, {}]) expect(parsePluginManifest(JSON.stringify({ ...base, feedback: bad }))).toEqual({ error: '"feedback" must be true or false' })
    })

    test('the manager adds a masked log and the version; a plugin with feedback off refuses Save; overview counts open ones', async () => {
        const root = tmp()
        const { manager, changes } = await makeManager(root)
        try {
            await installFolder(manager, copyPlugin(path.join(root, 'a')))
            await installFolder(manager, copyPlugin(path.join(root, 'b'), (m) => ((m.id = 'quiet-todos'), (m.feedback = false))))
            await manager.setGlobal(true)
            await expect.poll(async () => (await manager.call('hello-todos', 'echo', 1)).ok).toBe(true)
            expect(manager.recordPanelLog('hello-todos', `token=${FAKE_KEY}`)).toBe(true)
            const before = changes()
            const saved = await manager.saveFeedback('hello-todos', { text: 'One line', target: { selector: 'h1', text: 'Todos' }, capture: null, log: ['ignored'], version: 'ignored' })
            expect(saved.status).toBe('ok')
            if (saved.status !== 'ok') return
            expect(changes()).toBeGreaterThan(before)
            expect(saved.item.version).toEqual({ version: '0.1.0', source: { kind: 'folder', path: fs.realpathSync(path.join(root, 'a')) } })
            expect(saved.item.log.length).toBeLessThanOrEqual(20)
            expect(saved.item.log.join('\n')).not.toContain(FAKE_KEY)
            expect(saved.item.log.some((line) => line.startsWith('[panel] '))).toBe(true)
            expect(fs.existsSync(path.join(root, 'plugin-feedback', 'hello-todos', `${saved.item.id}.json`))).toBe(true)
            expect(fs.readdirSync(path.join(root, 'a')).some((name) => name.startsWith('.feedback'))).toBe(false)
            expect(await manager.saveFeedback('quiet-todos', { text: 'x', target: {} })).toEqual({ status: 'refused', message: 'Feedback is off for this plugin' })
            const overview = await manager.overview()
            expect(overview.plugins.find((p) => p.id === 'hello-todos')?.feedback).toEqual({ enabled: true, open: 1 })
            expect(overview.plugins.find((p) => p.id === 'quiet-todos')?.feedback).toEqual({ enabled: false, open: 0 })
        } finally {
            manager.stopAll(true)
        }
    })
})

test.describe('T372 feedback API', () => {
    test('REST: 401 · 404 · 400 · 409, ?open=1, masked words, caller name, then done with a note', async () => {
        const root = tmp()
        const { manager } = await makeManager(root)
        await installFolder(manager, copyPlugin(path.join(root, 'a')))
        const caller = '37200001-0000-4000-8000-000000000001'
        const service = makeService(manager, [{ id: caller, name: 'plugin dev' }])
        const { call, stop } = await serve(service)
        try {
            const saved = await manager.saveFeedback('hello-todos', { text: `use ${FAKE_KEY} here`, target: { selector: '#list', text: `key ${FAKE_KEY}` }, capture: PNG })
            if (saved.status !== 'ok') throw new Error(JSON.stringify(saved))
            const fid = saved.item.id
            const other = await manager.saveFeedback('hello-todos', { text: 'second', target: { selector: 'h1', text: '' }, capture: null })
            if (other.status !== 'ok') throw new Error('save')

            expect((await call('/v1/plugins/hello-todos/feedback', { auth: false })).status).toBe(401)
            expect((await call(`/v1/plugins/hello-todos/feedback/${fid}/working`, { method: 'POST', auth: false })).status).toBe(401)
            expect((await call(`/v1/plugins/hello-todos/feedback/${fid}/done`, { method: 'POST', auth: false, body: { note: 'x' } })).status).toBe(401)
            const missing = await call('/v1/plugins/nope/feedback')
            expect([missing.status, missing.json.error.code]).toEqual([404, 'plugin_not_found'])
            const missingDone = await call(`/v1/plugins/nope/feedback/${fid}/done`, { method: 'POST', body: { note: 'x' } })
            expect([missingDone.status, missingDone.json.error.code]).toEqual([404, 'plugin_not_found'])
            const noItem = await call('/v1/plugins/hello-todos/feedback/fb-000000000000/working', { method: 'POST' })
            expect([noItem.status, noItem.json.error.code]).toEqual([404, 'feedback_not_found'])
            const escape = await call('/v1/plugins/hello-todos/feedback/..%2F..%2Fsecret/working', { method: 'POST' })
            expect([escape.status, escape.json.error.code]).toEqual([404, 'feedback_not_found'])
            expect((await call('/v1/plugins/hello-todos/feedback?open=maybe')).status).toBe(400)

            const all = await call('/v1/plugins/hello-todos/feedback')
            expect(all.status).toBe(200)
            expect(all.json).toMatchObject({ id: 'hello-todos', name: 'Hello Todos', enabled: true, total: 2 })
            const item = all.json.items.find((entry: { id: string }) => entry.id === fid)
            expect(JSON.stringify(item)).not.toContain(FAKE_KEY)
            expect(item.text).toContain('[REDACTED]')
            expect(item.target).toMatchObject({ selector: '#list' })
            expect(item.capturePath).toBe(path.join(root, 'plugin-feedback', 'hello-todos', `${fid}.png`))
            expect(item.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)

            const working = await call(`/v1/plugins/hello-todos/feedback/${fid}/working`, { method: 'POST', caller })
            expect(working.status).toBe(200)
            expect(working.json).toMatchObject({ status: 'working', working: { by: 'plugin dev' } })
            const noNote = await call(`/v1/plugins/hello-todos/feedback/${fid}/done`, { method: 'POST', body: {} })
            expect([noNote.status, noNote.json.error.code]).toEqual([400, 'bad_request'])
            const done = await call(`/v1/plugins/hello-todos/feedback/${fid}/done`, { method: 'POST', body: { note: 'Masked the key' } })
            expect(done.status).toBe(200)
            expect(done.json).toMatchObject({ status: 'done', done: { by: 't372', note: 'Masked the key' } })
            const again = await call(`/v1/plugins/hello-todos/feedback/${fid}/working`, { method: 'POST' })
            expect([again.status, again.json.error.code]).toEqual([409, 'feedback_done'])
            const doneAgain = await call(`/v1/plugins/hello-todos/feedback/${fid}/done`, { method: 'POST', body: { note: 'x' } })
            expect([doneAgain.status, doneAgain.json.error.code]).toEqual([409, 'feedback_done'])

            const open = await call('/v1/plugins/hello-todos/feedback?open=1')
            expect(open.json.total).toBe(1)
            expect(open.json.items.map((entry: { id: string }) => entry.id)).toEqual([other.item.id])
            const plugins = await call('/v1/plugins')
            expect(plugins.json.plugins[0].feedback).toEqual({ enabled: true, open: 1 })
        } finally {
            await stop()
            manager.stopAll(true)
        }
        const off = await serve(makeService(undefined))
        try {
            const res = await off.call('/v1/plugins/hello-todos/feedback')
            expect([res.status, res.json.error.code]).toEqual([503, 'unavailable'])
        } finally {
            await off.stop()
        }
    })

    test('MCP: the three tools match REST and report domain errors as tool errors', async () => {
        const root = tmp()
        const { manager } = await makeManager(root)
        await installFolder(manager, copyPlugin(path.join(root, 'a')))
        const service = makeService(manager)
        const saved = await manager.saveFeedback('hello-todos', { text: 'From the list', target: { selector: 'h1', text: 'Todos' }, capture: null })
        if (saved.status !== 'ok') throw new Error('save')
        const rpc = async (method: string, params?: unknown) => {
            const out = await handleMcpBody(service, JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), 't372', 't372-mcp', new AbortController().signal)
            return out as { result?: { tools?: Array<{ name: string; inputSchema: { required?: string[] } }>; content?: Array<{ text: string }>; isError?: boolean } } | null
        }
        const tools = (await rpc('tools/list'))?.result?.tools ?? []
        expect(tools.find((t) => t.name === 'plugin_feedback_list')?.inputSchema.required).toEqual(['plugin_id'])
        expect(tools.find((t) => t.name === 'plugin_feedback_working')?.inputSchema.required).toEqual(['plugin_id', 'feedback_id'])
        expect(tools.find((t) => t.name === 'plugin_feedback_done')?.inputSchema.required).toEqual(['plugin_id', 'feedback_id', 'note'])
        const text = (out: Awaited<ReturnType<typeof rpc>>) => JSON.parse(out?.result?.content?.[0]?.text ?? 'null')
        const listed = text(await rpc('tools/call', { name: 'plugin_feedback_list', arguments: { plugin_id: 'hello-todos', open_only: true } }))
        expect(listed).toMatchObject({ id: 'hello-todos', total: 1, items: [{ id: saved.item.id, text: 'From the list' }] })
        expect(text(await rpc('tools/call', { name: 'plugin_feedback_working', arguments: { plugin_id: 'hello-todos', feedback_id: saved.item.id } }))).toMatchObject({ status: 'working', working: { by: 't372-mcp' } })
        expect(text(await rpc('tools/call', { name: 'plugin_feedback_done', arguments: { plugin_id: 'hello-todos', feedback_id: saved.item.id, note: 'Done in MCP' } }))).toMatchObject({ status: 'done', done: { note: 'Done in MCP' } })
        const refused = await rpc('tools/call', { name: 'plugin_feedback_done', arguments: { plugin_id: 'hello-todos', feedback_id: saved.item.id, note: 'again' } })
        expect(refused?.result?.isError).toBe(true)
        expect(refused?.result?.content?.[0]?.text).toContain('feedback_done')
        const missing = await rpc('tools/call', { name: 'plugin_feedback_list', arguments: { plugin_id: 'nope' } })
        expect(missing?.result?.isError).toBe(true)
        expect(missing?.result?.content?.[0]?.text).toContain('plugin_not_found')
    })
})

test.describe('T372 panel bridge', () => {
    test('feedback.open() only asks the window; a pick swallows the click and reports the spot; Esc cancels', () => {
        const posted: Array<Record<string, unknown>> = []
        const listeners = new Map<string, Array<(event: unknown) => void>>()
        const win: Record<string, unknown> = {
            addEventListener: (type: string, fn: (event: unknown) => void) => listeners.set(type, [...(listeners.get(type) ?? []), fn])
        }
        const parent = { postMessage: (message: Record<string, unknown>) => posted.push(message) }
        const body = { nodeType: 1, tagName: 'BODY' }
        const html = { nodeType: 1, tagName: 'HTML', style: { cursor: '' } }
        const list = { nodeType: 1, tagName: 'UL', id: 'list', parentElement: body, children: [] as unknown[] }
        const items = [0, 1, 2].map((i) => ({ nodeType: 1, tagName: 'LI', id: '', parentElement: list, innerText: ` Todo   ${i} `, getBoundingClientRect: () => ({ left: 10, top: 20 + i * 18, width: 300, height: 18 }) }))
        list.children = items
        const context = vm.createContext({
            window: win,
            parent,
            document: { addEventListener: () => undefined, body, documentElement: html, querySelector: () => items[1] },
            console: { error: () => undefined },
            setTimeout: (fn: () => void) => fn(),
            clearTimeout: () => undefined,
            Date,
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
        const api = (win as { climanager: { call: unknown; feedback: { open: () => void } } }).climanager
        expect(Object.isFrozen(api)).toBe(true)
        expect(Object.isFrozen(api.feedback)).toBe(true)
        api.feedback.open()
        expect(posted.at(-1)).toEqual({ type: PLUGIN_FEEDBACK_MESSAGE, action: 'open' })

        const event = (target: unknown) => {
            const e = { target, prevented: false, stopped: false, key: '', preventDefault: () => void (e.prevented = true), stopPropagation: () => void (e.stopped = true) }
            return e
        }
        // not picking: a click is the page's
        const free = event(items[0])
        dispatch('click', free)
        expect(free.prevented).toBe(false)
        // a message not from the parent window is ignored
        dispatch('message', { source: {}, data: { type: PLUGIN_FEEDBACK_MESSAGE, action: 'pick' } })
        dispatch('click', free)
        expect(free.prevented).toBe(false)

        dispatch('message', { source: parent, data: { type: PLUGIN_FEEDBACK_MESSAGE, action: 'pick' } })
        expect(html.style.cursor).toBe('crosshair')
        dispatch('mousemove', event(items[0]))
        expect(posted.at(-1)).toEqual({ type: PLUGIN_FEEDBACK_MESSAGE, action: 'hover', rect: { x: 10, y: 20, width: 300, height: 18 } })
        const down = event(items[0])
        dispatch('mousedown', down)
        expect(down.prevented && down.stopped).toBe(true)
        const click = event(items[0])
        dispatch('click', click)
        expect(click.prevented).toBe(true)
        expect(posted.at(-1)).toEqual({ type: PLUGIN_FEEDBACK_MESSAGE, action: 'picked', selector: '#list > li:nth-child(1)', text: 'Todo 0', rect: { x: 10, y: 20, width: 300, height: 18 } })
        expect(html.style.cursor).toBe('')

        dispatch('message', { source: parent, data: { type: PLUGIN_FEEDBACK_MESSAGE, action: 'pick' } })
        const esc = Object.assign(event(body), { key: 'Escape' })
        dispatch('keydown', esc)
        expect(posted.at(-1)).toEqual({ type: PLUGIN_FEEDBACK_MESSAGE, action: 'cancel' })
        const after = event(items[2])
        dispatch('click', after)
        expect(after.prevented).toBe(false)

        dispatch('message', { source: parent, data: { type: PLUGIN_FEEDBACK_MESSAGE, action: 'show', selector: '#list > li:nth-child(2)' } })
        expect(posted.at(-1)).toEqual({ type: PLUGIN_FEEDBACK_MESSAGE, action: 'spot', rect: { x: 10, y: 38, width: 300, height: 18 } })
    })
})
