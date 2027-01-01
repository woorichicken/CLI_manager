import { test, expect } from '@playwright/test'
import { botItemSections, botItemsOf, parseRemoteBotItems, BOT_ITEMS_DONE_SHOWN, REMOTE_BOT_ITEMS_MAX, type BotItemView } from '../../src/shared/botItems'
import { RemoteBots } from '../../src/main/RemoteBots'
import type { HostSessionsHost } from '../../src/main/HostSessions'
import { RemoteApiError } from '../../src/main/RemoteControlApi'
import type { Checklist } from '../../src/shared/types'

/**
 * T740 — a bot's items list in the sidebar (decision 0027, 2026-12-20), Electron-less: the three parts (needs you, up
 * next, recently done) from this Mac's checklists and from another Mac's `GET /v1/checklist-items` answer checked again
 * here, and RemoteBots reading that list and sending an answer there (a lost answer is «outcome unknown»).
 */

const june: HostSessionsHost = { target: 'macmini-june', hostId: 'h-june', name: 'Mac mini june' }
const json = (status: number, body: unknown): { status: number; body: Buffer } => ({ status, body: Buffer.from(JSON.stringify(body)) })

function view(partial: Partial<BotItemView> & Pick<BotItemView, 'itemId' | 'state'>): BotItemView {
    return { checklistId: 'c1', checklistTitle: 'List', n: 1, text: partial.itemId, wait: null, ask: null, answer: null, closedAt: null, ...partial }
}

test.describe('T740 bot items list (unit)', () => {
    test('needs you asked longest ago first; up next working · waiting · planned; the last few done newest first', () => {
        const items = [
            view({ itemId: 'p1', state: 'planned' }),
            view({ itemId: 'q-late', state: 'needs_you', ask: { id: 'a2', text: 'late?', replies: [], at: 300 } }),
            view({ itemId: 'w1', state: 'waiting', wait: 'CI' }),
            view({ itemId: 'k1', state: 'working' }),
            view({ itemId: 'q-early', state: 'needs_you', ask: { id: 'a1', text: 'early?', replies: ['Yes'], at: 100 } }),
            view({ itemId: 'd1', state: 'done', closedAt: 10 }),
            view({ itemId: 'd2', state: 'done', closedAt: 40 }),
            view({ itemId: 'x1', state: 'canceled', closedAt: 30 }),
            view({ itemId: 'd3', state: 'done', closedAt: 20 }),
            view({ itemId: 'p2', state: 'planned' })
        ]
        const parts = botItemSections(items)
        expect(parts.needsYou.map((i) => i.itemId)).toEqual(['q-early', 'q-late'])
        expect(parts.upNext.map((i) => i.itemId)).toEqual(['k1', 'w1', 'p1', 'p2'])
        expect(parts.done.map((i) => i.itemId)).toEqual(['d2', 'x1', 'd3'])
        expect(parts.done).toHaveLength(BOT_ITEMS_DONE_SHOWN)
        expect(parts.doneMore).toBe(1)
        expect(botItemSections([])).toEqual({ needsYou: [], upNext: [], done: [], doneMore: 0 })
    })

    test('this Mac: only the bot\'s items, numbered by their place in the checklist, done and canceled with when', () => {
        const checklists: Checklist[] = [{
            id: 'c1', title: 'Launch', items: [
                { id: 'i1', text: 'plain', createdAt: 1 },
                { id: 'i2', text: 'ask', createdAt: 1, assignee: { kind: 'bot', name: 'scout' }, status: 'needs_you', ask: { id: 'q1', text: 'Which?', replies: ['A', 'B'], at: 50 } },
                { id: 'i3', text: 'other bot', createdAt: 1, assignee: { kind: 'bot', name: 'keeper' } },
                { id: 'i4', text: 'done', createdAt: 1, assignee: { kind: 'bot', name: 'scout' }, doneAt: 70 },
                { id: 'i5', text: 'dropped', createdAt: 1, assignee: { kind: 'bot', name: 'scout' }, status: 'canceled', updatedAt: 80 },
                { id: 'i6', text: 'session', createdAt: 1, assignee: { kind: 'session', id: 'scout' } }
            ], createdAt: 1, updatedAt: 1, client: 'app'
        } as Checklist]
        const items = botItemsOf(checklists, 'scout')
        expect(items.map((i) => [i.itemId, i.n, i.state, i.closedAt])).toEqual([['i2', 2, 'needs_you', null], ['i4', 4, 'done', 70], ['i5', 5, 'canceled', 80]])
        expect(items[0].ask).toEqual({ id: 'q1', text: 'Which?', replies: ['A', 'B'], at: 50, readAt: null })
    })

    test('another Mac\'s answer is checked again here: assignee, ids, states, lengths, counts', () => {
        const good = {
            checklistId: '6f1c0d2e-1111-4a2b-9c3d-000000000001', checklistTitle: 'Event', id: '6f1c0d2e-2222-4a2b-9c3d-000000000002', n: 3,
            text: 'Pick a venue', done: false, doneAt: null, status: 'needs_you', assignee: { kind: 'bot', name: 'event' },
            doneMeans: null, wait: null,
            ask: { id: 'ask-1', text: 'Seoul or Busan?', replies: ['Seoul', 'Busan', 'x'.repeat(200), 4, ''], at: '2026-12-20T01:00:00.000Z', by: null, byName: null },
            answer: null, updatedAt: '2026-12-20T01:00:00.000Z'
        }
        const rows = parseRemoteBotItems({
            items: [
                good,
                { ...good, id: 'dup-of-nothing', status: 'done', doneAt: '2026-12-20T02:00:00.000Z', ask: null, answer: { text: 'Seoul', at: '2026-12-20T01:30:00.000Z' } },
                { ...good, id: good.id },
                { ...good, id: 'other', assignee: { kind: 'bot', name: 'scout' } },
                { ...good, id: 'session', assignee: { kind: 'session', id: 's', name: null, closed: false } },
                { ...good, id: 'bad id;rm' },
                { ...good, id: 'bad-state', status: 'exploded' },
                { ...good, id: 'no-n', n: 0 },
                { ...good, id: 'long', text: 'y'.repeat(500) },
                null,
                'text'
            ]
        }, 'event')
        expect(rows.map((r) => r.itemId)).toEqual([good.id, 'dup-of-nothing', 'long'])
        expect(rows[0].ask).toEqual({ id: 'ask-1', text: 'Seoul or Busan?', replies: ['Seoul', 'Busan', 'x'.repeat(80)], at: Date.parse('2026-12-20T01:00:00.000Z') })
        expect(rows[1].closedAt).toBe(Date.parse('2026-12-20T02:00:00.000Z'))
        expect(rows[1].answer).toEqual({ text: 'Seoul', at: Date.parse('2026-12-20T01:30:00.000Z') })
        expect(rows[2].text.length).toBe(200)
        const many = Array.from({ length: REMOTE_BOT_ITEMS_MAX + 9 }, (_, i) => ({ ...good, id: `i${i}` }))
        expect(parseRemoteBotItems({ items: many }, 'event')).toHaveLength(REMOTE_BOT_ITEMS_MAX)
        expect(parseRemoteBotItems(null, 'event')).toEqual([])
        expect(parseRemoteBotItems({ items: 'x' }, 'event')).toEqual([])
    })

    test('RemoteBots reads a bot\'s items there with done ones too, keeps the last list on a failure, asks nothing with the API off', async () => {
        const calls: string[] = []
        let apiOn = true
        let answer: () => Promise<{ status: number; body: Buffer }> = async () => json(200, {
            items: [{ checklistId: 'c1', checklistTitle: 'Event', id: 'i1', n: 1, text: 'Book', status: 'working', assignee: { kind: 'bot', name: 'event' } }]
        })
        const remote = new RemoteBots({
            hosts: () => [june],
            call: async (host, request) => {
                calls.push(`${host.target} ${request.method} ${request.path}`)
                return answer()
            },
            show: async () => true,
            apiOn: () => apiOn,
            now: () => 5_000
        })
        const first = await remote.items('h-june', 'event')
        expect(calls).toEqual(['macmini-june GET /v1/checklist-items?assignee=bot%3Aevent'])
        expect(first).toMatchObject({ problem: null, readAt: 5_000, items: [{ itemId: 'i1', state: 'working' }] })

        answer = async () => { throw new RemoteApiError(409, 'remote_api_off', 'Not answering.') }
        const failed = await remote.items('h-june', 'event')
        expect(failed.items.map((i) => i.itemId)).toEqual(['i1'])
        expect(failed.problem).toBe('Not answering.')
        answer = async () => json(403, { error: { code: 'forbidden', message: 'No.' } })
        expect((await remote.items('h-june', 'event')).problem).toBe('Mac mini june: No.')

        // two reads at once share one call
        let release: () => void = () => {}
        answer = () => new Promise((resolve) => { release = () => resolve(json(200, { items: [] })) })
        const before = calls.length
        const a = remote.items('h-june', 'event')
        const b = remote.items('h-june', 'event')
        await new Promise((resolve) => setTimeout(resolve, 0))
        release()
        expect((await a).items).toEqual([])
        expect(await b).toEqual(await a)
        expect(calls.length - before).toBe(1)

        expect((await remote.items('h-gone', 'event')).problem).toContain('no longer on')
        expect((await remote.items('h-june', '../x')).problem).toBe('Not a bot name.')
        apiOn = false
        const off = await remote.items('h-june', 'event')
        expect(off.items).toEqual([])
        expect(off.problem).toContain('Control API is off')
        expect(calls.length - before).toBe(1)
    })

    test('an answer goes to that Mac\'s answer route with the item and question ids; refusals say why; a lost answer is unknown', async () => {
        const calls: Array<{ path: string; body: unknown }> = []
        let answer: () => Promise<{ status: number; body: Buffer }> = async () => json(200, { checklist: {}, wake: { status: 'pending' } })
        let apiOn = true
        const remote = new RemoteBots({
            hosts: () => [june],
            call: async (_host, request) => {
                calls.push({ path: request.path, body: request.body })
                return answer()
            },
            show: async () => true,
            apiOn: () => apiOn
        })
        expect(await remote.answer('h-june', 'event', 'c1', 'i1', '  Seoul  ', 'ask-1')).toEqual({ ok: true })
        expect(calls).toEqual([{ path: '/v1/checklists/c1/items/i1/answer', body: { text: 'Seoul', itemId: 'i1', askId: 'ask-1' } }])
        expect(await remote.answer('h-june', 'event', 'c1', 'i1', 'Seoul', null)).toEqual({ ok: true })
        expect(calls[1].body).toEqual({ text: 'Seoul', itemId: 'i1' })

        answer = async () => json(409, { error: { code: 'ask_changed', message: 'The question changed — read it again.' } })
        expect(await remote.answer('h-june', 'event', 'c1', 'i1', 'Seoul', 'ask-1')).toEqual({ ok: false, refused: true, message: 'Mac mini june: The question changed — read it again.' })
        answer = async () => json(502, { error: { code: 'x', message: 'bad gateway' } })
        expect(await remote.answer('h-june', 'event', 'c1', 'i1', 'Seoul', 'ask-1')).toMatchObject({ ok: false, unknown: true })
        answer = async () => { throw new RemoteApiError(504, 'remote_timeout', 'timed out', undefined, true) }
        expect(await remote.answer('h-june', 'event', 'c1', 'i1', 'Seoul', 'ask-1')).toMatchObject({ ok: false, unknown: true })
        answer = async () => { throw new RemoteApiError(502, 'ssh_failed', 'Connection closed', undefined, true) }
        expect(await remote.answer('h-june', 'event', 'c1', 'i1', 'Seoul', 'ask-1')).toMatchObject({ ok: false, unknown: true })
        answer = async () => { throw new RemoteApiError(409, 'remote_api_off', 'Not answering.') }
        expect(await remote.answer('h-june', 'event', 'c1', 'i1', 'Seoul', 'ask-1')).toEqual({ ok: false, message: 'Not answering.' })

        const asked = calls.length
        expect((await remote.answer('h-june', 'event', 'c/1', 'i1', 'x', null)).ok).toBe(false)
        expect((await remote.answer('h-june', 'event', 'c1', 'i1', '   ', null)).ok).toBe(false)
        expect((await remote.answer('h-june', 'event', 'c1', 'i1', 'x'.repeat(8_001), null)).ok).toBe(false)
        expect((await remote.answer('h-june', 'event', 'c1', 'i1', 'x', 'bad id')).ok).toBe(false)
        expect((await remote.answer('h-june', 'Bad', 'c1', 'i1', 'x', null)).ok).toBe(false)
        apiOn = false
        expect((await remote.answer('h-june', 'event', 'c1', 'i1', 'x', null)).ok).toBe(false)
        expect(calls.length).toBe(asked)
    })
})
