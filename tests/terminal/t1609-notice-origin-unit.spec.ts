import { test, expect } from '@playwright/test'
import { ApiInputLog, CLOCK_SKEW_MS } from '../../src/main/ApiInputLog'
import { parseClaudeTranscript } from '../../src/main/transcript/claudeTranscript'
import { NoticeDelivery } from '../../src/main/NoticeDelivery'
import { readRows } from '../../src/main/NoticeShare'
import { NoticeStore, noticeLine, noticeRowForMac, reachedSessions, viewNotice } from '../../src/main/NoticeStore'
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

test('T1609 a restart between two notices preserves a line left in the box even after an API read', async () => {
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

test('T1609 unknown submission survives a read and restart without retrying the notice or its release', async () => {
    const data = new Map<string, unknown>()
    const open = () => new NoticeStore({ get: key => structuredClone(data.get(key)), set: (key, value) => data.set(key, structuredClone(value)) })
    const notice = open().create({ text: 'Check once', target: { all: true }, until: null, client: 'app' })!
    const sessions = () => [{ id: 's', name: 'Agent', workspaceName: 'Work', agent: true }]
    const row = () => viewNotice(open().get(notice.id)!, sessions(), { folder: () => undefined, session: () => undefined }).sessions[0]
    const writes: string[] = []
    const pass = (at: number) => new NoticeDelivery({
        store: open(), sessions, now: () => new Date(at),
        attempt: async (_, text) => {
            writes.push(text)
            return { status: 'unknown' }
        }
    }).tick()
    expect(await pass(100)).toBe(1)
    open().noteRead([notice.id], 's', 110)
    open().noteSent(notice.id, 's', 120)
    expect(await pass(130)).toBe(0)
    expect(row()).toMatchObject({ state: 'unknown', at: 100, readAt: 110 })
    expect(row().sentAt).toBeUndefined()
    expect(open().get(notice.id)!.sessions.s).toMatchObject({ leftAt: 100, unconfirmed: true })
    open().release(notice.id, { to: ['s'] }, 140)
    expect(await pass(150)).toBe(1)
    open().noteReleaseWaiting(notice.id, 's', 'working', 160)
    expect(await pass(170)).toBe(0)
    expect(row().release).toEqual({ state: 'unknown', at: 150 })
    expect(writes).toEqual([noticeLine(notice), expect.stringContaining('[Notice released]')])
})

test('T1609 another Mac keeps an unconfirmed line distinct from a known draft and never records it as sent', () => {
    const draft = { name: 'Worker', workspaceName: 'Work', sessionId: 'draft', state: 'left', at: 100 } as const
    const unknown = { ...draft, sessionId: 's', state: 'unknown', release: { state: 'unknown', at: 150 } } as const
    // Old peers must still see the flag that prevents typing another copy.
    const wire = { ...unknown, state: 'left', unconfirmed: true, release: { state: 'left', at: 150, unconfirmed: true } }
    const rows = readRows({ sessions: [wire, draft] })
    expect(rows).toEqual([unknown, draft])
    expect(noticeRowForMac(unknown)).toEqual(wire)
    const store = new NoticeStore({ get: () => undefined, set: () => {} })
    const notice = store.create({ text: 'Check once', target: { all: true }, until: null, client: 'app', macs: 'all' })!
    store.noteDelivered(notice.id, 'mini', { name: 'Mini', version: notice.updatedAt, rows })
    store.forgetDelivered(notice.id, 'mini')
    const saved = store.get(notice.id)!
    expect(reachedSessions(saved)).toEqual(['s', 'draft'])
    const sessions = ['s', 'draft'].map(id => ({ id, name: id, workspaceName: 'Work', agent: true }))
    const view = viewNotice(saved, sessions, { folder: () => undefined, session: () => undefined })
    expect(view.sessions.map(row => [row.state, row.sentAt])).toEqual([['unknown', undefined], ['left', undefined]])
})

// Claude Code 2.1.358 broke the word "note" after 1,021 characters. A second paste has its own wrapper.
for (const size of [1117, 2000]) {
    test('T1609 Claude split notice stays attributed at ' + size + ' characters', () => {
        const wrap = (text: string) => '\n\n<pasted_content id="ab12">\n' + text + '\n</pasted_content id="ab12">\n'
        const first = '[Notice · until released] '.padEnd(1018, 'x') + ' no'
        const rest = 'te '.padEnd(size - first.length, 'y')
        const content = wrap(first) + (size === 1117 ? '\n' + rest : wrap(rest))
        const now = Date.now()
        const transcript = (words: string) => parseClaudeTranscript(JSON.stringify({
            type: 'user', timestamp: new Date(now).toISOString(), message: { role: 'user', content: words }
        }))
        const inputs = new ApiInputLog(null)
        inputs.note('s', first + rest, { client: 'notice' }, now)
        const mark = (words: string) => inputs.mark('s', transcript(words), undefined, 'claude')[0]
        expect(mark(content).via?.client).toBe('notice')
        expect(mark(content + '!').via).toBeUndefined()
        expect(mark(wrap(first + '\n\n' + rest)).via).toBeUndefined()
    })
}
