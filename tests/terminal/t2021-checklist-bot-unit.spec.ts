import { expect, test } from '@playwright/test'
import { ChecklistStore } from '../../src/main/ChecklistStore'
import { SessionRelations, localBotKey } from '../../src/main/SessionRelations'
import { answerGoesTo } from '../../src/shared/bots'

for (const mode of ['close', 'restart']) test('T2021 unfinished work follows the bot after ' + mode, () => {
    const data: Record<string, unknown> = {}
    const db = { get: (k: string) => data[k], set: (k: string, v: unknown) => { data[k] = v } }
    const store = new ChecklistStore(db)
    const relations = new SessionRelations(db, undefined, (id, name) => store.keepBotAssignments(id, name))
    relations.noteBotSession('old', localBotKey('release'), new Set(['old']))
    const { checklist: { id, items } } = store.create({ title: 'Release', client: 'test', items: ['Build', 'Check', 'Ship', 'Review'] })!
    for (const [i, item] of items.entries()) {
        store.setItemWork(id, item.id, {
            ...(i === 1 ? {} : { assignee: { kind: 'session' as const, id: i === 3 ? 'other' : 'old' } }),
            status: 'needs_you', ask: { text: 'Ready?', replies: [] }
        }, 'old')
    }
    store.updateItem(id, items[2].id, { done: true })
    if (mode === 'close') relations.forget('old')
    else relations.prune(new Set())
    relations.noteBotSession('new', localBotKey('release'), new Set(['new']))
    const [assigned, asked, done, other] = store.get(id)!.items
    expect(answerGoesTo(assigned)).toEqual({ kind: 'bot', name: 'release' })
    expect(answerGoesTo(asked)).toEqual(answerGoesTo(assigned))
    expect(asked.ask?.by).toBe('old')
    expect(done.assignee).toEqual({ kind: 'session', id: 'old' })
    expect(other.assignee).toEqual({ kind: 'session', id: 'other' })
})
