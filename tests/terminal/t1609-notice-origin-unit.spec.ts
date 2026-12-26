import { test, expect } from '@playwright/test'
import { ApiInputLog, CLOCK_SKEW_MS } from '../../src/main/ApiInputLog'
import { NoticeDelivery } from '../../src/main/NoticeDelivery'
import { NoticeStore, noticeLine, viewNotice } from '../../src/main/NoticeStore'
import type { ConversationTurn } from '../../src/shared/conversation'

test('T1609 slow confirmation does not turn a Claude notice into a personal message', async () => {
    const data = new Map<string, unknown>()
    const store = new NoticeStore({ get: key => data.get(key), set: (key, value) => data.set(key, value) })
    const notice = store.create({ text: 'Use the queue', target: { all: true }, until: null, client: 'app' })!
    const inputs = new ApiInputLog(null)
    const start = Date.now() - CLOCK_SKEW_MS - 132
    let now = start
    const delivery = new NoticeDelivery({
        store,
        now: () => new Date(now),
        sessions: () => [{ id: 's', name: 'Agent', workspaceName: 'Work', agent: true }],
        attempt: async () => {
            now += CLOCK_SKEW_MS + 132
            return { status: 'sent' }
        },
        onTyped: (id, text, at) => inputs.note(id, text, { client: 'notice' }, at)
    })
    expect(await delivery.tick()).toBe(1)
    const prompt = (ms: number): ConversationTurn => ({
        role: 'user', ts: new Date(ms).toISOString(), parts: [{ kind: 'text', text: noticeLine(notice) }]
    })
    const turns = inputs.mark('s', [prompt(start - CLOCK_SKEW_MS - 1), prompt(start)], undefined, 'claude')
    expect(turns[0].via).toBeUndefined()
    expect(turns[1].via?.client).toBe('notice')
    expect(store.get(notice.id)?.sessions.s.sentAt).toBe(now)
})

test('T1609 a restart between two notices preserves an unconfirmed push even after an API read', async () => {
    const data = new Map<string, unknown>()
    const open = () => new NoticeStore({ get: key => structuredClone(data.get(key)), set: (key, value) => data.set(key, structuredClone(value)) })
    const store = open()
    const [one, two] = ['One', 'Two'].map(text => store.create({ text, target: { all: true }, until: null, client: 'app' })!)
    const sessions = () => [{ id: 's', name: 'Agent', workspaceName: 'Work', agent: true }]
    const writes: string[] = []
    let draft = false
    const pass = () => new NoticeDelivery({
        store: open(), sessions,
        attempt: async (_id, text) => {
            if (draft) return { status: 'waiting', reason: 'input_busy' }
            writes.push(text)
            if (text === noticeLine(one)) {
                draft = true
                return { status: 'left' }
            }
            return { status: 'sent' }
        }
    }).tick()
    expect(await pass()).toBe(1)
    open().noteRead([one.id], 's')
    expect(await pass()).toBe(0)
    expect(open().get(two.id)?.sessions.s.pending?.reason).toBe('input_busy')
    draft = false
    expect(await pass()).toBe(1)
    expect(await pass()).toBe(0)
    expect(writes).toEqual([noticeLine(one), noticeLine(two)])
    const saved = open().get(one.id)!
    expect(saved.sessions.s.sentAt).toBeUndefined()
    expect(saved.sessions.s.leftAt).toBeDefined()
    expect(viewNotice(saved, sessions(), { folder: () => undefined, session: () => undefined }).sessions[0])
        .toMatchObject({ state: 'left', readAt: saved.sessions.s.readAt })
})
