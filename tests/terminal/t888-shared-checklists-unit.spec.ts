import { test, expect } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { ChecklistStore } from '../../src/main/ChecklistStore'
import { ControlApiServer } from '../../src/main/ControlApiServer'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { OwnerCalls } from '../../src/main/OwnerCalls'
import { RemoteControlApi } from '../../src/main/RemoteControlApi'
import { readOwnerChecklist, SharedChecklists } from '../../src/main/SharedChecklists'
import { checklistHeadRev, checklistItemRev, checklistRev } from '../../src/main/sharedWorkRows'
import { DEFAULT_CONTROL_API, type Checklist } from '../../src/shared/types'
import { sandbox, type Sandbox } from './fixtures/fake-ssh-host'
import { memory, owner, type Owner } from './fixtures/owner-mac'

/**
 * T888 — decision 0034 slice 4: another Mac's checklist read, checked, added to and answered from here, each asked of the
 * Mac that has it; and an agent's Control API call that names a checklist this Mac does not have goes there by itself.
 */

test.describe('T888 another Mac\'s checklists', () => {
    let box: Sandbox
    let mini: Owner
    let list: Checklist
    let shared: SharedChecklists
    let own: ChecklistStore
    let server: ControlApiServer
    let extra: Array<{ owner: string; ownerName: string; title: string; id: string }>
    let calls: string[]
    let frozen: Checklist[] | null
    let bookSaysWho: boolean
    /** Sessions in Mini's list: another Mac's, or its own. */
    let shownOnMini: Array<{ id: string; remote?: { host: string; via: 'daemon'; hostOwned: true } }>

    test.beforeEach(async () => {
        box = sandbox({ tmux: false, apiForward: true })
        shownOnMini = []
        bookSaysWho = true
        mini = await owner(box, { macRunning: (remote?: { host: string }) => (remote ? { book: 'mac-book', copy: 'mac-copy' }[remote.host] : 'mac-mini'), store: { get: (key: string) => (key === 'workspaces' ? [{ id: 'w', name: 'W', path: '/w', sessions: shownOnMini.map((session) => ({ name: session.id, ...session })) }] : undefined), set: () => undefined } } as never)
        list = mini.checklists.create({ title: 'Release', items: [{ text: 'build' }, { text: 'tag' }], client: 'clim' } as never)!.checklist
        extra = []
        calls = []
        frozen = null
        const api = new RemoteControlApi({ sshBinary: path.join(box.bin, 'ssh'), controlDir: path.join(box.root, 'control'), thisMac: 'Book', timeoutMs: 8_000 })
        const ownerCalls = new OwnerCalls({
            hostOf: () => ({ host: { target: 'mini', hostId: 'h-mini', name: 'Mini' }, reachable: true, older: false }), nameOf: () => 'Mini', apiOn: () => true, readAgain: async () => true,
            call: (host, request) => {
                calls.push(`${request.method} ${request.path}`)
                return api.forward(host.target, host.name, { client: 'shared', ...request, contentType: 'application/json' })
            }
        })
        shared = new SharedChecklists({
            ask: (mac, request) => ownerCalls.ask(mac, request), read: (mac, route) => ownerCalls.read(mac, route),
            hostName: (mac) => ({ m: 'The mini', c: 'Office' })[mac],
            copies: () => [...(frozen ?? mini.checklists.list()).map((entry) => ({ owner: 'm', ownerName: 'Mini', title: entry.title, id: entry.id })), ...extra]
                .map((entry) => ({ owner: entry.owner, ownerName: entry.ownerName, item: { kind: 'checklist', id: entry.id, title: entry.title } as never }))
        })
        const store = memory()
        own = new ChecklistStore(store)
        const quiet = new Proxy({}, { get: () => () => false })
        const service = new ControlApiService({
            store, terminals: { on: () => undefined, events: { on: () => undefined }, hasTerminal: () => false }, mirror: quiet, broadcast: () => undefined, hookStatus: () => null, relations: quiet,
            sessionFolders: { list: () => [] }, inbox: quiet, checklists: own, remoteHosts: () => [],
            askOwner: (mac: string, request: never) => ownerCalls.ask(mac, request), readOwner: (mac: string, route: string) => ownerCalls.read(mac, route), checklistElsewhere: (ref: string) => shared.find(ref),
            macRunning: () => (bookSaysWho ? 'mac-book' : undefined)
        } as unknown as ControlApiDeps)
        server = new ControlApiServer({ service, store, appVersion: 't888', homeDir: path.join(box.root, 'book') } as never)
        const state = await server.apply({ ...DEFAULT_CONTROL_API, enabled: true, port: 0 })
        expect(state.running, state.error).toBe(true)
    })
    test.afterEach(async () => {
        await server.stop()
        await mini.stop()
        fs.rmSync(box.root, { recursive: true, force: true })
    })

    const now = (): Checklist => mini.checklists.list().find((entry) => entry.id === list.id)!
    const http = async (method: string, route: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: any }> => {
        const { url, token } = JSON.parse(fs.readFileSync(path.join(box.root, 'book', 'control-api.json'), 'utf8')) as { url: string; token: string }
        const res = await fetch(url + route, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) })
        const text = await res.text()
        return { status: res.status, json: text ? JSON.parse(text) : null }
    }

    test('two people, two items: both stay; the same item seen before a change is refused', async () => {
        const [first, second] = now().items
        const seen = checklistItemRev(first)
        expect(await shared.edit('m', list.id, { kind: 'item', itemId: first.id, done: true }, seen)).toEqual({ ok: true, value: { itemRev: checklistItemRev(now().items[0]) } })
        expect(await shared.edit('m', list.id, { kind: 'item', itemId: second.id, done: true }, checklistItemRev(second))).toEqual({ ok: true, value: { itemRev: checklistItemRev(now().items[1]) } })
        expect(now().items.map((item) => item.doneAt !== undefined)).toEqual([true, true])
        expect(await shared.edit('m', list.id, { kind: 'item', itemId: first.id, text: 'late' }, seen)).toMatchObject({ ok: false, message: expect.stringContaining('changed on Mini meanwhile') })
        expect(now().items[0].text).toBe('build')
    })

    test('title, deadline, a new item, an assignee, an answer, removals — each on the Mac that has it', async () => {
        const edit = (value: unknown, rev?: string): ReturnType<SharedChecklists['edit']> => shared.edit('m', list.id, value, rev)
        expect(await edit({ kind: 'update', title: 'Release 2', due: '2026-12-31' }, checklistHeadRev(now()))).toMatchObject({ ok: true })
        const titled = checklistHeadRev(now())
        expect(await edit({ kind: 'add-item', text: 'announce' })).toMatchObject({ ok: true })
        const [build, tag] = now().items
        expect(await edit({ kind: 'item', itemId: build.id, assignee: 'bot:event' })).toMatchObject({ ok: true })
        mini.checklists.setItemWork(list.id, tag.id, { status: 'needs_you', ask: { text: 'Which tag?', replies: ['v1'] } } as never)
        const whole = await shared.whole('m', list.id)
        if (!whole.ok) throw new Error(whole.message)
        expect(whole.value.checklist).toMatchObject({ title: 'Release 2', due: '2026-12-31', items: [{ text: 'build', assignee: { kind: 'bot', name: 'event' } }, { status: 'needs_you', ask: { text: 'Which tag?', replies: ['v1'] } }, { text: 'announce' }] })
        expect(await edit({ kind: 'answer', itemId: tag.id, text: 'v1', askId: whole.value.checklist.items[1].ask!.id }, whole.value.revs.itemRevs[tag.id])).toMatchObject({ ok: true })
        // the digests its Mac gives with it are the ones it compares with
        const read = await shared.whole('m', list.id)
        expect(read).toMatchObject({ ok: true, value: { revs: { rev: checklistRev(now()), headRev: titled, itemRevs: Object.fromEntries(now().items.map((item) => [item.id, checklistItemRev(item)])) } } })
        expect(await edit({ kind: 'update', title: 'Release 3' }, titled), 'items added and answered meanwhile are no reason to refuse a title').toMatchObject({ ok: true })
        expect(await edit({ kind: 'update', title: 'Release 4' }, titled)).toMatchObject({ ok: false, changed: true })
        expect(now().items[1]).toMatchObject({ status: 'working', answer: { text: 'v1' } })
        expect(await edit({ kind: 'remove-item', itemId: build.id })).toMatchObject({ ok: true })
        expect(await edit({ kind: 'remove' }, checklistRev(list)), 'not the list that was seen').toMatchObject({ ok: false })
        expect(await edit({ kind: 'remove' }, checklistRev(now()))).toMatchObject({ ok: true })
        expect(mini.checklists.list()).toEqual([])
    })

    test('an answer whose reply was lost is told apart from one refused', async () => {
        const answered = (why: 'unknown' | 'refused'): Promise<unknown> =>
            new SharedChecklists({ ask: async () => ({ ok: false, why, message: 'm' }) } as never).edit('m', list.id, { kind: 'answer', itemId: list.items[0].id, text: 'yes' }, 'r')
        expect(await answered('unknown')).toEqual({ ok: false, message: 'm', unknown: true })
        expect(await answered('refused')).toEqual({ ok: false, message: 'm' })
    })

    test('an agent\'s call for a checklist only another Mac has goes there; one here stays here', async () => {
        for (const ref of ['Release', list.id]) {
            const got = await http('GET', `/v1/checklists/${encodeURIComponent(ref)}`)
            expect(got.json.checklist, ref).toMatchObject({ id: list.id, title: 'Release' })
        }
        expect((await http('POST', '/v1/checklists/Release/items/1', { done: true })).status).toBe(200)
        expect(now().items[0].doneAt).toBeTruthy()
        expect((await http('POST', '/v1/checklists/Release/items/9', { done: true }))).toMatchObject({ status: 404 })

        // renamed there, and another takes its title: the copy here is late, the title is still that Mac's to resolve
        const late = mini.checklists.list()
        frozen = late
        mini.checklists.update(list.id, { title: 'Release (old)' } as never)
        const next = mini.checklists.create({ title: 'Release', items: [{ text: 'new build' }], client: 'clim' } as never)!.checklist
        expect((await http('POST', '/v1/checklists/Release/items/1', { done: true })).json.checklist.id).toBe(next.id)
        mini.checklists.remove(next.id)
        mini.checklists.update(list.id, { title: 'Release' } as never)
        frozen = null

        // MCP names it the same way
        const mcp = await http('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'checklist_check', arguments: { checklist: 'release', item: 2 } } })
        expect(mcp.json.result?.isError ?? false, JSON.stringify(mcp.json)).toBe(false)
        expect(mcp.json.result.content[0].text, 'the same words as for a checklist here').toBe('Release: 2/2 checked — all done.')
        const tool = async (name: string, args: Record<string, unknown>): Promise<any> => (await http('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { checklist: 'Release', ...args } } }, { 'X-Client-Name': 'claude' })).json.result.content[0].text
        expect(JSON.parse(await tool('checklist_ask', { item: 1, text: 'Go?' }))).toMatchObject({ title: 'Release', items: [{ status: 'needs_you' }, {}] })
        expect(JSON.parse(await tool('checklist_answer', { item: 1, text: 'Go' }))).toMatchObject({ checklist: { items: [{ answer: { text: 'Go', client: expect.stringContaining('claude') } }, {}] }, wake: { status: 'failed', note: expect.stringContaining('Nobody to send it to') } })
        expect(now().items[1].doneAt).toBeTruthy()

        // the same title here: this Mac's
        const local = own.create({ title: 'Release', items: [{ text: 'mine' }], client: 'x' } as never)!.checklist
        calls.length = 0
        expect((await http('POST', '/v1/checklists/Release/items/1', { done: true })).json.checklist.id).toBe(local.id)
        expect(calls).toEqual([])
    })

    test('a whole checklist of another Mac is removed by its id, never by a title: said twice, the second must not reach further', async () => {
        const local = own.create({ title: 'Release', items: [{ text: 'mine' }], client: 'x' } as never)!.checklist
        expect((await http('DELETE', '/v1/checklists/Release')).status).toBe(200)
        expect(own.list().map((entry) => entry.id)).not.toContain(local.id)
        const again = await http('DELETE', '/v1/checklists/Release')
        expect(again).toMatchObject({ status: 409, json: { error: { code: 'checklist_elsewhere', message: expect.stringMatching(new RegExp(`Mini has one.*${list.id}`)) } } })
        expect(now().title).toBe('Release')
        const item = now().items[1].id
        expect((await http('DELETE', `/v1/checklists/Release/items/${item}`)).status, 'one item is still named by the title').toBe(200)
        expect((await http('DELETE', `/v1/checklists/${list.id}`)).status).toBe(200)
        expect(mini.checklists.list()).toEqual([])
    })

    test('a deadline saved twice in one edit: the second goes on from the first, and not over somebody else\'s', async () => {
        const seen = checklistHeadRev(now())
        const first = await shared.edit('m', list.id, { kind: 'update', due: '2026-12-30' }, seen)
        expect(first).toEqual({ ok: true, value: { headRev: checklistHeadRev(now()) } })
        const mine = (first as { value: { headRev: string } }).value.headRev
        expect(await shared.edit('m', list.id, { kind: 'update', due: '2026-12-31' }, mine)).toMatchObject({ ok: true })
        expect(now().due).toBe('2026-12-31')
        mini.checklists.update(list.id, { due: '2027-01-05' } as never)
        expect(await shared.edit('m', list.id, { kind: 'update', due: '2026-12-29' }, mine)).toMatchObject({ ok: false, changed: true })
        expect(now().due).toBe('2027-01-05')
    })

    test('the same title on two other Macs is refused, with both ids; a call passed on is not passed on again', async () => {
        extra = [{ owner: 'c', ownerName: 'Company', title: 'release', id: 'other-1' }]
        const refused = await http('POST', '/v1/checklists/Release/items/1', { done: true })
        expect(refused).toMatchObject({ status: 409, json: { error: { code: 'ambiguous_checklist', message: expect.stringMatching(new RegExp(`Mini \\(${list.id}\\).*Company \\(other-1\\)`)) } } })
        extra = []
        expect((await http('GET', '/v1/checklists/Release', undefined, { 'X-Climanager-Forwarded': '1' })).status).toBe(404)
        expect((await http('GET', '/v1/checklists/Nobody')).status).toBe(404)
        expect(calls).toEqual([])
    })

    test('an id two other Macs have is nobody\'s: refused, nothing sent to either', async () => {
        extra = [{ owner: 'c', ownerName: 'Company', title: 'Release', id: list.id }]
        for (const [method, route, body] of [['DELETE', `/v1/checklists/${list.id}`, undefined], ['POST', `/v1/checklists/${list.id}/items/1`, { done: true }]] as const) {
            expect(await http(method, route, body)).toMatchObject({ status: 409, json: { error: { code: 'ambiguous_checklist', message: expect.stringMatching(/: The mini, Office\. .*\/v1\/hosts\//) } } })
        }
        expect(calls).toEqual([])
        expect(now()).toMatchObject({ title: 'Release', items: [{ text: 'build' }, { text: 'tag' }] })
    })

    test('a question put from here keeps who asked, when that Mac shows the session', async () => {
        const as = { 'X-Caller-Session': 'asker-1' }
        const ask = { ask: { text: 'Go?' } }
        const viaMcp = (item: number): Promise<unknown> => http('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'checklist_ask', arguments: { checklist: 'Release', item, text: 'Go?' } } }, as)
        shownOnMini = [{ id: 'asker-1', remote: { host: 'book', via: 'daemon', hostOwned: true } }]
        expect((await http('POST', '/v1/checklists/Release/items/1', ask, as)).status).toBe(200)
        await viaMcp(2)
        expect(now().items.map((item) => item.ask?.by)).toEqual(['asker-1', 'asker-1'])
        for (const [why, shown] of [['a session that Mac does not show is nobody it could answer', []], ['its own session under the same id did not ask', [{ id: 'asker-1' }]],
            ['another Mac\'s session under the same id did not ask', [{ id: 'asker-1', remote: { host: 'copy', via: 'daemon', hostOwned: true } }]]] as const) {
            shownOnMini = [...shown]
            expect((await http('POST', '/v1/checklists/Release/items/1', ask, as)).status).toBe(200)
            expect(now().items[0].ask, why).toMatchObject({ text: 'Go?' })
            expect(now().items[0].ask?.by, why).toBeUndefined()
        }
        shownOnMini = [{ id: 'asker-1', remote: { host: 'book', via: 'daemon', hostOwned: true } }]
        bookSaysWho = false
        await http('POST', '/v1/checklists/Release/items/1', ask, as)
        expect(now().items[0].ask?.by, 'a Mac that does not say which one it is').toBeUndefined()
    })

    test('ids and kinds are checked before a path is made of them; an answer that is no checklist is not shown', async () => {
        for (const [mac, id, edit] of [['m', '../bots', { kind: 'remove' }], ['m', list.id, { kind: 'item', itemId: '../x', done: true }], ['m', list.id, { kind: 'constructor' }], [1, list.id, { kind: 'remove' }]] as const) {
            expect(await shared.edit(mac, id, edit, undefined)).toEqual({ ok: false, message: 'Not a checklist.' })
        }
        expect(calls).toEqual([])
        for (const bad of [null, {}, { id: 'a', title: 'x' }, { id: '../a', title: 'x', items: [] }]) expect(readOwnerChecklist(bad)).toBeNull()
    })
})
