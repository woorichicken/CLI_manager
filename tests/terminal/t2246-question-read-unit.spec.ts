import { expect, test } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { botItemCounter } from '../../src/main/BotService'
import { ChecklistStore } from '../../src/main/ChecklistStore'
import { PhoneDevices } from '../../src/main/phone/PhoneDevices'
import { PhoneServer } from '../../src/main/phone/PhoneServer'
import { parseRemoteBots, RemoteBots } from '../../src/main/RemoteBots'
import { RemoteApiError } from '../../src/main/RemoteControlApi'
import { SharedChecklists } from '../../src/main/SharedChecklists'
import { checklistItemRev } from '../../src/main/sharedWorkRows'
import { botItems, needsYouCount, openItemCount, unreadCount, unreadOf } from '../../src/renderer/src/utils/bots'
import { parseRemoteBotItems } from '../../src/shared/botItems'
import { controlApi, type Api } from './fixtures/control-api'
import { sandbox, type Sandbox } from './fixtures/fake-ssh-host'
import { memory, owner, type Owner } from './fixtures/owner-mac'

/**
 * T2246 — a question marked read stops counting as waiting for a look and nothing else: the item asks as before, can be
 * answered, and its bot hears nothing. Another question starts unread. The mark is kept on the Mac the checklist is on;
 * where that Mac's app does not know of it, the caller is told that nothing was changed.
 */

const BOT = { kind: 'bot', name: 'scout' } as const

function asked(): { store: ChecklistStore; id: string; item: () => ReturnType<ChecklistStore['list']>[number]['items'][number]; ask: (text: string, at?: number) => void; writes: () => number } {
    let writes = 0
    const store = new ChecklistStore(memory(), () => { writes += 1 })
    const { id, items } = store.create({ title: 'Trip', items: [{ text: 'Seats', assignee: BOT }], client: 'test' }, 1)!.checklist
    const ask = (text: string, at = 10): void => {
        expect(store.setItemWork(id, items[0].id, { status: 'needs_you', ask: { text, replies: ['Aisle', 'Window'] } }, undefined, at)).toMatchObject({ ok: true })
    }
    ask('Which seats?')
    return { store, id, item: () => store.get(id)!.items[0], ask, writes: () => writes }
}

test('T2246 read and unread again change the mark alone; the first time stays, and nothing is written twice', () => {
    const { store, id, item, writes } = asked()
    const before = item()
    const rev = checklistItemRev(before)
    expect(store.markAskRead(id, before.id, true, before.ask!.id, 100)).toMatchObject({ ok: true })
    expect(item()).toEqual({ ...before, ask: { ...before.ask, readAt: 100 } })
    expect(checklistItemRev(item()), 'an answer being written elsewhere is not refused for it').toBe(rev)
    const written = writes()
    expect(store.markAskRead(id, before.id, true, before.ask!.id, 200)).toMatchObject({ ok: true })
    expect(item().ask!.readAt).toBe(100)
    expect(writes()).toBe(written)
    expect(store.markAskRead(id, before.id, false, before.ask!.id, 300)).toMatchObject({ ok: true })
    expect(item()).toEqual(before)
})

test('T2246 asked again, in the same words or others, it is unread; a mark meant for the question before is refused', () => {
    for (const words of ['Which seats?', 'Window or aisle?']) {
        const { store, id, item, ask } = asked()
        const first = item().ask!.id
        store.markAskRead(id, item().id, true, first)
        ask(words, 20)
        expect(item().ask!.readAt).toBeUndefined()
        expect(store.markAskRead(id, item().id, true, first)).toMatchObject({ ok: false, code: 'ask_changed' })
        expect(item().ask!.readAt).toBeUndefined()
    }
})

test('T2246 what else happens to the item leaves the mark; a question that is answered has none to set', () => {
    const { store, id, item } = asked()
    store.markAskRead(id, item().id, true, undefined, 100)
    store.setItemWork(id, item().id, { due: '2099-01-02', doneMeans: 'booked', assignee: { kind: 'bot', name: 'guide' } })
    store.updateItem(id, item().id, { text: 'Seats and bags' })
    expect(item().ask!.readAt).toBe(100)
    expect(store.answerItem(id, item().id, 'Aisle', 'app', 200)).toMatchObject({ ok: true })
    expect(item().status).toBe('working')
    expect(store.markAskRead(id, item().id, false)).toMatchObject({ ok: false, code: 'not_needs_you' })
    expect(store.markAskRead(id, 'gone', true)).toBe('missing')
})

test('T2258 a question reopened after «answered in session» is unread again; no other way back takes the mark off', () => {
    const { store, id, item } = asked()
    const [itemId, question] = [item().id, item().ask!]
    store.markAskRead(id, itemId, true, question.id, 100)
    expect(unreadCount(botItems(store.list()), 'scout')).toBe(0)

    store.setItemWork(id, itemId, { assignee: { kind: 'bot', name: 'guide' } })
    store.setItemWork(id, itemId, { assignee: BOT })
    expect(item().ask!.readAt, 'another assignee').toBe(100)

    expect(store.answerItem(id, itemId, 'In session', 'app', 200, question.id, false, true)).toMatchObject({ ok: true })
    expect(store.reopenQuestion(id, itemId, item().answer!.id!, 300)).toBe(true)
    expect(item()).toMatchObject({ status: 'needs_you', ask: question })
    expect(item().ask).not.toHaveProperty('readAt')
    expect(unreadCount(botItems(store.list()), 'scout')).toBe(1)

    store.markAskRead(id, itemId, true, question.id, 400)
    store.updateItem(id, itemId, { done: true })
    store.updateItem(id, itemId, { done: false })
    expect(item().ask!.readAt, 'checked and unchecked').toBe(400)
    store.setItemWork(id, itemId, { status: 'canceled' })
    store.setItemWork(id, itemId, { status: 'planned' })
    expect(item().ask!.readAt, 'canceled and taken up again').toBe(400)
})

test('T2246 the counts: all questions as before, and how many of them nobody looked at', () => {
    const store = new ChecklistStore(memory())
    const { id, items } = store.create({ title: 'Trip', items: ['a', 'b', 'c', 'd'].map((text) => ({ text, assignee: BOT })), client: 'test' })!.checklist
    for (const item of items.slice(0, 3)) store.setItemWork(id, item.id, { status: 'needs_you', ask: { text: `${item.text}?`, replies: [] } })
    for (const item of items.slice(0, 2)) store.markAskRead(id, item.id, true)
    const rows = botItems(store.list())
    expect([needsYouCount(rows, 'scout'), unreadCount(rows, 'scout'), openItemCount(rows, 'scout')]).toEqual([3, 1, 4])
    expect(botItemCounter(() => store.items({ open: true }))('scout')).toEqual({ open: 4, needsYou: 3, read: 2 })
    // what another Mac says is checked; one that does not say has read none
    const [odd, older, said] = parseRemoteBots({ bots: [{ name: 'a', needsYou: 1, needsYouRead: 9 }, { name: 'b', needsYou: 2 }, { name: 'c', needsYou: 3, needsYouRead: 1 }] })
    expect([odd, older, said].map(unreadOf)).toEqual([0, 2, 2])
})

test.describe('T2246 over the Control API', () => {
    let box: Sandbox
    let mac: Owner
    let api: Api
    test.beforeEach(async () => {
        box = sandbox()
        mac = await owner(box)
        api = await controlApi(join(box.home, '.climanager'))
    })
    test.afterEach(async () => {
        await mac.stop()
        rmSync(box.root, { recursive: true, force: true })
    })
    const mcp = async (name: string, args: object): Promise<{ isError?: boolean; text: string }> => {
        const { result } = (await api('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })).json
        return { isError: result.isError, text: result.content[0].text }
    }
    const question = async (): Promise<{ one: string; ask: { id: string; readAt: string | null }; itemId: string }> => {
        const { checklist } = (await api('POST', '/v1/checklists', { title: 'Trip', items: [{ text: 'Seats', assignee: 'bot:scout' }, 'Bags'] })).json
        const one = `/v1/checklists/${checklist.id}`
        const { ask, id: itemId } = (await api('POST', `${one}/items/1`, { ask: { text: 'Which seats?', replies: ['Aisle'] } })).json.checklist.items[0]
        return { one, ask, itemId }
    }

    test('REST marks it, lists say so, and it is still there to answer', async () => {
        const { one, ask, itemId } = await question()
        expect(ask.readAt).toBeNull()
        const marked = await api('POST', `${one}/items/1/read`, { askId: ask.id, itemId })
        expect(marked.status).toBe(200)
        expect(marked.json.checklist.items[0]).toMatchObject({ status: 'needs_you', answer: null, ask: { id: ask.id, readAt: expect.stringMatching(/Z$/) } })
        const listed = (await api('GET', '/v1/checklist-items?assignee=bot:scout')).json
        expect(listed.items[0].ask.readAt).toBe(marked.json.checklist.items[0].ask.readAt)
        expect(parseRemoteBotItems(listed, 'scout')[0].ask!.readAt).toBe(Date.parse(listed.items[0].ask.readAt))
        expect((await api('POST', `${one}/items/1/read`, { read: false })).json.checklist.items[0].ask.readAt).toBeNull()
        await api('POST', `${one}/items/1/read`)
        expect((await api('POST', `${one}/items/1/answer`, { text: 'Aisle', askId: ask.id })).json.checklist.items[0]).toMatchObject({ status: 'working', answer: { text: 'Aisle' } })
    })

    test('what cannot be marked is refused, and nothing is written', async () => {
        const { one, ask } = await question()
        const refused: Array<[string, object, number, string]> = [
            ['items/2/read', {}, 409, 'not_needs_you'],
            ['items/9/read', {}, 404, 'item_not_found'],
            ['items/1/read', { askId: 'another' }, 409, 'ask_changed'],
            ['items/1/read', { itemId: 'another' }, 409, 'item_changed'],
            ['items/1/read', { read: 'yes' }, 400, 'bad_request'],
            ['items/1/read', { askId: 5 }, 400, 'bad_request']
        ]
        for (const [route, body, status, code] of refused) {
            const answer = await api('POST', `${one}/${route}`, body)
            expect([answer.status, answer.json.error.code], `${route} ${JSON.stringify(body)}`).toEqual([status, code])
        }
        expect((await api('GET', one)).json.checklist.items[0].ask).toEqual(expect.objectContaining({ id: ask.id, readAt: null }))
    })

    test('MCP has the same', async () => {
        const { ask } = await question()
        const read = JSON.parse((await mcp('checklist_mark_read', { checklist: 'Trip', item: 1, ask_id: ask.id })).text)
        expect(read.items[0]).toMatchObject({ status: 'needs_you', ask: { readAt: expect.any(String) } })
        expect(JSON.parse((await mcp('checklist_mark_read', { checklist: 'Trip', item: 1, read: false })).text).items[0].ask.readAt).toBeNull()
        expect(await mcp('checklist_mark_read', { checklist: 'Trip', item: 2 })).toMatchObject({ isError: true })
    })
})

for (const over of ['REST', 'MCP'] as const) test(`T2257 over ${over} the session that asked cannot mark its question read; anyone else can, as before`, async () => {
    const box = sandbox()
    const sessions = ['asker', 'lead'].map((id) => ({ id, name: id, cwd: box.home }))
    const mac = await owner(box, { store: memory({ workspaces: [{ id: 'w', name: 'Work', path: box.home, sessions }] }) as never })
    try {
        const as = (headers: Record<string, string>): Promise<Api> => controlApi(join(box.home, '.climanager'), headers)
        const asker = await as({ 'X-Caller-Session': 'asker' })
        const nobody = await as({})
        const mark = async (api: Api, item: number, more: { read?: boolean; askId?: string } = {}): Promise<string> => {
            if (over === 'REST') {
                const { status, json } = await api('POST', `/v1/checklists/Trip/items/${item}/read`, more)
                return status === 200 ? 'ok' : `${status} ${json.error.code}`
            }
            const args = { checklist: 'Trip', item, read: more.read, ask_id: more.askId }
            const { result } = (await api('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'checklist_mark_read', arguments: args } })).json
            return result.isError ? `409 ${/own_question|ask_changed|not_needs_you/.exec(result.content[0].text)?.[0]}` : 'ok'
        }
        await asker('POST', '/v1/checklists', { title: 'Trip', items: ['Seats', 'Bags', 'Food'] })
        await asker('POST', '/v1/checklists/Trip/items/1', { ask: { text: 'Which seats?' } })
        await nobody('POST', '/v1/checklists/Trip/items/2', { ask: { text: 'How many bags?' } })
        const list = () => mac.checklists.list()[0]
        const [seats, bags] = list().items
        expect([seats.ask!.by, bags.ask!.by]).toEqual(['asker', undefined])

        const before = list()
        expect(await mark(asker, 1)).toBe('409 own_question')
        expect(await mark(asker, 1, { askId: seats.ask!.id })).toBe('409 own_question')
        expect(list()).toEqual(before)
        expect(await mark(asker, 1, { askId: 'another' })).toBe('409 ask_changed')

        const others: Array<[string, Record<string, string>]> = [
            ['another session', { 'X-Caller-Session': 'lead' }], ['a caller that does not say', {}],
            ['a session not here', { 'X-Caller-Session': 'gone' }], ['a call another Mac passes on', { 'X-Climanager-Forwarded': '1' }]
        ]
        for (const [who, headers] of others) {
            expect(await mark(await as(headers), 1), who).toBe('ok')
            expect(list().items[0].ask!.readAt, who).toBeGreaterThan(0)
            expect(await mark(asker, 1, { read: false }), 'the asker may put it back').toBe('ok')
            expect(list().items[0].ask!.readAt, who).toBeUndefined()
        }
        expect(await mark(asker, 2), 'a question that does not say who asked').toBe('ok')
        mac.checklists.answerItem(before.id, seats.id, 'Aisle', 'app')
        expect(await mark(asker, 1), 'nothing waits there any more').toBe('409 not_needs_you')
    } finally {
        await mac.stop()
        rmSync(box.root, { recursive: true, force: true })
    }
})

for (const older of [false, true]) test(`T2246 a checklist on another Mac is marked there${older ? '; its older app says nothing was changed' : ''}`, async () => {
    const box = sandbox()
    const sent: Array<{ path: string; body?: unknown }> = []
    const noRoute = { ok: false as const, why: 'refused' as const, code: 'no_route', status: 404, message: 'No route.' }
    const there = { id: 'list', title: 'Trip', items: [], done: 0, total: 0 }
    const ask = async (_: string, request: { path: string; body?: unknown }) => {
        sent.push(request)
        return older ? noRoute : { ok: true as const, body: { checklist: there } }
    }
    const mac = await owner(box, { checklistElsewhere: (ref) => ({ macId: 'studio', macName: 'Studio', id: 'list', ref }), readOwner: async () => ({ ok: true, body: {} }), askOwner: ask })
    try {
        const api = await controlApi(join(box.home, '.climanager'))
        const rest = await api('POST', '/v1/checklists/list/items/one/read', { askId: 'q1' })
        const { result } = (await api('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'checklist_mark_read', arguments: { checklist: 'list', item: 'one', read: false } } })).json
        const panel = await new SharedChecklists({ copies: () => [], read: async () => ({ ok: true, body: {} }), ask }).edit('studio', 'list', { kind: 'read', itemId: 'one', read: true, askId: 'q1' }, undefined)
        expect(sent.map(({ path, body }) => [path, body])).toEqual([
            ['/v1/checklists/list/items/one/read', { askId: 'q1' }],
            ['/v1/checklists/list/items/one/read', { read: false }],
            ['/v1/checklists/list/items/one/read', { read: true, itemId: 'one', askId: 'q1' }]
        ])
        if (older) {
            expect(rest).toMatchObject({ status: 409, json: { error: { code: 'needs_update', message: expect.stringContaining('Nothing was changed') } } })
            expect(result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('Nothing was changed') }] })
            expect(panel).toMatchObject({ ok: false, message: expect.stringContaining('Nothing was changed') })
        } else expect([rest.status, !!result.isError, panel.ok]).toEqual([200, false, true])
    } finally {
        await mac.stop()
        rmSync(box.root, { recursive: true, force: true })
    }
})

test('T2246 a bot on another Mac: marked there, and never said to be when it may not have been', async () => {
    const calls: Array<{ path: string; body?: unknown }> = []
    let answer = async (): Promise<{ status: number; body: Buffer }> => ({ status: 200, body: Buffer.from('{}') })
    let isOn = true
    const bots = new RemoteBots({
        hosts: () => [{ target: 'attic', hostId: 'h', name: 'Attic' }], show: async () => true, apiOn: () => isOn,
        call: async (_, request) => { calls.push({ path: request.path, body: request.body }); return answer() }
    })
    expect(await bots.markQuestionRead('h', 'list', 'one', true, 'q1')).toEqual({ ok: true })
    expect(calls).toEqual([{ path: '/v1/checklists/list/items/one/read', body: { read: true, itemId: 'one', askId: 'q1' } }])

    // a read on its way was asked before the mark: what is read after it does not wait for that one's answer
    const ok = async () => ({ status: 200, body: Buffer.from('{}') })
    let late = (): void => {}
    answer = () => new Promise((resolve) => { late = () => void ok().then(resolve) })
    void bots.items('h', 'scout')
    answer = ok
    expect(await bots.markQuestionRead('h', 'list', 'one', true, 'q1')).toEqual({ ok: true })
    calls.length = 0
    void bots.items('h', 'scout')
    expect(calls.map((call) => call.path)).toEqual(['/v1/checklist-items?assignee=bot%3Ascout'])
    late()
    const refusal = (status: number, code: string, message: string) => async () => ({ status, body: Buffer.from(JSON.stringify({ error: { code, message } })) })
    answer = refusal(404, 'no_route', 'No route.')
    expect(await bots.markQuestionRead('h', 'list', 'one', true, 'q1')).toMatchObject({ ok: false, message: expect.stringContaining('Update CLI Manager') })
    answer = refusal(409, 'ask_changed', 'The question changed.')
    expect(await bots.markQuestionRead('h', 'list', 'one', true, 'q1')).toEqual({ ok: false, message: 'Attic: The question changed.' })
    answer = async () => { throw new RemoteApiError(502, 'ssh_failed', 'Attic cannot be reached.') }
    expect(await bots.markQuestionRead('h', 'list', 'one', true, 'q1')).toMatchObject({ ok: false })
    const asked = calls.length
    for (const [host, list, item, ask] of [['x', 'list', 'one', 'q1'], ['h', '../x', 'one', 'q1'], ['h', 'list', 'a b', 'q1'], ['h', 'list', 'one', 'a/b']]) expect(await bots.markQuestionRead(host, list, item, true, ask)).toMatchObject({ ok: false })
    isOn = false
    expect(await bots.markQuestionRead('h', 'list', 'one', true, 'q1')).toMatchObject({ ok: false })
    expect(calls).toHaveLength(asked)
})

test('T2246 the items of a bot on a Mac with an older app do not say read or unread', () => {
    const item = (ask: object) => ({ items: [{ id: 'one', checklistId: 'list', checklistTitle: 'Trip', n: 1, text: 'Seats', status: 'needs_you', assignee: BOT, ask: { id: 'q1', text: 'Which?', replies: [], at: '2027-01-01T00:00:00.000Z', ...ask } }] })
    expect('readAt' in parseRemoteBotItems(item({}), 'scout')[0].ask!).toBe(false)
    expect(parseRemoteBotItems(item({ readAt: null }), 'scout')[0].ask!.readAt).toBeNull()
    expect(parseRemoteBotItems(item({ readAt: 'soon' }), 'scout')[0].ask!.readAt).toBeNull()
})

test('T2246 the phone: a device that can type marks it; one that only watches, a strange page and a bad body change nothing', async () => {
    const data = mkdtempSync(join(tmpdir(), 't2246-'))
    const devices = new PhoneDevices(join(data, 'devices.json'))
    const marked: unknown[] = []
    const server = new PhoneServer({
        devices, staticDir: data, conversation: {}, terminals: {}, onStateChange: () => undefined, statusPoller: { start: () => undefined, stop: () => undefined },
        push: { forgetOwner: () => undefined, publicKey: () => 'key', keysProblem: () => null, count: () => 0, onStatus: () => undefined },
        tailscale: { read: async () => ({ found: false, owner: null, dnsName: null }), peek: () => null },
        listSessions: () => ({ sessions: [], sessionFolders: [] }), sessionExists: () => false, maskLine: (text: string) => text, recordPhoneInput: () => undefined, subscribeConversation: () => () => undefined,
        markBotQuestionRead: (input: { itemId: string }) => {
            if (input.itemId === 'gone') return { refused: { status: 409, code: 'ask_changed', message: 'The question changed.' } }
            marked.push(input)
            return { status: 'marked' }
        }
    } as never)
    try {
        const base = `http://127.0.0.1:${(await server.apply({ enabled: true, port: 0 } as never)).port}`
        const pair = (role: 'drive' | 'watch'): string => {
            const paired = devices.pair(devices.startPairing(role).code, role)
            if ('error' in paired) throw new Error(paired.error)
            return `climanager_phone=${paired.token}`
        }
        const [drive, watch] = [pair('drive'), pair('watch')]
        const good = { checklistId: 'list', itemId: 'one', askId: 'q1', read: true }
        const post = async (body: object, cookie?: string, origin = base): Promise<number> => (await fetch(`${base}/api/phone/checklist-items/read`, { method: 'POST', headers: { ...(cookie ? { cookie } : {}), origin, 'content-type': 'application/json' }, body: JSON.stringify(body) })).status
        expect(await post(good)).toBe(401)
        expect(await post(good, watch)).toBe(403)
        expect(await post(good, drive, 'https://elsewhere.example')).toBe(403)
        for (const bad of [{ ...good, read: 'yes' }, { ...good, itemId: '' }, { ...good, askId: 5 }, {}]) expect(await post(bad, drive), JSON.stringify(bad)).toBe(400)
        expect(await post({ ...good, itemId: 'gone' }, drive)).toBe(409)
        expect(marked).toEqual([])
        expect(await post(good, drive)).toBe(200)
        expect(marked).toEqual([good])
    } finally {
        server.stop()
        rmSync(data, { recursive: true, force: true })
    }
})
