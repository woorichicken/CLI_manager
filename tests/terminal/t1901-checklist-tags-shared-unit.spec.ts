import { expect, test } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { owner } from './fixtures/owner-mac'
import type { HostCatalog } from '../../src/main/HostCatalog'
import { CatalogNet } from './fixtures/host-catalog-net'
import { sandbox } from './fixtures/fake-ssh-host'
import { SharedChecklists, readOwnerChecklist } from '../../src/main/SharedChecklists'
import { OwnerCalls } from '../../src/main/OwnerCalls'
import { SharedItemStore, readSharedItemsData, readSharedBatch } from '../../src/main/sharedItemStore'
import { checklistHeadRev, checklistRev, checklistItemRev, SharedWorkRows } from '../../src/main/sharedWorkRows'
import { readSharedItem } from '../../src/shared/sharedWork'

const base = { id: 'list', title: 'Review', items: [{ id: 'a', text: 'Read', createdAt: 1 }], createdAt: 1, updatedAt: 1, client: 'app' }
const tagged = { ...base, tags: ['Feedback', 'Private'] }

test('T1901 tags change the head and delete revisions only, copies are masked on both sides', () => {
    expect(checklistHeadRev(tagged)).not.toBe(checklistHeadRev(base))
    expect(checklistRev(tagged)).not.toBe(checklistRev(base))
    expect(checklistHeadRev({ ...base, tags: [] })).toBe(checklistHeadRev(base))
    expect(checklistRev({ ...base, tags: [] })).toBe(checklistRev(base))
    const rows = new SharedWorkRows({
        crons: () => [], inbox: () => [], checklists: () => [tagged], names: () => ({ workspaces: new Map(), sessions: new Map() }),
        loops: () => ({ projects: [], sessions: [] }), loopRunning: () => false, homeDir: '', mask: (text: string) => text.replace('Private', 'Hidden')
    } as never).rows(1)
    expect(rows[0]).toMatchObject({ tags: ['Feedback', 'Hidden'], rev: checklistRev(tagged), cut: true })
    expect(rows[1].rev).toBe(checklistItemRev(base.items[0]))
    expect(readSharedItem(rows[0], text => text.replace('Feedback', 'Mail'))).toMatchObject({ tags: ['Mail', 'Hidden'] })
    expect(readOwnerChecklist(base)).not.toHaveProperty('tags')
    expect(readOwnerChecklist(tagged)?.tags).toEqual(tagged.tags)
})

test('T1901 a relay dropping tags cannot clear them or prevent a same-version refresh from the owner', () => {
    const counter = { me: { id: 'reader' }, seq: 0, bump: () => 1 }
    const store = new SharedItemStore(counter)
    const known = new Set(['mini'])
    const batch = (version: number, tags?: string[]) => readSharedBatch({
        owners: { mini: { after: 0, upTo: version, floor: 0 } },
        items: [{ kind: 'checklist', owner: 'mini', version, id: 'list', rev: 'a'.repeat(16), title: 'Review', createdAt: 1, tags }]
    })
    store.take(batch(1, ['QA']), known)
    store.take(batch(2), known)
    expect(store.live('mini')[0]).toMatchObject({ tags: ['QA'] })
    const reopened = new SharedItemStore(counter, readSharedItemsData(store.toJSON()))
    expect(reopened.heldForOwner('mini')).toBeLessThan(2)
    expect(reopened.take(batch(2, []), known, 'mini')).toBe(true)
    expect(reopened.live('mini')[0]).toMatchObject({ tags: [] })
    expect(reopened.heldForOwner('mini')).toBe(2)
    reopened.take(batch(2, ['old']), known, 'mini')
    expect(reopened.live('mini')[0]).toMatchObject({ tags: [] })
})

test('T1901 a reader that reaches the owner after an old relay fills in missing tags and stops replaying', async () => {
    const net = new CatalogNet()
    try {
        const reader = net.add('reader')
        const relay = net.add('relay')
        const source = net.add('owner', { items: [readSharedItem({ ...tagged, kind: 'checklist', rev: checklistRev(tagged) })!] })
        net.link('reader', 'relay')
        net.link('relay', 'owner')
        const answer = relay.catalog.answer!.bind(relay.catalog)
        relay.catalog.answer = (request) => JSON.parse(JSON.stringify(answer(request), (key, value) =>
            key === 'tags' || key === 'checklistTags' ? undefined : value))
        const catalog = reader.catalog as unknown as HostCatalog
        const seen = () => catalog.items('checklist').find((copy) => copy.owner === source.catalog.macId)?.item
        for (let round = 0; round < 5; round++) await net.round()
        expect(seen()).toMatchObject({ id: 'list' })
        expect(seen()?.tags).toBeUndefined()
        net.link('reader', 'owner')
        for (let round = 0; round < 3; round++) await net.round()
        expect(seen()?.tags).toEqual(tagged.tags)
        net.resetStats()
        await net.round()
        expect(net.wire.find((call) => call.from === 'reader' && call.to === 'owner')?.answered.shared.items).toEqual([])
    } finally {
        net.close()
    }
})

test('T1901 a tag edit checks the original, sends once with its initial revision, rereads after conflict or lost reply', async () => {
    let reachable = true
    let legacy = true
    let lost = false
    const posts: string[] = []
    let rereads = 0
    const rev = checklistHeadRev(tagged)
    const owner = new OwnerCalls({
        apiOn: () => true, hostOf: () => ({ host: { target: 'mini', hostId: 'm', name: 'Mini' }, reachable, older: false }),
        nameOf: () => 'Mini', readAgain: async () => ++rereads,
        call: async (_, req) => {
            if (req.method === 'GET') return { status: 200, body: Buffer.from(JSON.stringify({ checklist: legacy ? base : tagged, headRev: rev, rev: checklistRev(tagged) })) }
            posts.push(req.path)
            expect(JSON.parse(req.body!.toString())).toEqual({ tags: ['Email'], title: 'Inbox' })
            if (lost) throw new Error('lost reply')
            return { status: 409, body: Buffer.from(JSON.stringify({ error: { code: 'changed_since', message: 'changed' } })) }
        }
    })
    const shared = new SharedChecklists({ copies: () => [], ask: (mac, req) => owner.ask(mac, req), read: (mac, route) => owner.read(mac, route) })
    const edit = () => shared.edit('mini', 'list', { kind: 'update', tags: ['Email'], title: 'Inbox' }, rev)
    expect(await edit()).toMatchObject({ ok: false })
    legacy = false
    reachable = false
    expect(await edit()).toMatchObject({ ok: false })
    expect(posts).toEqual([])
    reachable = true
    expect(await edit()).toMatchObject({ ok: false, changed: true })
    expect(posts).toEqual(['/v1/checklists/list?rev=' + rev])
    lost = true
    expect(await edit()).toMatchObject({ ok: false, unknown: true })
    expect(posts).toHaveLength(2)
    expect(rereads).toBe(2)
})

test('T1901 REST and MCP forward tag edits only to a capable owner, including creation via hosts', async () => {
    const box = sandbox()
    let legacy = true
    const writes: unknown[] = []
    const host = await owner(box, {
        remoteHosts: () => [{ name: 'Mini', target: 'mini', id: 'm', enabled: true, createdAt: 1 }],
        checklistElsewhere: ref => ({ macId: 'mini', macName: 'Mini', id: base.id, ref }),
        readOwner: async () => ({ ok: true, body: { checklist: legacy ? base : tagged, headRev: checklistHeadRev(tagged), rev: checklistRev(tagged) } }),
        askOwner: async (_, request) => {
            writes.push(request.body)
            return { ok: true, body: { checklist: { ...base, tags: ['Email'] } } }
        },
        remoteApi: async (_, _name, request) => {
            if (request.method === 'POST') writes.push(JSON.parse(request.body!.toString()))
            const body = request.path === '/v1/health' ? { features: legacy ? [] : ['checklist-tags'] } : { checklist: tagged }
            return { status: 200, body: Buffer.from(JSON.stringify(body)), headers: {} }
        }
    })
    try {
        const { url, token } = JSON.parse(fs.readFileSync(path.join(box.home, '.climanager/control-api.json'), 'utf8'))
        const post = (route: string, body: unknown) => fetch(url + route, {
            method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body)
        })
        const patch = { title: 'Inbox', tags: ['Email'] }
        const update = () => post('/v1/checklists/list', patch)
        const create = () => post('/v1/hosts/Mini/api/v1/checklists', patch)
        const mcp = async () => (await (await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'checklist_update', arguments: { checklist: 'list', ...patch } } })).json()).result
        expect((await update()).status).toBe(409)
        expect((await mcp()).isError).toBe(true)
        expect((await create()).status).toBe(409)
        expect(writes).toEqual([])
        legacy = false
        expect((await update()).status).toBe(200)
        expect((await mcp()).isError).not.toBe(true)
        expect((await create()).status).toBe(200)
        expect(writes).toEqual([patch, patch, patch])
    } finally {
        await host.stop()
        fs.rmSync(box.root, { recursive: true, force: true })
    }
})
