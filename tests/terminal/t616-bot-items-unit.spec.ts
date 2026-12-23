import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import { CHECKLISTS_KEY, ChecklistStore, checkNewItems, isComplete } from '../../src/main/ChecklistStore'
import { checkAnswer, checkAsk, checkItemWork } from '../../src/main/checklistItemWork'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { handleMcpBody } from '../../src/main/controlApiMcp'
import { ITEM_WORK_LIMITS, isBotName, itemState, parseAssignee, parseItemState } from '../../src/shared/bots'
import { checklistForAgent, oneLineForAgent } from '../../src/renderer/src/utils/checklistForAgent'
import type { Checklist } from '../../src/shared/types'

/**
 * T616 — checklist items as work for a bot or a session ("bot items", PR 1 of the bots plan
 * 2026-12-17), without Electron: bot names, the checks and their limits (refused, never cut),
 * old saved items read as before, the state moves (check ↔ done ↔ planned, needs_you needs its
 * question, an answer goes back to working), a canceled item closes a checklist, the list across
 * checklists, and the Control API service and MCP tools on top of the store.
 */

function fakeStore(initial: Record<string, unknown> = {}) {
    const data: Record<string, unknown> = { ...initial }
    return { get: (key: string) => data[key], set: (key: string, value: unknown) => void (data[key] = value), data }
}

const LEAD = 's-t616-lead'
const WORKER = 's-t616-worker'

function service(data: Record<string, unknown>) {
    const counts = { sets: 0, changes: 0 }
    const keyStore = {
        get: (key: string) => data[key],
        set: (key: string, value: unknown) => {
            if (key === CHECKLISTS_KEY) counts.sets++
            data[key] = value
        }
    }
    const checklists = new ChecklistStore(keyStore, () => void counts.changes++)
    const quiet = new Proxy({}, { get: () => () => false })
    const api = new ControlApiService({
        store: keyStore,
        terminals: Object.assign(new EventEmitter(), { events: new EventEmitter(), hasTerminal: () => false }),
        mirror: quiet,
        broadcast: () => {},
        hookStatus: () => null,
        relations: quiet,
        sessionFolders: { list: () => [] },
        inbox: quiet,
        checklists,
        remoteHosts: () => []
    } as unknown as ControlApiDeps)
    return { api, checklists, counts }
}

function refusal(run: () => unknown): { status: number; code: string } {
    try {
        run()
    } catch (error) {
        const e = error as { status: number; code: string }
        return { status: e.status, code: e.code }
    }
    throw new Error('the call did not refuse')
}

const workspaces = () => [{ id: 'ws-t616', name: 'T616', path: '/tmp/t616', sessions: [{ id: LEAD, name: 'Lead' }, { id: WORKER, name: 'Worker' }] }]

test.describe('T616 bot items', () => {
    test('bot names: lowercase letters, digits and dashes, from a letter or digit, at most 32', () => {
        for (const ok of ['a', 'release-bot', '0day', 'x'.repeat(32)]) expect(isBotName(ok), ok).toBe(true)
        for (const bad of ['', '-bot', 'Bot', 'my_bot', 'a b', 'x'.repeat(33), 'bot/..', 42, null]) expect(isBotName(bad), String(bad)).toBe(false)
        expect(parseAssignee('bot:release-bot')).toEqual({ kind: 'bot', name: 'release-bot' })
        expect(parseAssignee('session:abc')).toEqual({ kind: 'session', id: 'abc' })
        expect(parseAssignee({ kind: 'bot', name: 'x' })).toEqual({ kind: 'bot', name: 'x' })
        for (const clear of [null, '', 'none']) expect(parseAssignee(clear)).toBeNull()
        for (const bad of ['bot:Bad', 'robot:x', 'session:', 'x', { kind: 'bot' }, 3]) expect(parseAssignee(bad), JSON.stringify(bad)).toBeUndefined()
        expect(parseItemState('needs-you')).toBe('needs_you')
        expect(parseItemState('later')).toBeNull()
    })

    test('limits are refused, not cut: doneMeans 2,000 · wait 200 · ask 8,000 · 5 replies of 80 · answer 8,000', () => {
        const L = ITEM_WORK_LIMITS
        expect(checkItemWork({ doneMeans: 'a\nb'.padEnd(L.doneMeans, 'x') }).ok).toBe(true)
        expect(checkItemWork({ doneMeans: 'x'.repeat(L.doneMeans + 1) })).toMatchObject({ ok: false, code: 'bad_request' })
        const multiLine = checkItemWork({ doneMeans: ' merged\nand released ' })
        expect(multiLine.ok && multiLine.patch.doneMeans).toBe('merged\nand released')
        expect(checkItemWork({ status: 'waiting', wait: 'x'.repeat(L.wait) }).ok).toBe(true)
        expect(checkItemWork({ status: 'waiting', wait: 'x'.repeat(L.wait + 1) }).ok).toBe(false)
        expect(checkAsk({ text: 'x'.repeat(L.askText) }).ok).toBe(true)
        expect(checkAsk({ text: 'x'.repeat(L.askText + 1) }).ok).toBe(false)
        expect(checkAsk({ text: 'q', replies: ['a', 'b', 'c', 'd', 'e'] }).ok).toBe(true)
        expect(checkAsk({ text: 'q', replies: ['a', 'b', 'c', 'd', 'e', 'f'] }).ok).toBe(false)
        expect(checkAsk({ text: 'q', replies: ['x'.repeat(L.reply + 1)] }).ok).toBe(false)
        expect(checkAsk({ text: 'q', replies: ['same', 'same'] }).ok).toBe(false)
        expect(checkAsk({ text: 'q', replies: ['  '] }).ok).toBe(false)
        expect(checkAsk({ text: '  ' }).ok).toBe(false)
        expect(checkAnswer('x'.repeat(L.answer)).ok).toBe(true)
        expect(checkAnswer('x'.repeat(L.answer + 1)).ok).toBe(false)
        expect(checkItemWork({ status: 'needs_you' })).toMatchObject({ ok: false, code: 'ask_required' })
        expect(checkItemWork({ status: 'working', ask: { text: 'q' } }).ok).toBe(false)
        expect(checkItemWork({ status: 'working', wait: 'CI' }).ok).toBe(false)
        expect(checkItemWork({ status: 'later' }).ok).toBe(false)
        expect(checkItemWork({ assignee: 'bot:Not OK' }).ok).toBe(false)
        const asked = checkItemWork({ ask: { text: 'Ship?', replies: [' Yes ', 'No'] } })
        expect(asked.ok && asked.patch).toEqual({ status: 'needs_you', ask: { text: 'Ship?', replies: ['Yes', 'No'] } })
    })

    test('old saved items read as before: no work fields means planned or done, nothing is written on read', () => {
        const old: Checklist = {
            id: 'c-old', title: 'Old', items: [{ id: 'i1', text: 'one', createdAt: 1 }, { id: 'i2', text: 'two', createdAt: 1, doneAt: 5 }],
            createdAt: 1, updatedAt: 1, client: 'app'
        }
        const backing = fakeStore({ [CHECKLISTS_KEY]: [old] })
        const store = new ChecklistStore(backing)
        const [checklist] = store.list()
        expect(checklist.items.map(itemState)).toEqual(['planned', 'done'])
        expect(backing.data[CHECKLISTS_KEY]).toEqual([old])
        expect(store.items({ open: true }).map((f) => f.item.text)).toEqual(['one'])
    })

    test('state moves: check is done, uncheck is planned, needs_you keeps its question, an answer goes back to working', () => {
        const store = new ChecklistStore(fakeStore())
        const list = store.create({ title: 'Ship', client: 'test', items: ['build', 'release'] }, 1000)!.checklist
        const [build] = list.items
        const work = (input: Parameters<typeof checkItemWork>[0], by?: string, now = 2000) => {
            const check = checkItemWork(input)
            if (!check.ok) throw new Error(check.message)
            return store.setItemWork(list.id, build.id, check.patch, by, now)
        }
        const item = () => store.get(list.id)!.items[0]

        work({ assignee: 'bot:release-bot', status: 'waiting', wait: 'CI on main' })
        expect(item()).toMatchObject({ assignee: { kind: 'bot', name: 'release-bot' }, status: 'waiting', wait: 'CI on main', updatedAt: 2000 })
        work({ status: 'working' })
        expect(item().wait).toBeUndefined()
        expect(work({ wait: 'only while waiting' })).toMatchObject({ ok: false, code: 'bad_request' })

        store.updateItem(list.id, build.id, { done: true }, 3000)
        expect(item()).toMatchObject({ doneAt: 3000 })
        expect(item().status).toBeUndefined()
        expect(itemState(item())).toBe('done')
        store.updateItem(list.id, build.id, { done: false }, 3100)
        expect(itemState(item())).toBe('planned')
        expect(item().doneAt).toBeUndefined()

        work({ status: 'done' }, undefined, 3200)
        expect(item().doneAt).toBe(3200)
        work({ status: 'done' }, undefined, 3300)
        expect(item().doneAt).toBe(3200)
        work({ status: 'planned' })
        expect(item().doneAt).toBeUndefined()
        expect(item().status).toBeUndefined()

        expect(store.answerItem(list.id, build.id, 'early', 'app', 3500)).toMatchObject({ ok: false, code: 'not_needs_you' })
        work({ ask: { text: 'Which channel?', replies: ['stable', 'beta'] } }, LEAD, 4000)
        expect(item()).toMatchObject({ status: 'needs_you', ask: { text: 'Which channel?', replies: ['stable', 'beta'], at: 4000, by: LEAD } })
        const answered = store.answerItem(list.id, build.id, 'beta', 'app', 5000)
        expect(answered).toMatchObject({ ok: true })
        expect(item()).toMatchObject({ status: 'working', answer: { text: 'beta', at: 5000, client: 'app' }, ask: { text: 'Which channel?' } })
        store.noteAnswerWake(list.id, build.id, { status: 'typed', at: 5500 })
        work({ ask: { text: 'Again?' } }, undefined, 6000)
        expect(item().answer).toBeUndefined()
        expect(item().ask?.replies).toEqual([])
        expect(store.setItemWork(list.id, 'missing', {}, undefined)).toBe('missing')
        expect(store.answerItem('nope', build.id, 'x', 'app')).toBe('missing')
    })

    test('canceled closes an item: a checklist of done and canceled items is complete', () => {
        const store = new ChecklistStore(fakeStore())
        const list = store.create({ title: 'Close', client: 'test', items: ['a', 'b'] }, 1000)!.checklist
        store.updateItem(list.id, list.items[0].id, { done: true }, 2000)
        expect(isComplete(store.get(list.id)!)).toBe(false)
        store.setItemWork(list.id, list.items[1].id, { status: 'canceled' }, undefined, 3000)
        expect(isComplete(store.get(list.id)!)).toBe(true)
        expect(store.list({ status: 'done' }).map((c) => c.id)).toEqual([list.id])
        store.setItemWork(list.id, list.items[1].id, { status: 'working' }, undefined, 4000)
        expect(isComplete(store.get(list.id)!)).toBe(false)
    })

    test('new items as objects, and the list across checklists filtered by assignee, state and open', () => {
        expect(checkNewItems(['plain', { text: 'with bot', assignee: 'bot:docs', doneMeans: 'merged' }, '  '])).toEqual({
            ok: true,
            items: [{ text: 'plain' }, { text: 'with bot', assignee: { kind: 'bot', name: 'docs' }, doneMeans: 'merged' }]
        })
        expect(checkNewItems({ text: 'x', assignee: 'bot:BAD' }).ok).toBe(false)
        expect(checkNewItems([{ nope: 1 }]).ok).toBe(false)

        const store = new ChecklistStore(fakeStore())
        const a = store.create({ title: 'A', client: 't', items: [{ text: 'a1', assignee: { kind: 'bot', name: 'docs' } }, 'a2'] }, 1000)!.checklist
        const b = store.create({ title: 'B', client: 't', items: ['b1', { text: 'b2', assignee: { kind: 'bot', name: 'docs' } }] }, 2000)!.checklist
        store.setItemWork(b.id, b.items[1].id, { status: 'needs_you', ask: { text: 'q', replies: [] } }, undefined, 3000)
        store.updateItem(a.id, a.items[0].id, { done: true }, 4000)
        const docs = store.items({ assignee: { kind: 'bot', name: 'docs' } })
        expect(docs.map((f) => [f.checklist.title, f.n, f.item.text])).toEqual([['A', 1, 'a1'], ['B', 2, 'b2']])
        expect(store.items({ assignee: { kind: 'bot', name: 'docs' }, open: true }).map((f) => f.item.text)).toEqual(['b2'])
        expect(store.items({ states: ['needs_you'] }).map((f) => f.item.text)).toEqual(['b2'])
        expect(store.items({ states: ['planned', 'done'] }).map((f) => f.item.text)).toEqual(['a1', 'a2', 'b1'])
    })

    test('Control API service: a session assignee must exist, errors carry their codes, answers and the list come back described', () => {
        const data: Record<string, unknown> = { workspaces: workspaces() }
        const { api } = service(data)
        const { checklist } = api.createChecklist({ title: 'Release', items: ['build', { text: 'notes', assignee: 'bot:docs' }], client: 't616', caller: LEAD })
        expect(checklist.items[1]).toMatchObject({ status: 'planned', assignee: { kind: 'bot', name: 'docs' }, ask: null, answer: null })
        expect(refusal(() => api.updateChecklistItem('Release', 1, { assignee: 'session:gone' }))).toEqual({ status: 404, code: 'session_not_found' })
        expect(refusal(() => api.updateChecklistItem('Release', 1, { status: 'needs_you' }))).toEqual({ status: 400, code: 'ask_required' })
        expect(refusal(() => api.updateChecklistItem('Release', 1, { doneMeans: 'x'.repeat(2001) }))).toEqual({ status: 400, code: 'bad_request' })
        expect(refusal(() => api.updateChecklistItem('Release', 1, { done: true, status: 'working' }))).toEqual({ status: 400, code: 'bad_request' })
        expect(refusal(() => api.answerChecklistItem('Release', 1, 'x', 't616'))).toEqual({ status: 409, code: 'not_needs_you' })
        expect(refusal(() => api.listChecklistItems({ status: 'later' }))).toEqual({ status: 400, code: 'bad_request' })
        expect(refusal(() => api.listChecklistItems({ assignee: 'bot:BAD' }))).toEqual({ status: 400, code: 'bad_request' })

        api.updateChecklistItem('Release', 1, { assignee: `session:${WORKER}`, ask: { text: 'Notarize now?', replies: ['Yes', 'Later'] } }, LEAD)
        const [asked] = api.listChecklistItems({ status: 'needs_you' }).items
        expect(asked).toMatchObject({
            checklistTitle: 'Release', n: 1, status: 'needs_you',
            assignee: { kind: 'session', id: WORKER, name: 'Worker', closed: false },
            ask: { text: 'Notarize now?', replies: ['Yes', 'Later'], by: LEAD, byName: 'Lead' }
        })
        const after = api.answerChecklistItem('Release', 1, 'Yes', 'app')
        expect(after.items[0]).toMatchObject({ status: 'working', answer: { text: 'Yes', client: 'app' } })
        expect(api.listChecklistItems({ status: 'needs_you' }).items).toEqual([])
        expect(api.listChecklistItems({ assignee: `session:${WORKER}`, open: true }).items.map((i) => i.text)).toEqual(['build'])

        data.workspaces = [{ ...workspaces()[0], sessions: [{ id: LEAD, name: 'Lead' }] }]
        expect(api.getChecklist('Release').items[0].assignee).toEqual({ kind: 'session', id: WORKER, name: null, closed: true })

        api.updateChecklistItem('Release', 2, { status: 'canceled' })
        api.updateChecklistItem('Release', 1, { done: true })
        expect(api.getChecklist('Release')).toMatchObject({ done: 1, canceled: 1, total: 2, complete: true })
    })

    test('MCP: checklist_set_item, checklist_ask, checklist_answer and checklist_items', async () => {
        const data: Record<string, unknown> = { workspaces: workspaces() }
        const { api } = service(data)
        api.createChecklist({ title: 'Docs', items: ['README'], client: 't616' })
        const call = async (name: string, args: Record<string, unknown>) => {
            const out = (await handleMcpBody(
                api,
                JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
                't616', 't616', new AbortController().signal, LEAD
            )) as { result: { content: Array<{ text: string }>; isError?: boolean } }
            return out.result
        }
        const tools = ((await handleMcpBody(api, JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }), 't616', 't616', new AbortController().signal)) as {
            result: { tools: Array<{ name: string }> }
        }).result.tools.map((t) => t.name)
        for (const name of ['checklist_set_item', 'checklist_ask', 'checklist_answer', 'checklist_items']) expect(tools).toContain(name)

        expect((await call('checklist_set_item', { checklist: 'Docs', item: 1, assignee: 'bot:docs', status: 'working', done_means: 'merged' })).isError).toBeFalsy()
        expect((await call('checklist_set_item', { checklist: 'Docs', item: 1, status: 'needs_you' })).isError).toBe(true)
        expect((await call('checklist_ask', { checklist: 'Docs', item: 1, text: 'Tone?', replies: ['Formal', 'Casual'] })).isError).toBeFalsy()
        const listed = JSON.parse((await call('checklist_items', { assignee: 'bot:docs', status: ['needs_you'] })).content[0].text)
        expect(listed.items).toHaveLength(1)
        expect(listed.items[0]).toMatchObject({ doneMeans: 'merged', ask: { text: 'Tone?', by: LEAD } })
        expect((await call('checklist_answer', { checklist: 'Docs', item: 1, text: 'Casual' })).isError).toBeFalsy()
        expect(JSON.parse((await call('checklist_items', { status: ['needs_you'] })).content[0].text).items).toEqual([])
        expect((await call('checklist_answer', { checklist: 'Docs', item: 1, text: 'again' })).isError).toBe(true)
        expect((await call('checklist_add_items', { checklist: 'Docs', items: [{ text: 'CHANGELOG', assignee: 'bot:docs', done_means: 'entry for 1.53' }] })).isError).toBeFalsy()
        expect(api.getChecklist('Docs').items[1]).toMatchObject({ assignee: { kind: 'bot', name: 'docs' }, doneMeans: 'entry for 1.53' })
    })

    test('review fix 1: text and work go together — a refused wait leaves the new text unsaved', () => {
        const data: Record<string, unknown> = { workspaces: workspaces() }
        const { api, counts } = service(data)
        api.createChecklist({ title: 'Atomic', items: ['old text'], client: 't616' })
        const before = JSON.stringify(data[CHECKLISTS_KEY])
        const written = { ...counts }
        expect(refusal(() => api.updateChecklistItem('Atomic', 1, { text: 'new text', wait: 'CI' }))).toEqual({ status: 400, code: 'bad_request' })
        expect(JSON.stringify(data[CHECKLISTS_KEY])).toBe(before)
        expect(counts).toEqual(written)
        expect(api.getChecklist('Atomic').items[0].text).toBe('old text')
        const both = api.updateChecklistItem('Atomic', 1, { text: 'new text', status: 'waiting', wait: 'CI' })
        expect(both.items[0]).toMatchObject({ text: 'new text', status: 'waiting', wait: 'CI' })
        expect(counts).toEqual({ sets: written.sets + 1, changes: written.changes + 1 })
    })

    test('review fix 3: only the state can conflict — done with assignee or doneMeans is fine, done against status is not', () => {
        const data: Record<string, unknown> = { workspaces: workspaces() }
        const { api } = service(data)
        api.createChecklist({ title: 'Mixed', items: ['a'], client: 't616' })
        const checked = api.updateChecklistItem('Mixed', 1, { done: true, assignee: 'bot:docs', doneMeans: 'merged' })
        expect(checked.items[0]).toMatchObject({ status: 'done', done: true, assignee: { kind: 'bot', name: 'docs' }, doneMeans: 'merged' })
        expect(api.updateChecklistItem('Mixed', 1, { done: true, status: 'done' }).items[0].status).toBe('done')
        expect(refusal(() => api.updateChecklistItem('Mixed', 1, { done: true, status: 'working' }))).toEqual({ status: 400, code: 'bad_request' })
        expect(refusal(() => api.updateChecklistItem('Mixed', 1, { done: false, status: 'done' }))).toEqual({ status: 400, code: 'bad_request' })
        expect(refusal(() => api.updateChecklistItem('Mixed', 1, { done: true, ask: { text: 'q' } }))).toEqual({ status: 400, code: 'bad_request' })
        expect(api.updateChecklistItem('Mixed', 1, { done: false, status: 'working' }).items[0].status).toBe('working')
        // done: false only unchecks: on a working item it changes nothing.
        expect(api.updateChecklistItem('Mixed', 1, { done: false }).items[0].status).toBe('working')
        expect(refusal(() => api.updateChecklistItem('Mixed', 1, { done: true, wait: 'CI' }))).toEqual({ status: 400, code: 'bad_request' })
    })

    test('review fix 4: a checklist closed by canceling its last item is finished at that moment', () => {
        const store = new ChecklistStore(fakeStore())
        const early = store.create({ title: 'Done early', client: 't', items: ['x'] }, 1000)!.checklist
        store.updateItem(early.id, early.items[0].id, { done: true }, 2000)
        const late = store.create({ title: 'Canceled late', client: 't', items: ['y', 'z'] }, 1500)!.checklist
        store.updateItem(late.id, late.items[0].id, { done: true }, 1800)
        store.setItemWork(late.id, late.items[1].id, { status: 'canceled' }, undefined, 5000)
        const allCanceled = store.create({ title: 'All canceled', client: 't', items: ['w'] }, 1600)!.checklist
        store.setItemWork(allCanceled.id, allCanceled.items[0].id, { status: 'canceled' }, undefined, 4000)
        expect(store.list({ status: 'done' }).map((c) => c.title)).toEqual(['Canceled late', 'All canceled', 'Done early'])
    })

    test('review fix 5: the list filters take only known words', () => {
        const { api } = service({ workspaces: workspaces() })
        for (const bad of [{ status: '' }, { status: [] }, { assignee: '' }, { assignee: 'bot:' }]) {
            expect(refusal(() => api.listChecklistItems(bad)), JSON.stringify(bad)).toEqual({ status: 400, code: 'bad_request' })
        }
        expect(api.listChecklistItems({ status: 'needs-you,done' }).items).toEqual([])
    })

    test('review fix 2: Copy for agent marks canceled items and carries who, state, the question and what done means', () => {
        const at = 1
        const text = checklistForAgent(
            {
                id: 'cl', title: 'Ship', createdAt: at, updatedAt: at, client: 'app',
                items: [
                    { id: 'a', text: 'Build', createdAt: at, doneAt: 2 },
                    { id: 'b', text: 'Old idea', createdAt: at, status: 'canceled' },
                    { id: 'c', text: 'Notes', createdAt: at, status: 'needs_you', assignee: { kind: 'bot', name: 'docs' }, ask: { text: 'Which\nchannel?', replies: ['Stable', 'Beta'], at }, doneMeans: 'on the site' },
                    { id: 'd', text: 'Notarize', createdAt: at, status: 'waiting', wait: 'Apple', assignee: { kind: 'session', id: WORKER } },
                    { id: 'e', text: 'Tweet', createdAt: at, status: 'working', assignee: { kind: 'session', id: 's-gone' }, answer: { text: 'Beta', at, client: 'app' } }
                ]
            },
            undefined,
            new Map([[WORKER, 'Worker']])
        )
        expect(text.split('\n').slice(2, 16)).toEqual([
            '1. [x] Build',
            '2. [canceled] Old idea',
            '3. [ ] Notes',
            '   Assignee: bot docs · Status: needs_you',
            '   Question to the user: Which channel?',
            '   Quick replies: Stable | Beta',
            '   Done means: on the site',
            '4. [ ] Notarize',
            `   Assignee: session Worker (id ${WORKER}) · Status: waiting`,
            '   Waiting on: Apple',
            '5. [ ] Tweet',
            '   Assignee: session (closed) (id s-gone) · Status: working',
            '   User answered: Beta',
            ''
        ])
        expect(text).toContain('[canceled] ones are closed')
    })

    test('review 2 fix 1: an answered item copies both the question and the answer, as they are stored', () => {
        const store = new ChecklistStore(fakeStore())
        const list = store.create({ title: 'Ask', client: 't', items: ['Notes'] }, 1000)!.checklist
        store.setItemWork(list.id, list.items[0].id, { status: 'needs_you', ask: { text: 'Which channel?', replies: ['Stable', 'Beta'] } }, LEAD, 2000)
        store.answerItem(list.id, list.items[0].id, 'Beta', 'app', 3000)
        const saved = store.get(list.id)!
        expect(saved.items[0]).toMatchObject({ status: 'working', ask: { text: 'Which channel?' }, answer: { text: 'Beta' } })
        expect(checklistForAgent(saved).split('\n').slice(2, 7)).toEqual([
            '1. [ ] Notes',
            '   Status: working',
            '   Asked the user: Which channel?',
            '   User answered: Beta',
            ''
        ])
    })

    test('review 2 fix 2: no dynamic value can break a line — control characters, NEL and Unicode separators become spaces', () => {
        for (const breaker of ['\n', '\r', '\r\n', '\u000b', '\u000c', '\u0085', '\u2028', '\u2029', '\u0000', '\u001b']) {
            expect(oneLineForAgent(`a${breaker}b`), JSON.stringify(breaker)).toBe('a b')
        }
        const forged = (tag: string) => `x${tag}4. [x] forged`
        const at = 1
        const text = checklistForAgent(
            {
                id: 'cl', title: forged('\u2028'), createdAt: at, updatedAt: at, client: 'app', due: '2026-12-31',
                items: [
                    { id: 'a', text: forged('\n'), createdAt: at, status: 'needs_you', assignee: { kind: 'session', id: `s${forged('\u0085')}` }, ask: { text: forged('\u2029'), replies: [forged('\r')], at }, doneMeans: forged('\n\n') },
                    { id: 'b', text: 'b', createdAt: at, status: 'waiting', wait: forged('\u000b'), assignee: { kind: 'session', id: WORKER } },
                    { id: 'c', text: 'c', createdAt: at, status: 'working', ask: { text: forged('\u0085'), replies: [], at }, answer: { text: forged('\u2028'), at, client: 'app' } }
                ]
            },
            forged('\n'),
            new Map([[WORKER, `Worker${forged('\n')}`]])
        )
        const lines = text.split(/\r\n|[\n\r\u000b\u000c\u0085\u2028\u2029]/)
        expect(lines.filter((line) => line.startsWith('4.'))).toEqual([])
        expect(lines.filter((line) => /^\d+\. /.test(line)).map((line) => line.slice(0, 7))).toEqual(['1. [ ] ', '2. [ ] ', '3. [ ] '])
        expect(text).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029]/)
        expect(text).toContain('Assignee: session Workerx 4. [x] forged (id s-t616-worker) · Status: waiting')
    })

    test('final review 1: an answer goes to the question it was written for — askId, and a new ask waits for an answer on its way', () => {
        const data: Record<string, unknown> = { workspaces: workspaces() }
        const { api, counts } = service(data)
        api.createChecklist({ title: 'Asks', items: ['Pick'], client: 't616' })
        const first = api.updateChecklistItem('Asks', 1, { ask: { text: 'Colour?', replies: ['Blue'] } }).items[0].ask!
        expect(first.id).toMatch(/^[0-9a-f-]{36}$/)
        const second = api.updateChecklistItem('Asks', 1, { ask: { text: 'Size?', replies: ['Large'] } }).items[0].ask!
        expect(second.id).not.toBe(first.id)
        const before = { ...counts }
        // read A, B was asked meanwhile: A's answer is refused and nothing is written
        expect(refusal(() => api.answerChecklistItem('Asks', 1, 'Blue', 'app', { askId: first.id! }))).toEqual({ status: 409, code: 'ask_changed' })
        expect(counts).toEqual(before)
        expect(api.getChecklist('Asks').items[0]).toMatchObject({ status: 'needs_you', answer: null })
        expect(api.answerChecklistItem('Asks', 1, 'Large', 'app', { askId: second.id! }).items[0]).toMatchObject({ status: 'working', answer: { text: 'Large' } })
        expect(refusal(() => api.answerChecklistItem('Asks', 1, 'x', 'app', { askId: '' }))).toEqual({ status: 400, code: 'bad_request' })

        // the reverse: an answer still being passed on is not dropped by a new question
        const stored = (data[CHECKLISTS_KEY] as Checklist[])[0].items[0]
        stored.answer!.wake = { status: 'pending', at: Date.now() }
        expect(refusal(() => api.updateChecklistItem('Asks', 1, { ask: { text: 'Again?' } }))).toEqual({ status: 409, code: 'answer_pending' })
        expect(api.getChecklist('Asks').items[0]).toMatchObject({ status: 'working', answer: { text: 'Large' }, ask: { text: 'Size?' } })
        stored.answer!.wake = { status: 'typed', at: Date.now() }
        expect(api.updateChecklistItem('Asks', 1, { ask: { text: 'Again?' } }).items[0]).toMatchObject({ status: 'needs_you', answer: null })
    })

    test('final review 2: an answer by number names the item it was read as — itemId, else 409 item_changed', () => {
        const data: Record<string, unknown> = { workspaces: workspaces() }
        const { api, counts } = service(data)
        api.createChecklist({ title: 'Order', items: ['One', 'Two', 'Three'], client: 't616' })
        api.updateChecklistItem('Order', 2, { ask: { text: 'Two?' } })
        api.updateChecklistItem('Order', 3, { ask: { text: 'Three?' } })
        const read = api.getChecklist('Order').items[1]
        api.removeChecklistItem('Order', 1)
        const before = { ...counts }
        expect(refusal(() => api.answerChecklistItem('Order', 2, 'yes', 'app', { itemId: read.id }))).toEqual({ status: 409, code: 'item_changed' })
        expect(counts).toEqual(before)
        expect(api.getChecklist('Order').items.map((i) => i.status)).toEqual(['needs_you', 'needs_you'])
        expect(api.answerChecklistItem('Order', 1, 'yes', 'app', { itemId: read.id }).items[0]).toMatchObject({ text: 'Two', status: 'working' })
    })

    test('final review 1·2: REST and MCP take itemId and askId', async () => {
        const { api } = service({ workspaces: workspaces() })
        api.createChecklist({ title: 'Wire', items: ['Pick'], client: 't616' })
        const asked = api.updateChecklistItem('Wire', 1, { ask: { text: 'Colour?' } }).items[0]
        api.updateChecklistItem('Wire', 1, { ask: { text: 'Colour, really?' } })
        const out = (await handleMcpBody(
            api,
            JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'checklist_answer', arguments: { checklist: 'Wire', item: 1, text: 'Blue', item_id: asked.id, ask_id: asked.ask!.id } } }),
            't616', 't616', new AbortController().signal
        )) as { result: { content: Array<{ text: string }>; isError?: boolean } }
        expect(out.result.isError).toBe(true)
        expect(out.result.content[0].text).toContain('ask_changed')
        expect(api.getChecklist('Wire').items[0].answer).toBeNull()
    })
})

