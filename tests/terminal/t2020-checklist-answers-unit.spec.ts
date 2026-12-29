import { expect, test } from '@playwright/test'
import { ChecklistStore } from '../../src/main/ChecklistStore'
import { readOwnerChecklist } from '../../src/main/SharedChecklists'
import { SharedWorkRows } from '../../src/main/sharedWorkRows'
import { checklistForAgent } from '../../src/renderer/src/utils/checklistForAgent'

function setup() {
    const data: Record<string, unknown> = {}
    const store = new ChecklistStore({ get: k => data[k], set: (k, v) => { data[k] = v } })
    const { checklist: { id, items } } = store.create({ title: 'Release', client: 'test', items: ['Build', 'Review'] })!
    for (const item of items) {
        store.setItemWork(id, item.id, {
            assignee: { kind: 'session', id: 'lead' },
            status: 'needs_you', ask: { text: 'Which date?', replies: ['Today', 'Tomorrow'] }
        }, 'lead')
    }
    const read = () => store.get(id)!.items
    return { store, id, items: read(), read }
}

test('T2020 Build and Review need separate decisions even with the same question', () => {
    const { store, id, items, read } = setup()
    expect(store.answerItem(id, items[0].id, 'Tomorrow', 'app')).toMatchObject({ ok: true })
    expect(read()[1].status).toBe('needs_you')
    expect(read()[1].answer).toBeUndefined()
    expect(store.answerItem(id, items[1].id, 'Today', 'app')).toMatchObject({ ok: true })
    expect(read().slice(0, 2).map(i => i.answer?.text)).toEqual(['Tomorrow', 'Today'])
})

test('T2020 identical item names and questions still take separate answers', () => {
    const { store, id, items: [first, second], read } = setup()
    store.updateItem(id, second.id, { text: first.text })
    expect(store.answerItem(id, first.id, 'Today', 'app')).toMatchObject({ ok: true })
    expect(read()[1].status).toBe('needs_you')
    expect(read()[1].answer).toBeUndefined()
    expect(store.answerItem(id, second.id, 'In session', 'app', Date.now(), second.ask!.id, false, true)).toMatchObject({ ok: true })
    store.noteAnswerWake(id, first.id, { status: 'failed', at: Date.now() })
    store.updateItem(id, first.id, { done: true })
    expect(read()[1]).toMatchObject({ status: 'working', answer: { recordedInSession: true } })
})

test('T2020 marking an answer given in the session never types or marks a replacement question', () => {
    const { store, id, items, read } = setup()
    store.updateItem(id, items[1].id, { text: items[0].text })
    const mark = (askId: string) => store.answerItem(id, items[0].id, 'In session', 'app', Date.now(), askId, false, true)
    expect(mark('old')).toMatchObject({ ok: false, code: 'ask_changed' })
    expect(mark(items[0].ask!.id!)).toMatchObject({ ok: true })
    const [first, second] = read()
    expect(first.answer?.recordedInSession).toBe(true)
    expect(first.answer?.wake).toBeUndefined()
    expect(second.status).toBe('needs_you')
    const copy = checklistForAgent(store.get(id)!)
    expect(copy).toContain('Marked answered in session')
    expect(copy).not.toContain('User answered:')
    expect(mark(items[0].ask!.id!)).toMatchObject({ ok: false })
    const reopen = (answerId: string) => store.reopenQuestion(id, first.id, answerId)
    expect(reopen('old')).toBe(false)
    expect(reopen(first.answer!.id!)).toBe(true)
    expect(read()[0]).toMatchObject({ status: 'needs_you', ask: items[0].ask })
    expect(read()[0].answer).toBeUndefined()
    expect(store.answerItem(id, first.id, 'Today', 'app')).toMatchObject({ ok: true })
    expect(reopen(first.answer!.id!)).toBe(false)
    expect(reopen(read()[0].answer!.id!)).toBe(false)
    expect(read()[0].answer?.text).toBe('Today')
})

test('T2020 a session mark stays distinct from a typed reply in both shared copies', () => {
    const { store, id, items: [first, second] } = setup()
    store.answerItem(id, first.id, 'In session', 'app', Date.now(), first.ask!.id, false, true)
    store.answerItem(id, second.id, 'In session', 'app')
    const owner = readOwnerChecklist(store.get(id))!
    expect(owner.items[0].answer?.recordedInSession).toBe(true)
    expect(owner.items[1].answer?.recordedInSession).toBeUndefined()
    expect(checklistForAgent(owner)).toContain('User answered: In session')
    const rows = new SharedWorkRows({
        crons: () => [], inbox: () => [], checklists: () => store.list(),
        names: () => ({ workspaces: new Map(), sessions: new Map() }),
        loops: () => ({ projects: [], sessions: [] }), loopRunning: () => false, homeDir: '', mask: text => text
    }).rows(1)
    expect(rows[1]).toMatchObject({ id: first.id, recordedInSession: true })
    expect(rows[2]).not.toHaveProperty('recordedInSession')
})
