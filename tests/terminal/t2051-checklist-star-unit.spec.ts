import { expect, test } from '@playwright/test'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { ChecklistStore } from '../../src/main/ChecklistStore'
import { SharedChecklists } from '../../src/main/SharedChecklists'
import { checklistHeadRev, checklistRev } from '../../src/main/sharedWorkRows'
import { SharedItemStore, readSharedBatch, readSharedItemsData } from '../../src/main/sharedItemStore'
import type { HostCatalog } from '../../src/main/HostCatalog'
import { CatalogNet, sharedItems } from './fixtures/host-catalog-net'
import { memory, owner } from './fixtures/owner-mac'
import { sandbox } from './fixtures/fake-ssh-host'
import { controlApi } from './fixtures/control-api'

test('T2051 star priority within open and done preserves deadlines and completion order', () => {
    const data = memory()
    const store = new ChecklistStore(data)
    const make = (title: string, due: string) => store.create({ title, due, items: ['Read'], client: 'app' })!.checklist
    const early = make('April', '2027-04-01')
    const middle = make('May', '2027-05-01')
    const late = make('June', '2027-06-01')
    store.update(late.id, { starred: true })
    store.create({ title: middle.title, client: 'app', starred: true })
    const ids = () => new ChecklistStore(data).list().map(c => c.id)
    expect(ids()).toEqual([middle.id, late.id, early.id])
    for (const [i, list] of [middle, late, early].entries()) store.updateItem(list.id, list.items[0].id, { done: true }, i + 1)
    expect(ids()).toEqual([late.id, middle.id, early.id])
    store.update(late.id, { starred: false })
    expect(ids()).toEqual([middle.id, early.id, late.id])
    expect(checklistHeadRev({ ...early, starred: false })).toBe(checklistHeadRev(early))
    expect(checklistRev({ ...early, starred: false })).toBe(checklistRev(early))
})

test('T2051 a relay cannot clear a star or block owner repair, independent of tags', () => {
    const counter = { me: { id: 'reader' }, seq: 0, bump: () => 1 }
    const known = new Set(['writer'])
    const batch = (version: number, starred?: boolean) => readSharedBatch({
        owners: { writer: { after: 0, upTo: version, floor: 0 } },
        items: [{ kind: 'checklist', owner: 'writer', version, id: 'list', rev: 'b'.repeat(16), title: 'Plans', tags: ['trip'], starred }]
    })
    const store = new SharedItemStore(counter)
    store.take(batch(1, true), known)
    store.take(batch(2), known)
    const again = new SharedItemStore(counter, readSharedItemsData(store.toJSON()))
    expect(again.live('writer')[0]).toMatchObject({ starred: true, starPending: true, tags: ['trip'] })
    expect(again.heldForOwner('writer', true, false)).toBe(2)
    expect(again.heldForOwner('writer', true, true)).toBeLessThan(2)
    expect(again.take(batch(2, false), known, 'relay')).toBe(false)
    expect(again.take(batch(2, false), known, 'writer')).toBe(true)
    expect(again.live('writer')[0]).toMatchObject({ starred: false })
    expect(again.heldForOwner('writer', true, true)).toBe(2)
    expect(again.take(batch(2, true), known, 'writer')).toBe(false)
})

test('T2051 REST and MCP keep omitted stars, reject non-booleans and guard the checklist without invalidating drafts', async () => {
    const box = sandbox()
    const host = await owner(box)
    try {
        const api = await controlApi(join(box.home, '.climanager'))
        const mcp = async (name: string, args: object) => {
            const { result } = (await api('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })).json
            expect(result.isError).not.toBe(true)
            return JSON.parse(result.content[0].text)
        }
        const route = '/v1/checklists'
        const { checklist } = await mcp('checklist_create', { title: 'Plans', items: ['Read'], starred: true })
        expect(checklist.starred).toBe(true)
        const one = route + '/' + checklist.id
        const seen = (await api('GET', one)).json
        expect((await api('POST', route, { title: 'Plans' })).json.checklist.starred).toBe(true)
        expect((await mcp('checklist_list', {})).checklists[0].starred).toBe(true)
        expect((await mcp('checklist_update', { checklist: checklist.id, starred: false })).starred).toBe(false)
        const cleared = (await api('GET', one)).json
        expect(cleared.headRev).toBe(seen.headRev)
        expect(cleared.rev).not.toBe(seen.rev)
        expect(cleared.itemRevs).toEqual(seen.itemRevs)
        expect((await api('POST', one + '?rev=' + seen.headRev, { tags: ['trip'], starred: true })).status).toBe(200)
        expect((await api('POST', one + '?rev=' + seen.headRev, { title: 'Stale', starred: false })).status).toBe(409)
        expect((await api('DELETE', one + '?rev=' + seen.rev)).status).toBe(409)
        for (const starred of [null, 1, 'true']) expect((await api('POST', one, { starred })).status).toBe(400)
        expect((await api('POST', one, { starred: true })).json.checklist.starred).toBe(true)
        expect((await api('POST', one, { title: 'Travel' })).json.checklist.starred).toBe(true)
    } finally {
        await host.stop()
        rmSync(box.root, { recursive: true, force: true })
    }
})

test('T2051 an owner with tags but no stars refuses the entire edit before writing', async () => {
    const shared = new SharedChecklists({
        copies: () => [],
        read: async () => ({ ok: true, body: { checklist: { id: 'list', title: 'Trip', tags: [], items: [] }, rev: 'a'.repeat(16), headRev: 'b'.repeat(16) } }),
        ask: async () => { throw new Error('Unexpected write') }
    })
    expect(await shared.edit('owner', 'list', { kind: 'update', title: 'Flights', starred: false }, 'b'.repeat(16)))
        .toMatchObject({ ok: false, message: expect.stringMatching(/update.*star/i) })
})

test('T2051 mixed writes via REST, MCP and a direct host require star support even when clearing', async () => {
    const box = sandbox()
    const writes: unknown[] = []
    let supported = false
    const checklist = () => ({ id: 'list', title: 'Trip', items: [], tags: [], ...(supported && { starred: true }) })
    const headRev = 'b'.repeat(16)
    const host = await owner(box, {
        remoteHosts: () => [{ name: 'Studio', target: 'studio', id: 's', enabled: true, createdAt: 1 }],
        checklistElsewhere: ref => ({ macId: 'studio', macName: 'Studio', id: 'list', ref }),
        readOwner: async () => ({ ok: true, body: { checklist: checklist(), headRev } }),
        askOwner: async (_, request) => {
            expect(request.rev).toBe((request.body as { title?: string }).title ? headRev : undefined)
            writes.push(request.body)
            return { ok: true, body: { checklist: checklist() } }
        },
        remoteApi: async (_, _name, request) => {
            if (request.method === 'POST') writes.push(JSON.parse(request.body!.toString()))
            const features = supported ? ['checklist-tags', 'checklist-star'] : ['checklist-tags']
            return { status: 200, body: Buffer.from(JSON.stringify({ features })), headers: {} }
        }
    })
    try {
        const api = await controlApi(join(box.home, '.climanager'))
        const patch = { title: 'Flights', tags: ['trip'], starred: false }
        const update = () => api('POST', '/v1/checklists/list', patch)
        const direct = () => api('POST', '/v1/hosts/Studio/api/v1/checklists', patch)
        const tool = async () => (await api('POST', '/mcp', { jsonrpc: '2.0', id: 2, method: 'tools/call',
            params: { name: 'checklist_update', arguments: { checklist: 'list', ...patch } } })).json.result
        expect((await update()).status).toBe(409)
        expect((await direct()).status).toBe(409)
        expect((await tool()).isError).toBe(true)
        expect(writes).toEqual([])
        supported = true
        expect((await update()).status).toBe(200)
        expect((await direct()).status).toBe(200)
        expect((await tool()).isError).not.toBe(true)
        expect(writes).toEqual([patch, patch, patch])
        expect((await api('POST', '/v1/checklists/list', { starred: false })).status).toBe(200)
        expect(writes.at(-1)).toEqual({ starred: false })
    } finally {
        await host.stop()
        rmSync(box.root, { recursive: true, force: true })
    }
})

test('T2051 a tag-only relay loses the star and the direct owner fills it once', async () => {
    const net = new CatalogNet()
    try {
        const reader = net.add('reader')
        const relay = net.add('relay')
        const source = net.add('source', { items: sharedItems('source', { crons: 0, items: 1 }).map(item =>
            item.kind === 'checklist' ? { ...item, starred: true, tags: ['trip'] } : item) })
        net.link('reader', 'relay')
        net.link('relay', 'source')
        const answer = relay.catalog.answer!.bind(relay.catalog)
        relay.catalog.answer = request => JSON.parse(JSON.stringify(answer(request), (key, value) =>
            key === 'starred' || key === 'checklistStars' ? undefined : value))
        const catalog = reader.catalog as unknown as HostCatalog
        const copy = () => catalog.items('checklist').find(entry => entry.owner === source.catalog.macId)?.item
        for (let i = 0; i < 5; i++) await net.round()
        expect(copy()?.tags).toEqual(['trip'])
        expect(copy()?.starred).toBeUndefined()
        net.link('reader', 'source')
        for (let i = 0; i < 3; i++) await net.round()
        expect(copy()?.starred).toBe(true)
        net.resetStats()
        await net.round()
        expect(net.wire.find(call => call.from === 'reader' && call.to === 'source')?.answered.shared.items).toEqual([])
    } finally {
        net.close()
    }
})

test('T2051 clearing an absent star never writes or advances updatedAt', () => {
    const data = memory()
    let writes = 0
    const store = new ChecklistStore({ ...data, set(key, value) { writes++; data.set(key, value) } })
    const input = { title: 'Trip', client: 'app' }
    const list = store.create(input, 100)!.checklist
    expect.soft(store.update(list.id, { starred: false }, 200)?.updatedAt).toBe(100)
    expect.soft(store.create({ ...input, starred: false }, 300)?.checklist.updatedAt).toBe(100)
    expect(writes).toBe(1)
})
