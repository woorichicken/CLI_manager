import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { ControlApiServer } from '../../src/main/ControlApiServer'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { handleMcpBody } from '../../src/main/controlApiMcp'
import { OwnerCalls } from '../../src/main/OwnerCalls'
import { QuickReplySource } from '../../src/main/QuickReplySource'
import { DEFAULT_CONTROL_API, type UserSettings } from '../../src/shared/types'

/**
 * T2028 — decision 0042 between Macs whose real Control API servers are asked over HTTP: read, choose, the refusals,
 * and a Mac on 1.67.0 (made up: no `from`) as the owner.
 */

class Mac {
    readonly data = new Map<string, unknown>([['workspaces', []]])
    readonly source: QuickReplySource
    readonly service: ControlApiService
    server!: ControlApiServer
    url = ''
    token = ''
    isOff = false
    name: string
    constructor(readonly id: string, private readonly macs: Map<string, Mac>, quickReplies: string[], readonly is167 = false) {
        this.name = `Mac ${id}`
        this.data.set('settings', { fontSize: 12, chat: { quickReplies, quickReplyColors: { [quickReplies[0]]: 'green' } } })
        const others = (): Array<{ id: string; name: string }> => [...macs.values()].filter((mac) => mac.id !== id).map((mac) => ({ id: mac.id, name: mac.name }))
        const calls = new OwnerCalls({
            hostOf: (mac) => ({ host: { hostId: mac, name: mac, target: mac } as never, reachable: !macs.get(mac)!.isOff, older: false }),
            nameOf: (mac) => `Mac ${mac}`, apiOn: () => true, readAgain: async () => undefined,
            call: (host, request) => macs.get((host as unknown as { target: string }).target)!.http(request.method, request.path, request.body)
        })
        this.source = new QuickReplySource({ store: { get: (key) => structuredClone(this.data.get(key)), set: (key, value) => void this.data.set(key, structuredClone(value)) }, macs: others, read: (mac, route) => calls.read(mac, route), onChange: () => undefined })
        const quiet = new Proxy({}, { get: () => () => false })
        this.service = new ControlApiService({
            store: { get: (key: string) => this.data.get(key), set: (key: string, value: unknown) => void this.data.set(key, value) },
            terminals: Object.assign(new EventEmitter(), { events: new EventEmitter(), hasTerminal: () => false }),
            mirror: quiet, broadcast: () => {}, hookStatus: () => null, relations: quiet, sessionFolders: { list: () => [] }, inbox: quiet, checklists: quiet, remoteHosts: () => [],
            quickReplySource: () => this.source,
            settings: { get: () => this.data.get('settings') as UserSettings, commit: (next: UserSettings) => void this.data.set('settings', next) }
        } as unknown as ControlApiDeps)
    }
    async start(dir: string): Promise<void> {
        const data: Record<string, unknown> = {}
        this.server = new ControlApiServer({ service: this.service, store: { get: (key: string) => data[key], set: (key: string, value: unknown) => void (data[key] = value) }, appVersion: 't2028', homeDir: dir })
        const state = await this.server.apply({ ...DEFAULT_CONTROL_API, enabled: true, port: 0 })
        this.url = state.url!
        this.token = state.token!
    }
    async http(method: string, route: string, body?: Buffer | string, headers: Record<string, string> = {}): Promise<{ status: number; body: Buffer }> {
        const answer = await fetch(this.url + route, { method, headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : body.toString() })
        const said = Buffer.from(await answer.arrayBuffer())
        if (!this.is167 || !route.startsWith('/v1/quick-replies')) return { status: answer.status, body: said }
        const { from: _from, ...old } = JSON.parse(said.toString()) as Record<string, unknown>
        return { status: answer.status, body: Buffer.from(JSON.stringify(old)) }
    }
    async call(method: string, route: string, body?: unknown, headers?: Record<string, string>): Promise<{ status: number; json: any }> {
        const { status, body: said } = await this.http(method, route, body === undefined ? undefined : JSON.stringify(body), headers)
        return { status, json: JSON.parse(said.toString()) }
    }
    async texts(): Promise<string[]> { return (await this.call('GET', '/v1/quick-replies')).json.quickReplies.map((reply: { text: string }) => reply.text) }
    get own(): string[] { return (this.data.get('settings') as UserSettings).chat!.quickReplies! }
}

async function withMacs(run: (macs: { a: Mac; b: Mac; old: Mac }) => Promise<void>): Promise<void> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t2028-'))
    const before = process.env.CLIMANAGER_HOME
    const macs = new Map<string, Mac>()
    for (const [id, list, is167] of [['a', ['go', 'ship'], false], ['b', ['test'], false], ['old', ['from 1.67'], true]] as const) macs.set(id, new Mac(id, macs, [...list], is167))
    try {
        for (const mac of macs.values()) {
            process.env.CLIMANAGER_HOME = path.join(dir, mac.id)
            await mac.start(path.join(dir, mac.id))
        }
        await run({ a: macs.get('a')!, b: macs.get('b')!, old: macs.get('old')! })
    } finally {
        for (const mac of macs.values()) await mac.server?.apply({ ...DEFAULT_CONTROL_API, enabled: false, port: 0 })
        if (before === undefined) delete process.env.CLIMANAGER_HOME
        else process.env.CLIMANAGER_HOME = before
        fs.rmSync(dir, { recursive: true, force: true })
    }
}

const ROUTE = '/v1/quick-reply-source'

test('REST: another Mac\'s list is what is listed, edits are refused with where to make them, and the own list comes back', async () => {
    await withMacs(async ({ a, b }) => {
        expect((await b.call('GET', ROUTE)).json).toEqual({ from: null, macs: [{ id: 'a', name: 'Mac a' }, { id: 'old', name: 'Mac old' }], list: null, problem: null })
        for (const body of [{}, { from: 5 }, { from: undefined }]) expect(await b.call('PATCH', ROUTE, body)).toMatchObject({ status: 400, json: { error: { code: 'bad_request' } } })
        expect(await b.call('PATCH', ROUTE, { from: 'nobody' })).toMatchObject({ status: 404, json: { error: { code: 'mac_not_in_group' } } })
        expect(await b.call('PATCH', ROUTE, { from: 'a' }, { 'X-Climanager-Forwarded': '1' }), 'another Mac does not choose for this one').toMatchObject({ status: 403, json: { error: { code: 'forwarded_call' } } })
        expect((await b.call('POST', ROUTE, { from: 'a' })).status).toBe(404)
        expect(b.source.from).toBeNull()
        expect(await b.call('PATCH', ROUTE, { from: 'Mac a' })).toMatchObject({ status: 200, json: { from: { id: 'a' } } })
        await expect.poll(() => b.texts()).toEqual(['go', 'ship'])
        expect((await b.call('GET', '/v1/quick-replies')).json).toMatchObject({ from: { id: 'a', name: 'Mac a' }, shownOnPhones: true, quickReplies: [{ color: 'green' }, { color: null }] })
        for (const [method, route, body] of [['POST', '/v1/quick-replies', { text: 'x' }], ['PATCH', '/v1/quick-replies/go', { text: 'x' }], ['DELETE', '/v1/quick-replies/go', undefined]] as const) {
            const refused = await b.call(method, route, body)
            expect(refused).toMatchObject({ status: 409, json: { error: { code: 'quick_replies_from_another_mac' } } })
            expect(refused.json.error.message).toContain('Mac a')
        }
        expect(b.own).toEqual(['test'])
        await a.call('POST', '/v1/quick-replies', { text: 'new there' })
        await b.source.look()
        expect(await b.texts()).toEqual(['go', 'ship', 'new there'])
        expect((await b.call('PATCH', '/v1/settings', { chat: { quickReplies: ['own, changed'] } })).status, 'the settings are this Mac\'s own').toBe(200)
        expect(await b.texts()).toEqual(['go', 'ship', 'new there'])
        await b.call('PATCH', ROUTE, { from: null })
        expect(await b.texts()).toEqual(['own, changed'])
        expect((await b.call('POST', '/v1/quick-replies', { text: 'x' })).status).toBe(201)
    })
})

test('two Macs that choose each other, and one that chooses a Mac with another\'s list: nobody goes round in a circle', async () => {
    await withMacs(async ({ a, b, old }) => {
        await a.call('PATCH', ROUTE, { from: 'b' })
        await expect.poll(() => a.texts()).toEqual(['test'])
        await b.call('PATCH', ROUTE, { from: 'a' })
        await expect.poll(async () => (await b.call('GET', ROUTE)).json.problem).toContain('Mac a uses the quick replies of Mac b')
        await a.source.look()
        expect([await a.texts(), await b.texts(), a.own, b.own]).toEqual([['test'], ['test'], ['go', 'ship'], ['test']])
        expect(old.own).toEqual(['from 1.67'])
    })
})

test('1.67.0 can own the list, and one that is off is said to be off', async () => {
    await withMacs(async ({ b, old }) => {
        await b.call('PATCH', ROUTE, { from: 'old' })
        await expect.poll(() => b.texts()).toEqual(['from 1.67'])
        expect((await b.call('GET', ROUTE)).json.problem).toBeNull()
        old.isOff = true
        await b.source.look()
        expect([await b.texts(), b.source.view().problem]).toEqual([['from 1.67'], expect.stringContaining('Mac old')])
    })
})

test('two Macs of one name: neither is chosen by it, and the answer says to send an id', async () => {
    await withMacs(async ({ a, b }) => {
        a.name = 'Mac old'
        expect(await b.call('PATCH', ROUTE, { from: 'Mac old' })).toMatchObject({ status: 409, json: { error: { code: 'ambiguous_mac', message: expect.stringContaining('Send its id') } } })
        expect(b.source.from).toBeNull()
        expect((await b.call('PATCH', ROUTE, { from: 'old' })).json.from.id).toBe('old')
    })
})

test('MCP: the same', async () => {
    await withMacs(async ({ b }) => {
        const mcp = async (name: string, args: Record<string, unknown> = {}): Promise<string> => {
            const answer = (await handleMcpBody(b.service, JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }), 't2028', 't2028', new AbortController().signal)) as { result: { content: Array<{ text: string }> } }
            return answer.result.content[0].text
        }
        expect(JSON.parse(await mcp('quick_reply_source'))).toMatchObject({ from: null })
        expect(JSON.parse(await mcp('quick_reply_source', { from: 'a' }))).toMatchObject({ from: { id: 'a' } })
        await expect.poll(async () => JSON.parse(await mcp('list_quick_replies'))).toMatchObject({ from: { id: 'a' }, quickReplies: [{ text: 'go' }, { text: 'ship' }] })
        expect(await mcp('add_quick_reply', { text: 'x' })).toContain('quick_replies_from_another_mac')
        expect(JSON.parse(await mcp('quick_reply_source', { from: 'this' }))).toMatchObject({ from: null })
    })
})
