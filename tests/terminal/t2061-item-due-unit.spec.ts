import { expect, test } from '@playwright/test'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { ChecklistStore } from '../../src/main/ChecklistStore'
import { readOwnerChecklist, SharedChecklists } from '../../src/main/SharedChecklists'
import { checklistItemRev } from '../../src/main/sharedWorkRows'
import { checklistForAgent, checklistText } from '../../src/renderer/src/utils/checklistForAgent'
import { describeItemDue } from '../../src/renderer/src/utils/dueDate'
import { isItemDue, itemsByDue, localMinute } from '../../src/shared/itemDue'
import { carriesItemDue } from '../../src/shared/sharedChecklists'
import { readStoredItem } from '../../src/shared/sharedWork'
import { controlApi } from './fixtures/control-api'
import { sandbox } from './fixtures/fake-ssh-host'
import { memory, owner } from './fixtures/owner-mac'

/** T2061 — a deadline on each item of a checklist: kept as written, shown and sorted, and never lost to an older app in the group. */

test('T2061 a day or a day with a minute is taken, nothing else', () => {
    for (const due of ['2027-01-02', '2028-02-29', '2027-01-02 00:00', '2027-01-02 23:59']) expect(isItemDue(due), due).toBe(true)
    for (const due of ['2027-02-29', '2027-1-2', '2027-01-02 24:00', '2027-01-02 9:00', '2027-01-02T09:00', '2027-01-02 09:00:00', '2027-01-02 ', '0002', '', null, 5]) expect(isItemDue(due), String(due)).toBe(false)
})

test('T2061 a day that the place this Mac is in skipped is a day on it too, as written', () => {
    const zone = process.env.TZ
    const item = { id: 'pack', text: 'Pack', due: '2011-12-30 09:00' }
    try {
        for (const place of ['Asia/Seoul', 'Pacific/Apia']) {
            process.env.TZ = place
            expect(readOwnerChecklist({ id: 'trip', title: 'Trip', items: [item] })?.items[0].due, place).toBe(item.due)
            expect(readStoredItem({ kind: 'checklist-item-due', id: 'pack', due: item.due }), place).toMatchObject({ due: item.due })
        }
        expect(new Date(2011, 11, 30).getDate(), 'the place did skip it').toBe(31)
    } finally {
        if (zone === undefined) delete process.env.TZ
        else process.env.TZ = zone
    }
    expect(readStoredItem({ kind: 'checklist-item-due', id: 'pack', due: 'soon' }), 'not read is not «taken off»').toBeNull()
})

test('T2061 only a deadline the route reads asks for an app that knows them', () => {
    const due = '2027-01-02'
    const reads: Array<[string, unknown, boolean]> = [
        ['/v1/checklists', { title: 'Trip', due }, false],
        ['/v1/checklists', { title: 'Trip', items: ['Pack', { text: 'Map' }] }, false],
        ['/v1/checklists', { title: 'Trip', items: ['Pack', { text: 'Map', due }] }, true],
        ['/v1/checklists/', { title: 'Trip', items: { text: 'Map', due } }, true],
        ['/v1/checklists/list', { due }, false],
        ['/v1/checklists/list', { title: 'Trip', items: [{ text: 'Pack', due }] }, false],
        ['/v1/checklists/list/items', { items: ['Pack'], due }, false],
        ['/v1/checklists/list/items', { items: [{ text: 'Pack', due: null }] }, false],
        ['/v1/checklists/list/items', { items: [{ text: 'Pack', due }] }, true],
        ['/v1/checklists/list/items', { text: 'Pack', due }, true],
        ['/v1/checklists/list/items', { text: 'Pack', due: false }, true],
        ['/v1/checklists/list/items', { items: [{ text: 'Pack', due: 0 }] }, true],
        ['/v1/checklists', { title: 'Trip', items: [{ text: 'Pack', due: 0 }] }, true],
        ['/v1/checklists/list/items', { text: 'Pack', due: ' ' }, false],
        ['/v1/checklists/list/items', { text: 'Pack', due: null }, false],
        ['/v1/checklists/list/items', { text: [{ text: 'Pack', due }] }, true],
        ['/v1/checklists/list/items/1', { done: true }, false],
        ['/v1/checklists/list/items/1', { items: [{ due }] }, false],
        ['/v1/checklists/list/items/1?rev=a', { due }, true],
        ['/v1/checklists/list/items/1/', { due: null }, true],
        ['/v1/checklists/list/items/1/answer', { text: 'Yes', due }, false],
        ['/v1/crons/job', { due }, false]
    ]
    for (const [path, body, needed] of reads) expect(carriesItemDue(path, body), `${path} ${JSON.stringify(body)}`).toBe(needed)
})

test('T2061 how a deadline reads: a day is over when the day is, a minute when it comes', () => {
    const says = (due: string, now: string): string => Object.values(describeItemDue(due, now)).join(' · ')
    expect(says('2026-12-30', '2026-12-30 23:59')).toBe('Today · today')
    expect(says('2026-12-30', '2026-12-31 00:00')).toBe('1d overdue · overdue')
    expect(says('2026-12-30 14:00', '2026-12-30 13:59')).toBe('Today 14:00 · today')
    expect(says('2026-12-30 14:00', '2026-12-30 14:00')).toBe('Overdue 14:00 · overdue')
    expect(says('2026-12-31 00:10', '2026-12-30 23:59')).toBe('Tomorrow 00:10 · soon')
    expect(says('2026-12-31 00:10', '2026-12-31 00:00')).toBe('Today 00:10 · today')
    expect(says('2027-01-02 02:00', '2026-12-30 10:00')).toBe('Sat 02:00 · soon')
    expect(says('2027-02-11', '2026-12-30 10:00')).toBe('Feb 11, 2027 · later')
    expect(localMinute(new Date(2027, 0, 2, 3, 4))).toBe('2027-01-02 03:04')
})

test('T2061 by deadline: a day after the minutes of that day, those without after them, the finished last, equal ones as they were', () => {
    const items = ['', '2027-01-02', '2027-01-02 09:00', '', '2026-12-31', '2027-01-02 23:59', '2027-01-02'].map((due, i) => ({ id: i, ...(due ? { due } : {}) }))
    expect(itemsByDue(items).map((item) => item.id)).toEqual([4, 2, 5, 1, 6, 0, 3])
    expect(items.map((item) => item.id)).toEqual([0, 1, 2, 3, 4, 5, 6])
    const closed = [{ id: 'canceled', due: '2020-01-01', status: 'canceled' as const }, { id: 'done', due: '2019-01-01', doneAt: 5 }, { id: 'done, none', doneAt: 4 }]
    expect(itemsByDue([...closed, { id: 'open, none' }, { id: 'waiting', due: '2027-01-01', status: 'waiting' as const }]).map((item) => item.id)).toEqual(['waiting', 'open, none', 'canceled', 'done', 'done, none'])
})

test('T2061 what is copied follows the screen and keeps each item\'s own number', () => {
    const item = (id: string, due?: string) => ({ id, text: id, createdAt: 1, ...(due ? { due } : {}) })
    const list = { id: 'list', title: 'Trip', client: 'app', createdAt: 1, updatedAt: 1, items: [item('Pack'), item('Ferry', '2027-01-03'), item('Tickets', '2027-01-02 09:00')] }
    const picked = new Set(['Pack', 'Tickets'])
    expect(checklistText(list, picked, itemsByDue(list.items))).toBe('[ ] Tickets\n[ ] Pack')
    expect(checklistForAgent(list, undefined, undefined, picked, itemsByDue(list.items))).toMatch(/3\. \[ \] Tickets\n {3}Due: 2027-01-02 09:00\n1\. \[ \] Pack\n/)
})

test('T2061 REST and MCP set, change, keep and clear it; an edit from an older view is refused', async () => {
    const box = sandbox()
    const host = await owner(box)
    try {
        const api = await controlApi(join(box.home, '.climanager'))
        const mcp = async (name: string, args: object) => {
            const { result } = (await api('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })).json
            return result.isError ? { refused: result.content[0].text } : JSON.parse(result.content[0].text)
        }
        expect((await api('GET', '/v1/health')).json.features).toContain('checklist-item-due')
        const { tools } = (await api('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' })).json.result
        const items = (name: string) => tools.find((tool: { name: string }) => tool.name === name).inputSchema.properties.items
        expect(items('checklist_create')).toEqual(items('checklist_add_items'))
        expect((await mcp('checklist_create', { title: 'Garden', items: ['Dig', { text: 'Sow', done_means: 'watered', due: '2099-04-01' }] })).checklist.items).toMatchObject([{ text: 'Dig', due: null }, { text: 'Sow', doneMeans: 'watered', due: '2099-04-01' }])
        await api('DELETE', `/v1/checklists/${(await api('GET', '/v1/checklists')).json.checklists[0].id}`)

        const { checklist } = (await api('POST', '/v1/checklists', { title: 'Trip', items: ['Pack', { text: 'Ferry', due: '2099-01-03' }] })).json
        const one = `/v1/checklists/${checklist.id}`
        const dues = async () => (await api('GET', one)).json.checklist.items.map((item: { due: string | null }) => item.due)
        expect(await dues()).toEqual([null, '2099-01-03'])
        expect((await api('POST', one + '/items', { text: 'Tickets', due: '2020-01-02 09:00' })).status).toBe(200)
        expect((await mcp('checklist_add_items', { checklist: 'Trip', items: [{ text: 'Map', due: '2099-02-01' }] })).added).toBe(1)
        expect((await mcp('checklist_set_item', { checklist: 'Trip', item: 1, due: '2099-01-01 08:30' })).items[0].due).toBe('2099-01-01 08:30')
        const ids = (await api('GET', one)).json.checklist.items.map((item: { id: string }) => item.id)

        const { itemRevs } = (await api('GET', one)).json
        const saved = await api('POST', `${one}/items/1?rev=${itemRevs[ids[0]]}`, { due: '2099-01-01' })
        expect(saved.json.itemRev).toBe((await api('GET', one)).json.itemRevs[ids[0]])
        expect((await api('POST', `${one}/items/1?rev=${saved.json.itemRev}`, { due: '2099-01-01 07:00' })).status).toBe(200)
        expect((await api('POST', `${one}/items/1?rev=${itemRevs[ids[0]]}`, { due: null })).status).toBe(409)
        const notSeen = new SharedChecklists({ copies: () => [], read: async (_, path) => ({ ok: true, body: (await api('GET', path)).json }), ask: async (_, request) => {
            const { status, json } = await api('POST', `${request.path}?rev=${request.rev}`, request.body as object)
            return { ok: false, why: json.error.code === 'changed_since' ? 'changed' : 'refused', status, message: json.error.message }
        } })
        expect(await notSeen.edit('mac', checklist.id, { kind: 'item', itemId: ids[0], due: '2099-01-09' }, 'unknown'), 'the panel had no revision to go by').toMatchObject({ ok: false, changed: true })

        for (const patch of [{ text: 'Pack bags' }, { done: true }, { done: false }, { assignee: 'bot:scout' }, { status: 'waiting', wait: 'the weather' }]) expect((await api('POST', one + '/items/1', patch)).status).toBe(200)
        expect((await dues())[0]).toBe('2099-01-01 07:00')
        for (const due of ['tomorrow', '2099-02-30', '2099-01-01 25:00', 5, true]) expect((await api('POST', one + '/items/1', { text: 'Not this', due })).json.error.message).toMatch(/YYYY-MM-DD HH:MM/)
        expect((await mcp('checklist_set_item', { checklist: 'Trip', item: 1, due: 'soon' })).refused).toMatch(/YYYY-MM-DD HH:MM/)
        expect((await api('GET', one)).json.checklist.items[0]).toMatchObject({ text: 'Pack bags', due: '2099-01-01 07:00', overdue: false })

        const open = (await api('GET', '/v1/checklist-items?open=1')).json.items
        expect(open.map((item: { due: string; overdue: boolean }) => [item.due, item.overdue])).toEqual([['2099-01-01 07:00', false], ['2099-01-03', false], ['2020-01-02 09:00', true], ['2099-02-01', false]])
        await api('POST', one + '/items/3', { done: true })
        expect((await api('GET', one)).json.checklist.items[2].overdue).toBe(false)
        expect((await mcp('checklist_set_item', { checklist: 'Trip', item: 1, due: null })).items[0].due).toBeNull()
        expect((await api('POST', one + '/items/2', { due: '' })).status).toBe(200)
        expect(await dues()).toEqual([null, null, '2020-01-02 09:00', '2099-02-01'])
        expect((await api('GET', one)).json.checklist.items.map((item: { id: string }) => item.id)).toEqual(ids)
    } finally {
        await host.stop()
        rmSync(box.root, { recursive: true, force: true })
    }
})

test('T2061 what an owner says of the deadlines of its items: nothing at all, on an app that does not know them, or none', async () => {
    const whole = (item: object) => new SharedChecklists({
        copies: () => [], ask: async () => ({ ok: true, body: {} }),
        read: async () => ({ ok: true, body: { checklist: { id: 'trip', title: 'Trip', items: [{ id: 'pack', text: 'Pack', ...item }] }, rev: 'a'.repeat(16), headRev: 'a'.repeat(16), itemRevs: {} } })
    }).whole('studio', 'trip')
    expect(await whole({})).toMatchObject({ ok: true, value: { duesUnknown: true } })
    for (const due of [null, '2027-01-02']) expect((await whole({ due }) as { value: object }).value, String(due)).not.toHaveProperty('duesUnknown')
})

test('T2061 the same deadline again writes nothing, and an item without one keeps the revision it had', () => {
    const data = memory()
    let writes = 0
    const store = new ChecklistStore({ ...data, set(key, value) { writes++; data.set(key, value) } })
    const list = store.create({ title: 'Trip', client: 'app', items: ['Pack'] }, 100)!.checklist
    const before = checklistItemRev(list.items[0])
    const set = (due: string | null, now: number) => store.setItemWork(list.id, list.items[0].id, { due }, undefined, now)
    set('2027-01-02', 200)
    set('2027-01-02', 300)
    expect(writes).toBe(2)
    expect(store.get(list.id)!.items[0]).toMatchObject({ due: '2027-01-02', updatedAt: 200 })
    expect(checklistItemRev(store.get(list.id)!.items[0])).not.toBe(before)
    set(null, 400)
    expect(store.get(list.id)!.items[0]).not.toHaveProperty('due')
    expect(checklistItemRev(store.get(list.id)!.items[0])).toBe(before)
})

test('T2061 a Mac whose app does not know item deadlines is not asked to keep one, by any way in', async () => {
    const box = sandbox()
    const writes: unknown[] = []
    let features = ['checklist-tags', 'checklist-star']
    const health = () => ({ ok: true as const, body: { ok: true, features } })
    const host = await owner(box, {
        remoteHosts: () => [{ name: 'Studio', target: 'studio', id: 's', enabled: true, createdAt: 1 }],
        checklistElsewhere: (ref) => ({ macId: 'studio', macName: 'Studio', id: 'list', ref }),
        readOwner: async (_, path) => { expect(path).toBe('/v1/health'); return health() },
        askOwner: async (_, request) => { writes.push(request.body); return { ok: true, body: { checklist: { id: 'list', title: 'Trip', items: [], done: 0, total: 0 } } } },
        remoteApi: async (_, _name, request) => {
            if (request.method === 'POST') writes.push(JSON.parse(request.body!.toString()))
            return { status: 200, body: Buffer.from(JSON.stringify(health().body)), headers: {} }
        }
    })
    const shared = new SharedChecklists({
        copies: () => [], read: async () => health(),
        ask: async (_, request) => { writes.push(request.body); return { ok: true, body: { itemRev: 'a'.repeat(16) } } }
    })
    try {
        const api = await controlApi(join(box.home, '.climanager'))
        const tool = async (name: string, args: object) => (await api('POST', '/mcp', { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: { checklist: 'list', ...args } } })).json.result.isError !== true
        const http = async (path: string, body: object) => (await api('POST', path, body)).status === 200
        const direct = '/v1/hosts/Studio/api/v1/checklists'
        const ways: Record<string, () => Promise<boolean>> = {
            'an item by REST': () => http('/v1/checklists/list/items/1', { text: 'Pack', due: '2027-01-02' }),
            'clearing by REST': () => http('/v1/checklists/list/items/1', { due: null }),
            'new items by REST': () => http('/v1/checklists/list/items', { items: ['Map', { text: 'Pack', due: '2027-01-02' }] }),
            'one new item by REST': () => http('/v1/checklists/list/items', { text: 'Pack', due: '2027-01-02' }),
            'an item by MCP': () => tool('checklist_set_item', { item: 1, due: '2027-01-02' }),
            'new items by MCP': () => tool('checklist_add_items', { items: [{ text: 'Pack', due: '2027-01-02' }] }),
            'a new checklist on that Mac': () => http(direct, { title: 'Trip', items: [{ text: 'Pack', due: '2027-01-02' }] }),
            'an item on that Mac': () => http(`${direct}/list/items/1`, { due: '2027-01-02' }),
            'new items on that Mac': () => http(`${direct}/list/items`, { items: [{ text: 'Pack', due: '2027-01-02' }] }),
            'the panel': async () => (await shared.edit('studio', 'list', { kind: 'item', itemId: 'one', due: '2027-01-02' }, 'b'.repeat(16))).ok
        }
        for (const [way, send] of Object.entries(ways)) expect(await send(), way).toBe(false)
        expect(writes).toEqual([])
        for (const send of [() => http('/v1/checklists/list/items/1', { done: true }), () => http(`${direct}/list/items`, { items: ['Map'] }), () => tool('checklist_check', { item: 1 })]) expect(await send()).toBe(true)
        expect(writes).toHaveLength(3)
        features = [...features, 'checklist-item-due']
        for (const [way, send] of Object.entries(ways)) expect(await send(), way).toBe(true)
        expect(JSON.stringify(writes.slice(3)).match(/"due":(?:"2027-01-02"|null)/g)).toHaveLength(Object.keys(ways).length)
    } finally {
        await host.stop()
        rmSync(box.root, { recursive: true, force: true })
    }
})
