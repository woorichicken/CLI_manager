import { expect, test } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { memory, owner, type Owner } from './fixtures/owner-mac'
import { sandbox, type Sandbox } from './fixtures/fake-ssh-host'

/** T2260 — a checklist that a bot's session makes has the tag `bot`; any other, and one the person took it off, does not. */

const BOT = '22530000-0000-4000-8000-000000000001'
const WORKER = '22530000-0000-4000-8000-000000000002'
const EIGHT = ['1', '2', '3', '4', '5', '6', '7', '8']

let box: Sandbox
let host: Owner
test.beforeEach(async () => {
    box = sandbox()
    const sessions = [{ id: BOT, name: 'scout', bot: 'scout' }, { id: WORKER, name: 'opened by scout', role: 'work' }]
    host = await owner(box, { store: memory({ workspaces: [{ id: 'w', name: 'w', path: '/w', sessions }] }) } as never)
})
test.afterEach(async () => {
    await host.stop()
    fs.rmSync(box.root, { recursive: true, force: true })
})

async function send(route: string, body: unknown, caller?: string) {
    const { url, token } = JSON.parse(fs.readFileSync(path.join(box.home, '.climanager/control-api.json'), 'utf8'))
    const response = await fetch(url + route, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(caller ? { 'X-Caller-Session': caller } : {}) }, body: JSON.stringify(body)
    })
    expect(response.ok).toBe(true)
    return response.json()
}

const WAYS = {
    REST: (input: object, caller?: string) => send('/v1/checklists', input, caller),
    MCP: async (input: object, caller?: string) => {
        const { result } = await send('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'checklist_create', arguments: input } }, caller)
        expect(result.isError).not.toBe(true)
        return JSON.parse(result.content[0].text)
    }
}

for (const [way, create] of Object.entries(WAYS)) {
    const tagsOf = async (input: object, caller?: string): Promise<string[]> => (await create(input, caller)).checklist.tags

    test(`T2260 ${way}: a bot's new checklist has the tag once, after the given ones, and none of those is lost`, async () => {
        expect(await tagsOf({ title: 'plain', items: ['one'] }, BOT)).toEqual(['bot'])
        expect(await tagsOf({ title: 'given', tags: ['launch'] }, BOT)).toEqual(['launch', 'bot'])
        expect(await tagsOf({ title: 'none given', tags: [] }, BOT)).toEqual(['bot'])
        expect(await tagsOf({ title: 'already', tags: ['#Bot', 'launch'] }, BOT)).toEqual(['Bot', 'launch'])
        expect(await tagsOf({ title: 'seven', tags: EIGHT.slice(1) }, BOT)).toEqual([...EIGHT.slice(1), 'bot'])
        expect(await tagsOf({ title: 'full', tags: EIGHT }, BOT)).toEqual(EIGHT)
        expect(host.checklists.list({ tag: 'bot' }).map((one) => one.title).sort()).toEqual(['already', 'given', 'none given', 'plain', 'seven'])
    })

    test(`T2260 ${way}: a session that the bot opened, a closed one and no session at all get nothing added`, async () => {
        for (const caller of [WORKER, '22530000-0000-4000-8000-00000000dead', undefined]) {
            expect(await tagsOf({ title: `${caller}`, items: ['one'] }, caller)).toEqual([])
            expect(await tagsOf({ title: `${caller} given`, tags: ['launch'] }, caller)).toEqual(['launch'])
        }
    })

    test(`T2260 ${way}: a bot that sends its checklist again keeps the tag, and does not put it back once it is off`, async () => {
        const input = { title: 'Launch', tags: ['launch'], items: ['one'] }
        const { checklist } = await create(input, BOT)
        expect(await create(input, BOT)).toMatchObject({ created: false, checklist: { tags: ['launch', 'bot'] } })
        expect(await tagsOf({ title: 'Launch', items: ['two'] }, BOT)).toEqual(['launch', 'bot'])
        expect(await tagsOf({ title: 'Launch', tags: [] }, BOT), 'an empty list clears them all').toEqual([])
        expect(await tagsOf(input, BOT)).toEqual(['launch'])
        host.checklists.update(checklist.id, { tags: ['launch'] })
        expect(await tagsOf({ title: 'Launch', items: ['three'] }, BOT)).toEqual(['launch'])
        expect(await tagsOf(input, BOT)).toEqual(['launch'])
        host.checklists.update(checklist.id, { tags: [] })
        expect(await tagsOf({ title: 'Launch', items: ['four'] }, BOT)).toEqual([])
    })

    test(`T2260 ${way}: a bot that adds to the person's checklist does not mark it`, async () => {
        host.checklists.create({ title: 'Mine', client: 'app', tags: ['home'] })
        expect(await create({ title: 'mine', items: ['one'] }, BOT)).toMatchObject({ created: false, checklist: { tags: ['home'] } })
        expect(await tagsOf({ title: 'mine', tags: ['launch'] }, BOT)).toEqual(['launch'])
    })

    test(`T2260 ${way}: a new checklist under the title of a finished one is the bot's again`, async () => {
        const { checklist } = await create({ title: 'Daily', items: ['one'] })
        host.checklists.updateItem(checklist.id, checklist.items[0].id, { done: true })
        expect(await create({ title: 'Daily', items: ['two'] }, BOT)).toMatchObject({ created: true, checklist: { tags: ['bot'] } })
    })
}
