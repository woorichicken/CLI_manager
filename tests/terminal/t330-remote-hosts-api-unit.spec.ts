import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { handleMcpBody } from '../../src/main/controlApiMcp'
import { REMOTE_HOSTS_KEY, RemoteHostStore } from '../../src/main/RemoteHostStore'
import { readRemoteHosts, type RemoteHost } from '../../src/shared/remoteHosts'

/**
 * T330 — the Control API adds, edits and deletes Settings › Remote hosts entries (decision 0021, amended
 * 2026-12-05). The API goes through the same store and checks as Settings, marks what it adds, and edits or
 * deletes only those: the person's own entries answer 403 added_by_user. Electron-free.
 */

interface Fixture {
    service: ControlApiService
    store: RemoteHostStore
    data: Record<string, unknown>
    changes: RemoteHost[][]
}

function make(options: { withStore?: boolean; otherMacs?: { enabled: boolean; sets: boolean[] } } = {}): Fixture {
    const data: Record<string, unknown> = { workspaces: [] }
    const changes: RemoteHost[][] = []
    const keyStore = { get: (key: string) => data[key], set: (key: string, value: unknown) => void (data[key] = value) }
    const store = new RemoteHostStore(keyStore, (hosts) => changes.push(hosts))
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
        remoteHosts: () => store.list(),
        ...(options.withStore === false ? {} : { remoteHostStore: store }),
        ...(options.otherMacs
            ? {
                sessionsFromOtherMacs: {
                    get: () => ({ enabled: options.otherMacs!.enabled }),
                    set: (enabled: boolean) => {
                        options.otherMacs!.enabled = enabled
                        options.otherMacs!.sets.push(enabled)
                        return { enabled }
                    }
                }
            }
            : {})
    } as unknown as ControlApiDeps)
    return { service, store, data, changes }
}

function refusal(run: () => unknown): { status: number; code: string; message: string } {
    try {
        run()
    } catch (error) {
        const e = error as { status: number; code: string; message: string }
        return { status: e.status, code: e.code, message: e.message }
    }
    throw new Error('the call did not refuse')
}

const stored = (data: Record<string, unknown>): Array<Record<string, unknown>> => (data[REMOTE_HOSTS_KEY] as Array<Record<string, unknown>>) ?? []

test.describe('T330 remote hosts API — add', () => {
    test('adds through the store: checked, marked api, every window told', () => {
        const { service, data, changes } = make()
        const { host } = service.addRemoteHost({
            name: 'Build box',
            target: 'bob@build-box:2222',
            defaultCwd: '~/work',
            claudeAccount: { mode: 'aswap' }
        })
        expect(host).toMatchObject({
            name: 'Build box',
            target: 'bob@build-box:2222',
            destination: 'ssh://bob@build-box:2222',
            defaultCwd: '~/work',
            enabled: true,
            claudeAccount: { mode: 'aswap' },
            addedBy: 'api'
        })
        expect(stored(data)).toHaveLength(1)
        expect(stored(data)[0].addedBy).toBe('api')
        expect(changes).toHaveLength(1)
        expect(service.listRemoteHosts().hosts[0].addedBy).toBe('api')
    })

    test('the same target rules as Settings: an ssh option or shell characters never reach the list', () => {
        const { service, data, changes } = make()
        for (const target of ['-oProxyCommand=touch /tmp/x', 'host;rm -rf ~', 'a b', '$(id)', 'ssh://-oFoo@host', 'host:0', 'host:65536', '']) {
            const e = refusal(() => service.addRemoteHost({ name: `T ${target}`, target }))
            expect(e.status, target).toBe(400)
            expect(e.code, target).toBe('bad_target')
        }
        expect(stored(data)).toHaveLength(0)
        expect(changes).toHaveLength(0)
    })

    test('bad name, folder and account are 400; a taken name is 409; a body that is not an object is 400', () => {
        const { service } = make()
        service.addRemoteHost({ name: 'Mini', target: 'mini' })
        expect(refusal(() => service.addRemoteHost({ name: 'mini', target: 'other' }))).toMatchObject({ status: 409, code: 'name_taken' })
        expect(refusal(() => service.addRemoteHost({ name: '', target: 'other' }))).toMatchObject({ status: 400, code: 'bad_name' })
        expect(refusal(() => service.addRemoteHost({ name: 'X', target: 'other', defaultCwd: 'a\nb' }))).toMatchObject({ status: 400, code: 'bad_cwd' })
        expect(refusal(() => service.addRemoteHost({ name: 'X', target: 'other', claudeAccount: { mode: 'fixed', name: 'work;rm' } }))).toMatchObject({
            status: 400,
            code: 'bad_account'
        })
        expect(refusal(() => service.addRemoteHost([1, 2]))).toMatchObject({ status: 400, code: 'bad_request' })
        expect(refusal(() => service.addRemoteHost(null))).toMatchObject({ status: 400, code: 'bad_request' })
    })

    test('the list is full at 50: 409 too_many', () => {
        const { service } = make()
        for (let i = 0; i < 50; i++) service.addRemoteHost({ name: `H${i}`, target: `host${i}` })
        expect(refusal(() => service.addRemoteHost({ name: 'H50', target: 'host50' }))).toMatchObject({ status: 409, code: 'too_many' })
    })

    test('a body cannot claim another owner or id: the mark comes from the route, not the caller', () => {
        const { service, data } = make()
        const { host } = service.addRemoteHost({ name: 'Mini', target: 'mini', addedBy: 'user', id: 'chosen-id', createdAt: 1 })
        expect(host.addedBy).toBe('api')
        expect(host.id).not.toBe('chosen-id')
        expect(stored(data)[0].createdAt).not.toBe(1)
    })

    test('without the store in this build: 503', () => {
        const { service } = make({ withStore: false })
        expect(refusal(() => service.addRemoteHost({ name: 'Mini', target: 'mini' }))).toMatchObject({ status: 503, code: 'unavailable' })
    })
})

test.describe('T330 remote hosts API — edit and delete only what the API added', () => {
    test('edit by id or name: fields left out keep their value; "" clears the folder; none clears the account', () => {
        const { service, data } = make()
        const { host } = service.addRemoteHost({ name: 'Mini', target: 'mini', defaultCwd: '~/w', claudeAccount: { mode: 'fixed', name: 'work' } })
        const off = service.updateRemoteHost(host.id, { enabled: false }).host
        expect(off).toMatchObject({ name: 'Mini', target: 'mini', defaultCwd: '~/w', enabled: false, claudeAccount: { mode: 'fixed', name: 'work' }, addedBy: 'api' })
        const cleared = service.updateRemoteHost('mini', { defaultCwd: '', claudeAccount: { mode: 'none' } }).host
        expect(cleared.defaultCwd).toBeNull()
        expect(cleared.claudeAccount).toEqual({ mode: 'none' })
        expect(stored(data)[0].addedBy).toBe('api')
        expect(refusal(() => service.updateRemoteHost('mini', { target: '-oProxyCommand=x' }))).toMatchObject({ status: 400, code: 'bad_target' })
        expect(stored(data)[0].target).toBe('mini')
    })

    test("the person's entry: 403 added_by_user for edit and delete, nothing written", () => {
        const { service, store, data, changes } = make()
        const mine = store.add({ name: 'Laptop box', target: 'laptop-box' })
        expect(mine.ok).toBe(true)
        const before = JSON.stringify(stored(data))
        const writes = changes.length
        expect(refusal(() => service.updateRemoteHost('Laptop box', { enabled: false }))).toMatchObject({ status: 403, code: 'added_by_user' })
        expect(refusal(() => service.removeRemoteHost('laptop-box'))).toMatchObject({ status: 403, code: 'added_by_user' })
        expect(JSON.stringify(stored(data))).toBe(before)
        expect(changes.length).toBe(writes)
        expect(service.listRemoteHosts().hosts[0].addedBy).toBe('user')
    })

    test('delete: 200 removed with the entry it was; then 404 unknown_host', () => {
        const { service, data } = make()
        const { host } = service.addRemoteHost({ name: 'Mini', target: 'mini' })
        const gone = service.removeRemoteHost('Mini')
        expect(gone.removed).toBe(true)
        expect(gone.host.id).toBe(host.id)
        expect(stored(data)).toHaveLength(0)
        expect(refusal(() => service.removeRemoteHost('Mini'))).toMatchObject({ status: 404, code: 'unknown_host' })
        expect(refusal(() => service.updateRemoteHost('nothing', { enabled: true }))).toMatchObject({ status: 404, code: 'unknown_host' })
    })

    test('the person editing an API entry in Settings keeps its mark; the stored mark only reads as api', () => {
        const { service, store } = make()
        const { host } = service.addRemoteHost({ name: 'Mini', target: 'mini' })
        const edited = store.update(host.id, { name: 'Mac mini' })
        expect(edited.ok && edited.host.addedBy).toBe('api')
        expect(readRemoteHosts([{ id: 'a', name: 'A', target: 'a', enabled: true, createdAt: 0, addedBy: 'user' }])[0].addedBy).toBeUndefined()
        expect(readRemoteHosts([{ id: 'a', name: 'A', target: 'a', enabled: true, createdAt: 0, addedBy: 'API' }])[0].addedBy).toBeUndefined()
        expect(readRemoteHosts([{ id: 'a', name: 'A', target: 'a', enabled: true, createdAt: 0, addedBy: 'api' }])[0].addedBy).toBe('api')
    })

    test('an API entry that is turned off refuses new sessions like any other (409 host_disabled)', async () => {
        const { service } = make()
        service.addRemoteHost({ name: 'Mini', target: 'mini', enabled: false })
        let error: { status?: number; code?: string } = {}
        try {
            await service.openSession({ path: '/tmp', host: 'Mini' } as never)
        } catch (e) {
            error = e as { status: number; code: string }
        }
        expect(error).toMatchObject({ status: 409, code: 'host_disabled' })
    })
})

test.describe('T330 remote hosts API — MCP', () => {
    test('add_host · update_host · remove_host are listed and do what REST does; the person’s entry is an error', async () => {
        const { service, store } = make()
        store.add({ name: 'Theirs', target: 'theirs' })
        const rpc = async (method: string, params?: unknown) => {
            const out = await handleMcpBody(service, JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), 't330', 't330', new AbortController().signal)
            return out as { result?: { tools?: Array<{ name: string; inputSchema: { required?: string[] } }>; content?: Array<{ text: string }>; isError?: boolean } } | null
        }
        const listed = (await rpc('tools/list'))?.result?.tools ?? []
        expect(listed.find((t) => t.name === 'add_host')?.inputSchema.required).toEqual(['name', 'target'])
        expect(listed.find((t) => t.name === 'update_host')?.inputSchema.required).toEqual(['host'])
        expect(listed.find((t) => t.name === 'remove_host')?.inputSchema.required).toEqual(['host'])

        const call = async (name: string, args: Record<string, unknown>) => {
            const out = await rpc('tools/call', { name, arguments: args })
            const text = out?.result?.content?.[0]?.text ?? ''
            return { isError: out?.result?.isError === true, text }
        }
        const added = await call('add_host', { name: 'Mini', target: 'mini', claude_account: 'aswap', default_cwd: '~/w' })
        expect(added.isError).toBe(false)
        expect(JSON.parse(added.text).host).toMatchObject({ name: 'Mini', claudeAccount: { mode: 'aswap' }, defaultCwd: '~/w', addedBy: 'api' })
        const fixed = await call('update_host', { host: 'Mini', claude_account: 'work', enabled: false })
        expect(JSON.parse(fixed.text).host).toMatchObject({ claudeAccount: { mode: 'fixed', name: 'work' }, enabled: false })
        const none = await call('update_host', { host: 'Mini', claude_account: 'none' })
        expect(JSON.parse(none.text).host.claudeAccount).toEqual({ mode: 'none' })
        const bad = await call('add_host', { name: 'Evil', target: '-oProxyCommand=x' })
        expect(bad.isError).toBe(true)
        expect(bad.text).toContain('bad_target')
        const theirs = await call('remove_host', { host: 'Theirs' })
        expect(theirs.isError).toBe(true)
        expect(theirs.text).toContain('added_by_user')
        expect(store.list().map((h) => h.name)).toEqual(['Theirs', 'Mini'])
        const removed = await call('remove_host', { host: 'Mini' })
        expect(JSON.parse(removed.text).removed).toBe(true)
        expect(store.list().map((h) => h.name)).toEqual(['Theirs'])
    })
})

test.describe('T330 CLI Manager hosts and «Sessions from other Macs» from the API (decision 0024)', () => {
    test('runsCliManager: set on add and edit, read back, left alone when not sent, 400 when not a boolean', () => {
        const { service, store } = make()
        expect(service.addRemoteHost({ name: 'Mini', target: 'mini', runsCliManager: true }).host.runsCliManager).toBe(true)
        expect(store.list()[0].runsCliManager).toBe(true)
        expect(service.updateRemoteHost('Mini', { defaultCwd: '~/w' }).host.runsCliManager).toBe(true)
        expect(service.updateRemoteHost('Mini', { runsCliManager: false }).host.runsCliManager).toBe(false)
        expect(store.list()[0].runsCliManager).toBeUndefined()
        expect(refusal(() => service.updateRemoteHost('Mini', { runsCliManager: 'yes' }))).toMatchObject({ status: 400, code: 'bad_request' })
        expect(refusal(() => service.addRemoteHost({ name: 'Other', target: 'other', runsCliManager: 1 }))).toMatchObject({ status: 400, code: 'bad_request' })
        expect(store.list().map((h) => h.name)).toEqual(['Mini'])
        expect(service.listRemoteHosts().hosts[0].runsCliManager).toBe(false)
        // the person's entry stays theirs, this field included
        store.add({ name: 'Theirs', target: 'theirs' })
        expect(refusal(() => service.updateRemoteHost('Theirs', { runsCliManager: true }))).toMatchObject({ status: 403, code: 'added_by_user' })
    })

    test('the switch: read, set, 400 for anything but a boolean, 503 in a build without it', () => {
        const otherMacs = { enabled: false, sets: [] as boolean[] }
        const { service } = make({ otherMacs })
        expect(service.sessionsFromOtherMacs()).toEqual({ enabled: false })
        expect(service.setSessionsFromOtherMacs({ enabled: true })).toEqual({ enabled: true })
        expect(service.sessionsFromOtherMacs()).toEqual({ enabled: true })
        for (const body of [{ enabled: 'on' }, {}, null, [true], 'true']) {
            expect(refusal(() => service.setSessionsFromOtherMacs(body)), JSON.stringify(body)).toMatchObject({ status: 400, code: 'bad_request' })
        }
        expect(otherMacs.sets).toEqual([true])
        expect(refusal(() => make().service.sessionsFromOtherMacs())).toMatchObject({ status: 503, code: 'unavailable' })
    })

    test('MCP: runs_cli_manager on add_host and update_host; sessions_from_other_macs reads without enabled and sets with it', async () => {
        const otherMacs = { enabled: false, sets: [] as boolean[] }
        const { service, store } = make({ otherMacs })
        const rpc = async (method: string, params?: unknown) =>
            (await handleMcpBody(service, JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), 't330', 't330', new AbortController().signal)) as {
                result?: { tools?: Array<{ name: string }>; content?: Array<{ text: string }>; isError?: boolean }
            } | null
        expect(((await rpc('tools/list'))?.result?.tools ?? []).some((t) => t.name === 'sessions_from_other_macs')).toBe(true)
        const call = async (name: string, args: Record<string, unknown>) => (await rpc('tools/call', { name, arguments: args }))?.result
        expect(JSON.parse((await call('add_host', { name: 'Mini', target: 'mini', runs_cli_manager: true }))?.content?.[0]?.text ?? '{}').host.runsCliManager).toBe(true)
        expect(JSON.parse((await call('update_host', { host: 'Mini', runs_cli_manager: false }))?.content?.[0]?.text ?? '{}').host.runsCliManager).toBe(false)
        expect(store.list()[0].runsCliManager).toBeUndefined()
        expect(JSON.parse((await call('sessions_from_other_macs', {}))?.content?.[0]?.text ?? '{}')).toEqual({ enabled: false })
        expect(otherMacs.sets).toEqual([])
        expect(JSON.parse((await call('sessions_from_other_macs', { enabled: true }))?.content?.[0]?.text ?? '{}')).toEqual({ enabled: true })
        expect(otherMacs.sets).toEqual([true])
        const bad = await rpc('tools/call', { name: 'sessions_from_other_macs', arguments: { enabled: 'yes' } }) as { result?: { isError?: boolean }; error?: unknown } | null
        expect(bad?.result?.isError === true || Boolean(bad?.error)).toBe(true)
        expect(otherMacs.sets).toEqual([true])
    })
})
