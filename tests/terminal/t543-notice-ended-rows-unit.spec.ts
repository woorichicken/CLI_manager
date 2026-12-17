import { test, expect } from '@playwright/test'
import { NoticeStore, viewNotice, type NoticeSessionInfo } from '../../src/main/NoticeStore'
import { NoticeDelivery } from '../../src/main/NoticeDelivery'

/**
 * T543 — an ended notice lists only the sessions that were open while it lasted (12-17 person's decision, blind QA Q1):
 * a session opened after it ended gets no «Not sent · ended first» row. Sessions keep no creation time, so the record
 * is the notice's own: while it is in effect the delivery notes every target session it sees, shells included.
 */

const NOW = new Date(2026, 11, 16, 10, 30)
const LATER = new Date(2026, 11, 17, 9, 0)
const TODAY = '2026-12-16'
const names = { folder: () => undefined, session: () => undefined }

function fakeStore() {
    const data: Record<string, unknown> = {}
    return { get: (key: string) => data[key], set: (key: string, value: unknown) => void (data[key] = JSON.parse(JSON.stringify(value))) }
}

const session = (id: string, extra: Partial<NoticeSessionInfo> = {}): NoticeSessionInfo => ({ id, name: `S ${id}`, workspaceName: 'W', agent: true, ...extra })

test.describe('T543 an ended notice lists the sessions it was in effect for', () => {
    test('while it lasts the delivery notes every target session, shells too; after it ends, none', async () => {
        const notices = new NoticeStore(fakeStore())
        const notice = notices.create({ text: 'x', target: { all: true }, until: TODAY, client: 'app' })!
        const sessions = [session('agent'), session('shell', { agent: false })]
        let now = NOW
        const delivery = new NoticeDelivery({ store: notices, sessions: () => sessions, attempt: async () => ({ status: 'waiting', reason: 'working' }), now: () => now })
        await delivery.tick()
        const records = notices.get(notice.id)!.sessions
        expect(records.agent.seenAt).toBe(NOW.getTime())
        expect(records.shell.seenAt).toBe(NOW.getTime())
        now = LATER
        sessions.push(session('late'), session('late-shell', { agent: false }))
        await delivery.tick()
        expect(Object.keys(notices.get(notice.id)!.sessions).sort()).toEqual(['agent', 'shell'])
    })

    test('the ended notice’s table: the sessions it saw, not the ones opened after', () => {
        const notices = new NoticeStore(fakeStore())
        const notice = notices.create({ text: 'x', target: { all: true }, until: TODAY, client: 'app' })!
        notices.noteSeen(notice.id, ['shell'], NOW.getTime())
        notices.noteWaiting(notice.id, 'busy', 'working', NOW.getTime())
        notices.noteSent(notice.id, 'done', NOW.getTime())
        const sessions = [session('busy'), session('done'), session('shell', { agent: false }), session('late'), session('late-shell', { agent: false })]
        const ended = viewNotice(notices.get(notice.id)!, sessions, names, LATER)
        expect(ended.status).toBe('expired')
        expect(ended.sessions.map((r) => [r.sessionId, r.state])).toEqual([['busy', 'pending'], ['done', 'sent'], ['shell', 'skipped']])
        const live = viewNotice(notices.get(notice.id)!, sessions, names, NOW)
        expect(live.sessions.map((r) => [r.sessionId, r.state, r.reason ?? null])).toEqual([
            ['busy', 'pending', 'working'],
            ['done', 'sent', null],
            ['shell', 'skipped', 'shell'],
            ['late', 'pending', 'starting'],
            ['late-shell', 'skipped', 'shell']
        ])
    })

    test('a released notice is the same: no row for a session opened after the release', () => {
        const notices = new NoticeStore(fakeStore())
        const notice = notices.create({ text: 'x', target: { all: true }, until: null, client: 'app' })!
        notices.noteSent(notice.id, 'a', NOW.getTime())
        notices.release(notice.id, { to: [] })
        const view = viewNotice(notices.get(notice.id)!, [session('a'), session('after')], names, LATER)
        expect(view.status).toBe('released')
        expect(view.sessions.map((r) => r.sessionId)).toEqual(['a'])
    })
})
