import { expect, test } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { ChecklistStore, checkChecklistInput } from '../../src/main/ChecklistStore'
import { memory, owner } from './fixtures/owner-mac'
import { sandbox } from './fixtures/fake-ssh-host'

test('T1900 checklist tags use session labels, preserve omitted values and clear only on []', () => {
    const data = memory()
    const store = new ChecklistStore(data)
    const title = 'Review'
    const full = '🍏'.repeat(32)
    const input = { title, client: 'app', tags: [' ### QA  ', 'qa', 'User\n   feedback', ' ', full + 'v', '1', '2', '3', '4', '5', '6'] }
    const expected = ['QA', 'User feedback', full, '1', '2', '3', '4', '5']
    expect(checkChecklistInput(input, { requireTitle: true })).toEqual({ ok: true, title, tags: expected })
    const { id } = store.create(input)!.checklist
    const old = new ChecklistStore(data)
    old.create({ title, client: 'legacy', items: ['Review replies'] })
    old.update(id, { title: 'Mail', due: '2027-01-03' })
    old.updateItem(id, old.get(id)!.items[0].id, { text: 'Review each reply' })
    expect(data.get('checklists')).toMatchObject([{ id, tags: expected }])
    expect(store.list({ tag: '#user  FEEDBACK' })).toHaveLength(1)
    expect(store.list({ tag: 'user' })).toHaveLength(0)
    expect(store.create({ title: 'Mail', client: 'new', tags: ['##Done'] })!.checklist.tags).toEqual(['Done'])
    store.update(id, { tags: [] })
    expect(store.get(id)).not.toHaveProperty('tags')
})

test('T1900 REST and MCP agree across create, update, filter, conflict, bad inputs and a legacy edit', async () => {
    const box = sandbox()
    const host = await owner(box)
    try {
        const { url, token } = JSON.parse(fs.readFileSync(path.join(box.home, '.climanager/control-api.json'), 'utf8'))
        const request = async (route: string, body?: unknown, status = 200) => {
            const response = await fetch(url + route, {
                method: body === undefined ? 'GET' : 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify(body)
            })
            expect(response.status).toBe(status)
            return response.json()
        }
        const mcp = async (name: string, args: Record<string, unknown>) => {
            const { result } = await request('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
            expect(result.isError).not.toBe(true)
            return JSON.parse(result.content[0].text)
        }
        const route = '/v1/checklists'
        const { checklist } = await request(route, { title: 'Mail', tags: ['#QA', 'qa'], items: ['Read'] }, 201)
        expect(checklist.tags).toEqual(['QA'])
        const one = route + '/' + checklist.id
        const seen = await request(one)
        expect((await mcp('checklist_create', { title: 'Review', tags: ['feedback'] })).checklist.tags).toEqual(['feedback'])
        expect((await mcp('checklist_list', { tag: '#qa' })).checklists).toEqual([checklist])
        expect((await request(route + '?tag=missing')).checklists).toEqual([])
        expect((await request(route + '?tag=QA&status=done')).checklists).toEqual([])
        expect((await request(route, { title: 'Mail', items: ['Check'] })).checklist.tags).toEqual(['QA'])
        expect((await mcp('checklist_update', { checklist: checklist.id, tags: ['Test'] })).tags).toEqual(['Test'])
        await request(one + '?rev=' + seen.headRev, { tags: ['lost'] }, 409)
        const current = await request(one, { title: 'Email' })
        expect(current.checklist.tags).toEqual(['Test'])
        for (const tags of ['wrong', null, [5, 'valid'], [' ', '#']]) {
            await request(one, { title: 'Not saved', tags }, 400)
            await request(route, { title: 'Email', tags }, 400)
        }
        expect((await request(one)).checklist).toMatchObject({ title: 'Email', tags: ['Test'] })
        expect((await request(one, { tags: [] })).checklist.tags).toEqual([])
        expect(host.checklists.get(checklist.id)).not.toHaveProperty('tags')
    } finally {
        await host.stop()
        fs.rmSync(box.root, { recursive: true, force: true })
    }
})
