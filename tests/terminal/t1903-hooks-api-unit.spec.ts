import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { TextHooks } from '../../src/main/TextHooks'
import { ControlApiServer } from '../../src/main/ControlApiServer'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { DEFAULT_CONTROL_API } from '../../src/shared/types'

const input = { name: 'House rules', text: 'Read the checklist', for: { roles: ['lead'] } }

async function setup(changeTextHook?: ControlApiDeps['changeTextHook'], me = 'book', saved?: unknown) {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clim-t1903-')))
    const values = new Map<string, unknown>()
    if (saved !== undefined) values.set('textGroupHooks', saved)
    const store = { get: (key: string) => values.get(key), set: (key: string, value: unknown) => void values.set(key, value) }
    const textHooks = new TextHooks({
        store, home, root: home, sessions: () => [], ownFolders: () => [], install: () => ({}), onChange: () => {},
        group: { me: () => me, group: () => ({ id: 'g', members: ['book', 'studio'] }) }
    })
    const service = new ControlApiService({
        store, textHooks, changeTextHook, broadcast: () => {}, terminals: { events: new EventEmitter() },
        settings: { get: () => ({}), commit: () => {} }
    } as never)
    const server = new ControlApiServer({ service, store, appVersion: 't1903', homeDir: home } as never)
    const close = async () => {
        await server.stop()
        fs.rmSync(home, { recursive: true, force: true })
    }
    const state = await server.apply({ ...DEFAULT_CONTROL_API, enabled: true, port: 0 })
    expect(state.running, state.error).toBe(true)
    const { url, token } = JSON.parse(fs.readFileSync(path.join(home, 'control-api.json'), 'utf-8'))
    const call = async (method: string, route: string, body?: unknown, forwarded = false) => {
        const response = await fetch(url + route, {
            method, body: body === undefined ? undefined : JSON.stringify(body),
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Client-Name': 'project-bot', ...(forwarded ? { 'X-Climanager-Forwarded': '1' } : {}) }
        })
        return { status: response.status, json: (await response.json()) as Record<string, any> }
    }
    const mcp = async (name: string, args: Record<string, unknown> = {}, forwarded = false) => {
        const { json } = await call('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, forwarded)
        return json.result.isError ? json.result : JSON.parse(json.result.content[0].text)
    }
    return { call, mcp, close, textHooks }
}

test('T1903 REST and MCP share a hook, preserve script defaults and refuse stale changes', async () => {
    const { call, mcp, close } = await setup()
    try {
        const local = (await call('POST', '/v1/hooks', input)).json.hook
        expect(local.macs).toBe('local')
        expect((await call('POST', '/v1/hooks', input)).json.hook.id).toBe(local.id)
        const made = (await mcp('add_hook', { name: 'Shared', text: input.text, all: true, macs: 'group' })).hook
        expect(made).toMatchObject({ macs: 'group', change: { by: 'project-bot' } })
        const list = (await call('GET', '/v1/hooks')).json
        expect(list).toMatchObject({ group: { me: 'book' }, receiving: true })
        expect(list.hooks).toHaveLength(2)
        expect((await mcp('list_hooks')).hooks).toEqual(list.hooks)
        const route = `/v1/hooks/${made.id}`
        const changed = (await call('PATCH', route, { rev: made.rev, enabled: false, macs: ['studio'] })).json.hook
        expect(changed).toMatchObject({ enabled: false, macs: ['studio'] })
        expect((await call('DELETE', route + '?rev=' + made.rev)).status).toBe(409)
        expect((await mcp('update_hook', { hook_id: made.id, rev: made.rev, text: 'Stale' })).isError).toBe(true)
        const restored = (await mcp('undo_hook', { hook_id: made.id, rev: changed.rev })).hook
        expect(restored).toMatchObject({ enabled: true, macs: 'group' })
        expect((await call('POST', route + '/mute', { muted: true })).json.hook.muted).toBe(true)
        expect((await mcp('mute_hook', { hook_id: made.id, muted: false })).hook.muted).toBeFalsy()
        const removed = (await mcp('remove_hook', { hook_id: made.id, rev: restored.rev })).hook
        expect((await call('POST', route + '/undo?rev=' + removed.rev)).json.hook.macs).toBe('group')
        expect((await call('POST', '/v1/hooks/receive', { receiving: false })).json.receiving).toBe(false)
        expect((await mcp('set_hook_receiving', { receiving: true })).receiving).toBe(true)
        expect((await call('POST', '/v1/hooks/receive', { receiving: 'false' })).status).toBe(400)
    } finally {
        await close()
    }
})

test('T1903 no group hooks, previous text or shared changes over the generic forwarding route', async () => {
    const { call, mcp, close } = await setup()
    try {
        const shared = (await call('POST', '/v1/hooks', { ...input, macs: 'group' })).json.hook
        const local = (await call('POST', '/v1/hooks', { ...input, text: 'old text' })).json.hook
        await call('PATCH', '/v1/hooks/' + local.id, { text: 'now' })
        const list = (await call('GET', '/v1/hooks', undefined, true)).json
        expect(list.hooks).toMatchObject([{ text: 'now' }])
        expect(list.hooks[0].before).toBeUndefined()
        expect(list.group).toBeUndefined()
        expect(await mcp('list_hooks', {}, true)).toEqual(list)
        expect((await call('GET', '/v1/settings', undefined, true)).json.elsewhere.find((entry: { name: string }) => entry.name === 'textHooks').value).toEqual(list)
        expect((await call('POST', '/v1/hooks', { ...input, macs: 'group' }, true)).status).toBe(403)
        expect((await call('PATCH', '/v1/hooks/' + local.id, { macs: 'group' }, true)).status).toBe(403)
        expect((await call('POST', '/v1/hooks/receive', { receiving: false }, true)).status).toBe(403)
        expect((await mcp('remove_hook', { hook_id: shared.id, rev: shared.rev }, true)).isError).toBe(true)
    } finally {
        await close()
    }
})

test('T1903 an owner edit carries the caller, owner and revision once even when the answer is lost', async () => {
    const edits: unknown[] = []
    const owner = await setup(undefined, 'studio')
    const { textHooks, call, mcp, close } = await setup(async (request, who) => {
        edits.push({ request, who })
        if (request.input.macs === 'local') return {
            ok: true, id: request.id!, scope: { id: request.id!, ownerId: 'studio', macs: 'local', rev: 'next' }
        }
        return { ok: false, status: 502, message: 'Read again.' }
    })
    try {
        owner.textHooks.create({ ...input, macs: 'group' }, { via: 'app' })
        expect(textHooks.accept('studio', owner.textHooks.snapshot('book'))).toBe(true)
        const hook = textHooks.state().hooks[0]
        const answer = await call('PATCH', `/v1/hooks/${hook.id}?rev=${hook.rev}`, { text: 'next' })
        expect(answer.status).toBe(502)
        expect(edits).toEqual([{
            request: { change: 'update', id: hook.id, ownerId: 'studio', rev: hook.rev, input: { text: 'next' } },
            who: { by: 'project-bot', via: 'api' }
        }])
        expect((await call('GET', '/v1/hooks', undefined, true)).json.hooks).toEqual([])
        const narrowed = await mcp('update_hook', { hook_id: hook.id, owner_id: 'studio', rev: hook.rev, macs: 'local' })
        expect(narrowed.hook).toEqual({ id: hook.id, ownerId: 'studio', rev: 'next', macs: 'local' })
    } finally {
        await close()
        await owner.close()
    }
})

for (const via of ['REST', 'MCP']) {
    test(`T1903 ${via} confirms the current local list before replacing shared copies`, async () => {
        const { call, mcp, close } = await setup(undefined, 'book', [{ broken: true }])
        try {
            const read = (await call('GET', '/v1/hooks')).json
            expect(read.recovery).toMatchObject({ count: 0, token: expect.any(String) })
            expect((await mcp('list_hooks')).recovery).toEqual(read.recovery)
            const { token } = read.recovery
            const route = '/v1/hooks/recover'
            expect((await call('GET', '/v1/hooks', undefined, true)).json.recovery).toBeUndefined()
            expect((await mcp('list_hooks', {}, true)).recovery).toBeUndefined()
            expect((await call('POST', route, { token }, true)).status).toBe(403)
            expect((await mcp('recover_hooks', { token }, true)).isError).toBe(true)
            expect((await call('POST', route, {})).status).toBe(400)
            expect((await call('POST', route, { token, macs: 'group' })).status).toBe(400)
            expect((await call('POST', route, { token: 'older' })).status).toBe(409)
            expect((await mcp('recover_hooks', { token: 'older' })).isError).toBe(true)
            expect((await mcp('list_hooks')).recovery).toEqual(read.recovery)
            const answer = via === 'REST' ? (await call('POST', route, { token })).json : await mcp('recover_hooks', { token })
            expect(answer.recovered).toBe(true)
            expect((await mcp('list_hooks')).recovery).toBeUndefined()
            expect((await call('POST', route, { token })).status).toBe(409)
            expect((await call('POST', '/v1/hooks', { ...input, macs: 'group' })).status).toBe(201)
        } finally {
            await close()
        }
    })
}
