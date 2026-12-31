import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { ControlApiServer } from '../../src/main/ControlApiServer'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { handleMcpBody } from '../../src/main/controlApiMcp'
import { applySettingsPatch, SETTING_KEYS, SETTING_RULES, SETTINGS_ELSEWHERE } from '../../src/main/settingsApi'
import { DEFAULT_CONTROL_API, mergeChangedFields, withChangedSettings, type UserSettings } from '../../src/shared/types'

/**
 * T488 — settings through the Control API (rule 2026-12-16): one table says what the API may change, every key of
 * UserSettings is in it, a patch is checked whole before anything is written, and REST · MCP reach it. Electron-free.
 */

const TYPES = path.join(__dirname, '../../src/shared/types.ts')

function userSettingsKeys(): string[] {
    const source = fs.readFileSync(TYPES, 'utf8')
    const start = source.indexOf('export interface UserSettings {')
    expect(start).toBeGreaterThan(-1)
    const keys: string[] = []
    let depth = 0
    for (const line of source.slice(start).split('\n').slice(1)) {
        if (depth === 0 && /^}/.test(line)) break
        const key = depth === 0 ? /^ {4}([A-Za-z0-9_]+)\??:/.exec(line)?.[1] : undefined
        if (key) keys.push(key)
        depth += (line.match(/{/g)?.length ?? 0) - (line.match(/}/g)?.length ?? 0)
    }
    return keys
}

const REQUIRED_OPEN = [
    'keepSessionsAcrossRestarts',
    'portMonitorEnabled',
    'portFilter',
    'ignoredPorts',
    'ignoredProcesses',
    'worktreePath',
    'showWorktrees',
    'loopDetection',
    'statusCommand',
    'statusActionCommand',
    'feedbackEmail'
]

interface Fixture {
    service: ControlApiService
    saved: { settings: UserSettings | undefined }
    commits: Array<{ next: UserSettings; changed: string[] }>
}

function make(initial?: Partial<UserSettings>): Fixture {
    const saved = { settings: initial as UserSettings | undefined }
    const commits: Fixture['commits'] = []
    const data: Record<string, unknown> = { workspaces: [] }
    const keyStore = { get: (key: string) => (key === 'settings' ? saved.settings : data[key]), set: (key: string, value: unknown) => void (data[key] = value) }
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
        remoteHosts: () => [],
        sessionsFromOtherMacs: { get: () => ({ enabled: true }), set: (enabled: boolean) => ({ enabled }) },
        settings: {
            get: () => saved.settings,
            commit: (next: UserSettings, changed: string[]) => {
                saved.settings = next
                commits.push({ next, changed })
            }
        }
    } as unknown as ControlApiDeps)
    return { service, saved, commits }
}

async function refusal(run: () => Promise<unknown>): Promise<{ status: number; code: string; message: string; details?: Record<string, unknown> }> {
    try {
        await run()
    } catch (error) {
        const e = error as { status: number; code: string; message: string; details?: Record<string, unknown> }
        return { status: e.status, code: e.code, message: e.message, details: e.details }
    }
    throw new Error('the call did not refuse')
}

test.describe('T488 settings API — the table', () => {
    test('every top-level key of UserSettings has a row, and nothing else does', () => {
        const keys = userSettingsKeys()
        expect(keys.length).toBeGreaterThan(40)
        expect([...SETTING_KEYS].sort()).toEqual([...keys].sort())
    })

    test('a closed row says why; the connection keys the person asked for are open', () => {
        for (const key of SETTING_KEYS) {
            const rule = SETTING_RULES[key]
            if (rule.access !== 'open') expect(rule.reason.length, key).toBeGreaterThan(10)
        }
        for (const key of REQUIRED_OPEN) expect(SETTING_RULES[key as keyof UserSettings].access, key).toBe('open')
        for (const key of ['agentHooks', 'hooks', 'phone'] as const) expect(SETTING_RULES[key].access, key).toBe('locked')
        const api = SETTING_RULES.controlApi
        expect(api.access).toBe('open')
        expect(Object.keys(api.access === 'open' ? api.lockedFields ?? {} : {}).sort()).toEqual(['enabled', 'port'])
    })
})

test.describe('T488 settings API — a patch', () => {
    test('changes only what was sent; an object is merged one level; null brings the default back', () => {
        const current = { theme: 'dark', fontSize: 14, defaultShell: 'zsh', defaultEditor: 'vscode', portFilter: { enabled: true, minPort: 3000, maxPort: 9000 }, statusCommand: 'queues status --json' } as UserSettings
        const result = applySettingsPatch(current, { portFilter: { enabled: false }, portMonitorEnabled: false, statusCommand: null, ignoredPorts: [5173, 5173, 8080] })
        expect(result.ok).toBe(true)
        if (!result.ok) return
        expect(result.next.portFilter).toEqual({ enabled: false, minPort: 3000, maxPort: 9000 })
        expect(result.next.portMonitorEnabled).toBe(false)
        expect('statusCommand' in result.next).toBe(false)
        expect(result.next.ignoredPorts).toEqual([5173, 8080])
        expect(result.next.theme).toBe('dark')
        expect([...result.changed].sort()).toEqual(['ignoredPorts', 'portFilter', 'portMonitorEnabled', 'statusCommand'])
    })

    test('the same value again changes nothing', () => {
        const result = applySettingsPatch({ portMonitorEnabled: false } as UserSettings, { portMonitorEnabled: false })
        expect(result.ok && result.changed).toEqual([])
    })

    test('loop detection merges onto the defaults and checks its pattern', () => {
        const ok = applySettingsPatch(undefined, { loopDetection: { countMode: 'start', customPattern: '^DONE\\b' } })
        expect(ok.ok && ok.next.loopDetection).toEqual({ countMode: 'start', debounceMs: 3000, stoppedIdleMs: 120000, customPattern: '^DONE\\b' })
        const badPattern = applySettingsPatch(undefined, { loopDetection: { customPattern: '(' } })
        expect(badPattern).toMatchObject({ ok: false, status: 400, code: 'bad_setting', details: { key: 'loopDetection' } })
        expect(applySettingsPatch(undefined, { loopDetection: { countMode: 'later' } })).toMatchObject({ ok: false, code: 'bad_setting' })
        expect(applySettingsPatch(undefined, { loopDetection: { countMod: 'start' } })).toMatchObject({ ok: false, code: 'bad_setting' })
    })

    test('bad values are refused with the key named', () => {
        const cases: Array<[Record<string, unknown>, string]> = [
            [{ portFilter: { minPort: 9000, maxPort: 3000 } }, 'portFilter'],
            [{ portFilter: { minPort: 0 } }, 'portFilter'],
            [{ ignoredPorts: [70000] }, 'ignoredPorts'],
            [{ ignoredPorts: '3000' }, 'ignoredPorts'],
            [{ keepSessionsAcrossRestarts: 'yes' }, 'keepSessionsAcrossRestarts'],
            [{ statusCommand: 'queues status\nrm -rf ~' }, 'statusCommand'],
            [{ feedbackEmail: 'not an email' }, 'feedbackEmail'],
            [{ terminalLinkSchemes: ['javascript'] }, 'terminalLinkSchemes'],
            [{ hiddenHeaderButtons: ['nope'] }, 'hiddenHeaderButtons'],
            [{ fontSize: 40 }, 'fontSize'],
            [{ defaultShell: '' }, 'defaultShell'],
            [{ fontSize: null }, 'fontSize']
        ]
        for (const [patch, key] of cases) {
            const result = applySettingsPatch({ fontSize: 14 } as UserSettings, patch)
            expect(result, JSON.stringify(patch)).toMatchObject({ ok: false, status: 400, code: 'bad_setting', details: { key } })
        }
    })

    test('locked and read-only keys refuse the whole patch with the reason; the API cannot switch or move itself', () => {
        for (const patch of [{ agentHooks: { enabled: true } }, { hooks: { enabled: false } }, { phone: { enabled: true } }, { github: { username: 'x' } }, { portActionLogs: [] }]) {
            const key = Object.keys(patch)[0]
            const result = applySettingsPatch(undefined, { portMonitorEnabled: false, ...patch })
            expect(result, key).toMatchObject({ ok: false, status: 403, code: 'setting_locked', details: { key } })
            expect(result.ok === false && (result.details.reason as string).length).toBeGreaterThan(10)
        }
        expect(applySettingsPatch(undefined, { controlApi: { enabled: false } })).toMatchObject({ ok: false, status: 403, details: { key: 'controlApi.enabled' } })
        expect(applySettingsPatch(undefined, { controlApi: { port: 1234 } })).toMatchObject({ ok: false, status: 403, details: { key: 'controlApi.port' } })
        const off = { controlApi: { enabled: false, port: 47821, aiFolderName: 'AI Work' } } as UserSettings
        expect(applySettingsPatch(off, { controlApi: null }), 'null would bring back the default: on').toMatchObject({ ok: false, status: 403, code: 'setting_locked' })
        expect(applySettingsPatch(off, { controlApi: { enabled: null } })).toMatchObject({ ok: false, status: 403, details: { key: 'controlApi.enabled' } })
        const folder = applySettingsPatch({ controlApi: { enabled: true, port: 47821, aiFolderName: 'AI Work' } } as UserSettings, { controlApi: { aiFolderName: 'Agents', enabled: true, port: 47821 } })
        expect(folder.ok && folder.next.controlApi).toEqual({ ...DEFAULT_CONTROL_API, aiFolderName: 'Agents' })
    })

    test('unknown keys, keys with their own route and empty patches are refused', () => {
        expect(applySettingsPatch(undefined, { portMonitor: true })).toMatchObject({ ok: false, status: 400, code: 'unknown_setting' })
        expect(applySettingsPatch(undefined, { sessionsFromOtherMacs: true })).toMatchObject({ ok: false, status: 400, code: 'other_route', details: { path: '/v1/sessions-from-other-macs' } })
        expect(applySettingsPatch(undefined, {})).toMatchObject({ ok: false, status: 400 })
        expect(applySettingsPatch(undefined, [true])).toMatchObject({ ok: false, status: 400 })
    })

    test('null on a field of an object setting brings that field\'s default back, never leaves it out (review)', () => {
        const result = applySettingsPatch({ portFilter: { enabled: true, minPort: 4000, maxPort: 5000 } } as UserSettings, { portFilter: { minPort: null, enabled: null } })
        expect(result.ok && result.next.portFilter).toEqual({ enabled: true, minPort: 3000, maxPort: 5000 })
        expect(applySettingsPatch(undefined, { loopDetection: { stoppedIdleMs: 0 } }), 'Settings asks for 10 s at least').toMatchObject({ ok: false, code: 'bad_setting' })
        expect(applySettingsPatch(undefined, { loopDetection: { stoppedIdleMs: 10_000 } }).ok).toBe(true)
        expect(applySettingsPatch(undefined, { portFilter: null }), 'no portFilter shows every port; the default filters').toMatchObject({ ok: false, code: 'bad_setting' })
        expect(applySettingsPatch(undefined, { portFilter: { ['__proto__']: 1 } }), 'a field named like a prototype key').toMatchObject({ ok: false, status: 400, code: 'bad_setting' })
        expect(applySettingsPatch(undefined, JSON.parse('{"portFilter":{"__proto__":1}}'))).toMatchObject({ ok: false, status: 400 })
        expect(applySettingsPatch(undefined, { portFilter: { toString: 1 } })).toMatchObject({ ok: false, status: 400, code: 'bad_setting' })
    })

    test('a patch says what each changed key was before it, object settings with their defaults', () => {
        const result = applySettingsPatch(undefined, { portFilter: { enabled: false }, portMonitorEnabled: false })
        expect(result.ok && result.previous).toEqual({ portFilter: { enabled: true, minPort: 3000, maxPort: 9000 }, portMonitorEnabled: undefined })
        // nothing saved before: the window's edited minPort is not a field the API changed
        const edited = { portFilter: { enabled: true, minPort: 4000, maxPort: 9000 } } as UserSettings
        if (result.ok) expect(withChangedSettings(edited, result.next, result.changed, result.previous).portFilter).toEqual({ enabled: false, minPort: 4000, maxPort: 9000 })
    })

    test('an open Settings window keeps an unsaved edit to another field of the same object (review)', () => {
        const loaded = { portFilter: { enabled: true, minPort: 3000, maxPort: 9000 }, fontSize: 14 } as UserSettings
        const edited = { portFilter: { enabled: true, minPort: 4000, maxPort: 9000 }, fontSize: 16 } as UserSettings
        const saved = { portFilter: { enabled: false, minPort: 3000, maxPort: 9000 }, fontSize: 14 } as UserSettings
        expect(withChangedSettings(edited, saved, ['portFilter'], loaded)).toEqual({ portFilter: { enabled: false, minPort: 4000, maxPort: 9000 }, fontSize: 16 })
        expect(withChangedSettings(edited, saved, ['portFilter']).portFilter, 'without a baseline (the App) the saved object wins').toEqual(saved.portFilter)
        expect(mergeChangedFields({ countMode: 'settle', debounceMs: 5000 }, { countMode: 'start', debounceMs: 3000 }, { countMode: 'settle', debounceMs: 3000 })).toEqual({ countMode: 'start', debounceMs: 5000 })
    })

    test('a window copy takes the changed keys and keeps its others', () => {
        const copy = { theme: 'dark', fontSize: 16, statusCommand: 'old', portMonitorEnabled: true } as UserSettings
        const saved = { theme: 'dark', fontSize: 14, portMonitorEnabled: false } as UserSettings
        expect(withChangedSettings(copy, saved, ['portMonitorEnabled', 'statusCommand'])).toEqual({ theme: 'dark', fontSize: 16, portMonitorEnabled: false })
    })
})

test.describe('T488 settings API — service, REST and MCP', () => {
    test('GET lists values, access and the routes elsewhere; PATCH commits once; nothing written when refused', async () => {
        const { service, saved, commits } = make({ portMonitorEnabled: true, statusCommand: 'queues status --json' })
        const view = await service.getSettings()
        expect(Object.keys(view.settings).sort()).toEqual([...SETTING_KEYS].sort())
        expect(view.settings.statusCommand).toBe('queues status --json')
        expect(view.settings.theme).toBeNull()
        expect(view.keys.phone).toMatchObject({ access: 'locked' })
        expect(view.elsewhere.map((entry) => entry.path)).toEqual(SETTINGS_ELSEWHERE.map((entry) => entry.path))
        expect(view.elsewhere.find((entry) => entry.name === 'sessionsFromOtherMacs')?.value).toEqual({ enabled: true })

        expect(await refusal(() => service.updateSettings({ portMonitorEnabled: false, phone: { enabled: true } }))).toMatchObject({ status: 403, code: 'setting_locked' })
        expect(commits).toHaveLength(0)
        expect(saved.settings?.portMonitorEnabled).toBe(true)

        const done = await service.updateSettings({ portMonitorEnabled: false, keepSessionsAcrossRestarts: true })
        expect(done.changed.sort()).toEqual(['keepSessionsAcrossRestarts', 'portMonitorEnabled'])
        expect(done.settings.keepSessionsAcrossRestarts).toBe(true)
        expect(commits).toHaveLength(1)
        await service.updateSettings({ portMonitorEnabled: false })
        expect(commits, 'no change, no commit').toHaveLength(1)
    })

    test('over HTTP: PATCH and POST change the value, GET carries no token; MCP reads and writes the same', async () => {
        const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t488-'))
        const { service, saved } = make({ portMonitorEnabled: true })
        const data: Record<string, unknown> = {}
        const server = new ControlApiServer({ service, store: { get: (key: string) => data[key], set: (key: string, value: unknown) => void (data[key] = value) }, appVersion: 't488', homeDir: home })
        const before = process.env.CLIMANAGER_HOME
        process.env.CLIMANAGER_HOME = home
        try {
            const state = await server.apply({ ...DEFAULT_CONTROL_API, enabled: true, port: 0 })
            expect(state.running, state.error).toBe(true)
            const call = (method: string, body?: unknown) =>
                fetch(state.url + '/v1/settings', {
                    method,
                    headers: { Authorization: `Bearer ${state.token}`, 'Content-Type': 'application/json' },
                    body: body === undefined ? undefined : JSON.stringify(body)
                })
            const got = await call('GET')
            expect(got.status).toBe(200)
            const text = await got.text()
            expect(text).not.toContain(state.token!)
            expect(JSON.parse(text).settings.portMonitorEnabled).toBe(true)

            const patched = await call('PATCH', { portMonitorEnabled: false })
            expect(patched.status).toBe(200)
            expect((await patched.json()).changed).toEqual(['portMonitorEnabled'])
            expect(saved.settings?.portMonitorEnabled).toBe(false)

            const posted = await call('POST', { showWorktrees: false })
            expect(posted.status).toBe(200)
            expect(saved.settings?.showWorktrees).toBe(false)

            const locked = await call('PATCH', { agentHooks: { enabled: true } })
            expect(locked.status).toBe(403)
            expect((await locked.json()).error).toMatchObject({ code: 'setting_locked', key: 'agentHooks' })

            const mcp = async (name: string, args: Record<string, unknown>) =>
                handleMcpBody(service, JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }), 't488', 't488', new AbortController().signal)
            const read = (await mcp('get_settings', {})) as { result: { content: Array<{ text: string }>; isError?: boolean } }
            expect(JSON.parse(read.result.content[0].text).settings.showWorktrees).toBe(false)
            const wrote = (await mcp('update_settings', { settings: { statusCommand: 'queues status --json' } })) as { result: { content: Array<{ text: string }> } }
            expect(JSON.parse(wrote.result.content[0].text).changed).toEqual(['statusCommand'])
            expect(saved.settings?.statusCommand).toBe('queues status --json')
            const refused = (await mcp('update_settings', { settings: { phone: { enabled: true } } })) as { result: { content: Array<{ text: string }>; isError?: boolean } }
            expect(refused.result.isError).toBe(true)
            expect(refused.result.content[0].text).toContain('setting_locked')
        } finally {
            await server.apply({ ...DEFAULT_CONTROL_API, enabled: false })
            if (before === undefined) delete process.env.CLIMANAGER_HOME
            else process.env.CLIMANAGER_HOME = before
            fs.rmSync(home, { recursive: true, force: true })
        }
    })
})
