import { test, expect } from '@playwright/test'
import {
    checkNoticeTarget,
    checkNoticeText,
    checkNoticeUntil,
    noticeActive,
    noticeLine,
    NoticeStore,
    NOTICES_KEY,
    NOTICES_MAX,
    NOTICE_ENDED_RETENTION_MS,
    NOTICE_TEXT_MAX,
    NOTICE_WORDS,
    releaseLine,
    targetMatches,
    untilForDays,
    viewNotice,
    dayKey,
    type NoticeSessionInfo
} from '../../src/main/NoticeStore'
import { NoticeDelivery } from '../../src/main/NoticeDelivery'
import type { NoticeAttempt } from '../../src/main/ConversationService'

/**
 * T499 — session notices without Electron (decision 0025): how long one lasts, who it reaches (shells never typed
 * into), the line typed, the store's record (once only, waiting reasons, reads, release, pruning, defensive reads),
 * and the delivery's rules (retry while waiting, never twice, new sessions while it lasts, none after it ends,
 * release only to the chosen sessions).
 */

const NOW = new Date(2026, 11, 16, 10, 30)
const TODAY = '2026-12-16'

function fakeStore(initial: Record<string, unknown> = {}) {
    const data: Record<string, unknown> = { ...initial }
    let writes = 0
    return {
        get: (key: string) => data[key],
        set: (key: string, value: unknown) => {
            writes++
            data[key] = JSON.parse(JSON.stringify(value))
        },
        data,
        writes: () => writes
    }
}

const session = (id: string, extra: Partial<NoticeSessionInfo> = {}): NoticeSessionInfo => ({ id, name: `S ${id}`, workspaceName: 'W', agent: true, ...extra })

test.describe('T499 session notices', () => {
    test('how long: today, N days, a date, until released — exactly one, never in the past', () => {
        expect(dayKey(NOW)).toBe(TODAY)
        expect(untilForDays(1, NOW)).toBe(TODAY)
        expect(untilForDays(3, NOW)).toBe('2026-12-18')
        expect(untilForDays(20, NOW)).toBe('2027-01-04')
        expect(checkNoticeUntil({ days: 1 }, { required: true }, NOW)).toEqual({ ok: true, until: TODAY })
        expect(checkNoticeUntil({ days: '3' }, { required: true }, NOW)).toEqual({ ok: true, until: '2026-12-18' })
        expect(checkNoticeUntil({ until: '2026-12-20' }, { required: true }, NOW)).toEqual({ ok: true, until: '2026-12-20' })
        expect(checkNoticeUntil({ until: TODAY }, { required: true }, NOW)).toEqual({ ok: true, until: TODAY })
        expect(checkNoticeUntil({ untilReleased: true }, { required: true }, NOW)).toEqual({ ok: true, until: null })
        expect(checkNoticeUntil({ until: null }, { required: true }, NOW)).toEqual({ ok: true, until: null })
        for (const bad of [{}, { days: 0 }, { days: 1.5 }, { days: 367 }, { until: '2026-12-15' }, { until: '2026-02-30' }, { until: '12-18' }, { until: '2026-12-20', days: 2 }, { days: 2, untilReleased: true }]) {
            expect(checkNoticeUntil(bad, { required: true }, NOW).ok, JSON.stringify(bad)).toBe(false)
        }
        expect(checkNoticeUntil({}, { required: false }, NOW)).toEqual({ ok: true })
    })

    test('active while today is not past its last day and it is not released', () => {
        expect(noticeActive({ until: TODAY }, NOW)).toBe(true)
        expect(noticeActive({ until: '2026-12-15' }, NOW)).toBe(false)
        expect(noticeActive({ until: null }, NOW)).toBe(true)
        expect(noticeActive({ until: null, releasedAt: 1 }, NOW)).toBe(false)
        expect(noticeActive({ until: '2026-12-20', releasedAt: 1 }, NOW)).toBe(false)
    })

    test('the text is kept as written; the line typed has the deadline in front and a do-not-reply tail', () => {
        expect(checkNoticeText('  Use the work account  ')).toEqual({ ok: true, text: 'Use the work account' })
        expect(checkNoticeText('\n\nLine one\r\nLine two\n\n')).toEqual({ ok: true, text: 'Line one\nLine two' })
        expect(checkNoticeText('   ').ok).toBe(false)
        expect(checkNoticeText(3).ok).toBe(false)
        expect(checkNoticeText('x'.repeat(NOTICE_TEXT_MAX)).ok).toBe(true)
        expect(checkNoticeText('x'.repeat(NOTICE_TEXT_MAX + 1)).ok).toBe(false)
        expect(noticeLine({ text: 'Use the work account', until: '2026-12-18' })).toBe(`[Notice · until 12-18] Use the work account ${NOTICE_WORDS.tail}`)
        expect(noticeLine({ text: 'Use it', until: null })).toBe(`[Notice · until released] Use it ${NOTICE_WORDS.tail}`)
        expect(noticeLine({ text: 'One\nTwo', until: TODAY })).toBe(`[Notice · until 12-16] One\nTwo\n${NOTICE_WORDS.tail}`)
        expect(releaseLine({ text: 'Use it' })).toBe(`[Notice released] This notice no longer applies: Use it ${NOTICE_WORDS.tail}`)
        expect(releaseLine({ text: 'Use it', releaseText: 'Back to personal' })).toBe(`[Notice released] Back to personal ${NOTICE_WORDS.tail}`)
    })

    test('targets: all, sessions, session folders, tags (any case), roles — any list matches', () => {
        const s = session('a', { folderId: 'f1', tags: ['Batch-1'], role: 'work' })
        expect(targetMatches({ all: true }, s)).toBe(true)
        expect(targetMatches({ sessionIds: ['a'] }, s)).toBe(true)
        expect(targetMatches({ sessionIds: ['b'] }, s)).toBe(false)
        expect(targetMatches({ folderIds: ['f1'] }, s)).toBe(true)
        expect(targetMatches({ folderIds: ['f2'] }, s)).toBe(false)
        expect(targetMatches({ tags: ['batch-1'] }, s)).toBe(true)
        expect(targetMatches({ tags: ['other'] }, s)).toBe(false)
        expect(targetMatches({ roles: ['work'] }, s)).toBe(true)
        expect(targetMatches({ roles: ['lead'] }, s)).toBe(false)
        expect(targetMatches({ roles: ['lead'], tags: ['batch-1'] }, s)).toBe(true)
        expect(targetMatches({ roles: ['lead'] }, session('b'))).toBe(false)
    })

    test('a target as sent: ids and folders resolved, tags normalized, roles checked, nothing given refused', () => {
        const resolve = {
            session: (ref: string) => (ref === 'abcdefgh' || ref === 'abcdefgh-full' ? 'abcdefgh-full' : null),
            folder: (ref: string) => (ref === 'Batch' ? 'f-batch' : null)
        }
        expect(checkNoticeTarget({ all: true }, resolve)).toEqual({ ok: true, target: { all: true } })
        expect(checkNoticeTarget({ sessions: ['abcdefgh', 'abcdefgh-full'] }, resolve)).toEqual({ ok: true, target: { sessionIds: ['abcdefgh-full'] } })
        expect(checkNoticeTarget({ folders: 'Batch' }, resolve)).toEqual({ ok: true, target: { folderIds: ['f-batch'] } })
        expect(checkNoticeTarget({ tags: ['#Batch 1 ', 'batch 1', ''] }, resolve)).toEqual({ ok: true, target: { tags: ['Batch 1'] } })
        expect(checkNoticeTarget({ roles: ['Work', 'work', 'lead'] }, resolve)).toEqual({ ok: true, target: { roles: ['work', 'lead'] } })
        for (const bad of [undefined, null, [], 'all', {}, { all: false }, { sessions: ['nope'] }, { folders: ['Nope'] }, { roles: ['boss'] }, { roles: ['none'] }, { tags: [1] }, { everyone: true }, { tags: ['   '] }]) {
            expect(checkNoticeTarget(bad, resolve).ok, JSON.stringify(bad)).toBe(false)
        }
    })

    test('store: one write per change, a waiting reason saved only when it changes, the first read kept', () => {
        const store = fakeStore()
        let changes = 0
        const notices = new NoticeStore(store, () => changes++)
        const notice = notices.create({ text: 'Use the work account', target: { all: true }, until: TODAY, client: 'app' }, 100)!
        expect(store.data[NOTICES_KEY]).toHaveLength(1)
        const writesAfterCreate = store.writes()
        notices.noteWaiting(notice.id, 's1', 'working', 200)
        notices.noteWaiting(notice.id, 's1', 'working', 300)
        expect(store.writes()).toBe(writesAfterCreate + 1)
        expect(notices.get(notice.id)!.sessions.s1.pending).toEqual({ reason: 'working', since: 200 })
        notices.noteWaiting(notice.id, 's1', 'awaiting_input', 400)
        expect(notices.get(notice.id)!.sessions.s1.pending).toEqual({ reason: 'awaiting_input', since: 400 })
        notices.noteSent(notice.id, 's1', 500)
        expect(notices.get(notice.id)!.sessions.s1).toEqual({ sentAt: 500 })
        notices.noteRead([notice.id], 's1', 600)
        notices.noteRead([notice.id], 's1', 700)
        expect(notices.get(notice.id)!.sessions.s1).toEqual({ sentAt: 500, readAt: 600 })
        expect(changes).toBe(store.writes())
    })

    test('store: release once, its line only for the chosen sessions; a closed session goes from every record', () => {
        const notices = new NoticeStore(fakeStore())
        const notice = notices.create({ text: 'x', target: { all: true }, until: null, client: 'app' })!
        notices.noteSent(notice.id, 's1')
        const released = notices.release(notice.id, { to: ['s1'], text: ' Back to personal ' }, 900)
        expect(released).not.toBe('already')
        const after = notices.get(notice.id)!
        expect(after.releasedAt).toBe(900)
        expect(after.releaseText).toBe('Back to personal')
        expect(after.releaseTo).toEqual(['s1'])
        expect(after.sessions.s1).toEqual({ sentAt: expect.any(Number), release: {} })
        expect(notices.release(notice.id, { to: [] })).toBe('already')
        expect(notices.release('missing', { to: [] })).toBeNull()
        notices.forget('s1')
        expect(notices.get(notice.id)!.sessions).toEqual({})
        expect(notices.get(notice.id)!.releaseTo).toEqual([])
    })

    test('store: at most NOTICES_MAX; startup drops ended notices past the retention and records of gone sessions', () => {
        const notices = new NoticeStore(fakeStore())
        for (let i = 0; i < NOTICES_MAX; i++) expect(notices.create({ text: `n${i}`, target: { all: true }, until: null, client: 'app' }, i)).not.toBeNull()
        expect(notices.create({ text: 'one too many', target: { all: true }, until: null, client: 'app' })).toBeNull()

        const store = fakeStore()
        const pruned = new NoticeStore(store)
        const old = pruned.create({ text: 'old', target: { all: true }, until: '2026-12-01', client: 'app' })!
        const recent = pruned.create({ text: 'recent', target: { all: true }, until: '2026-12-14', client: 'app' })!
        const releasedLongAgo = pruned.create({ text: 'released', target: { all: true }, until: null, client: 'app' })!
        pruned.release(releasedLongAgo.id, { to: [] }, NOW.getTime() - NOTICE_ENDED_RETENTION_MS - 1)
        const live = pruned.create({ text: 'live', target: { all: true }, until: null, client: 'app' })!
        pruned.noteSent(live.id, 'kept')
        pruned.noteSent(live.id, 'gone')
        pruned.prune(new Set(['kept']), NOW)
        expect(pruned.list().map((n) => n.id).sort()).toEqual([recent.id, live.id].sort())
        expect(pruned.get(old.id)).toBeNull()
        expect(Object.keys(pruned.get(live.id)!.sessions)).toEqual(['kept'])
    })

    test('store: a stored value that is not a notice list reads as nothing, and a bad entry is dropped', () => {
        expect(new NoticeStore(fakeStore({ [NOTICES_KEY]: 'garbage' })).list()).toEqual([])
        expect(new NoticeStore(fakeStore({ [NOTICES_KEY]: { a: 1 } })).list()).toEqual([])
        const mixed = new NoticeStore(fakeStore({
            [NOTICES_KEY]: [
                null,
                { id: 'x' },
                { id: 'bad-until', text: 't', createdAt: 1, target: { all: true }, until: '12-18', sessions: {} },
                { id: 'ok', text: 't', createdAt: 1, updatedAt: 1, client: 'app', target: { all: true }, until: null, sessions: 'nope' }
            ]
        }))
        expect(mixed.list().map((n) => n.id)).toEqual(['ok'])
        expect(mixed.list()[0].sessions).toEqual({})
    })

    test('view: read, sent, left, waiting with a reason, shells skipped; a reached session stays after the target moves', () => {
        const notices = new NoticeStore(fakeStore())
        const notice = notices.create({ text: 'x', target: { all: true }, until: TODAY, client: 'app' })!
        notices.noteSent(notice.id, 'sent', 1)
        notices.noteSent(notice.id, 'read', 2)
        notices.noteRead([notice.id], 'read', 3)
        notices.noteLeft(notice.id, 'left', 4)
        notices.noteWaiting(notice.id, 'busy', 'input_busy', 5)
        notices.update(notice.id, { target: { sessionIds: ['busy', 'fresh', 'shell'] } })
        const sessions = ['sent', 'read', 'left', 'busy', 'fresh', 'other'].map((id) => session(id)).concat(session('shell', { agent: false }))
        const view = viewNotice(notices.get(notice.id)!, sessions, { folder: () => undefined, session: () => undefined }, NOW)
        expect(view.status).toBe('active')
        expect(view.prefix).toBe('[Notice · until 12-16]')
        expect(view.targetLabel).toBe('3 sessions')
        expect(view.sessions.map((r) => [r.sessionId, r.state, r.reason ?? null])).toEqual([
            ['sent', 'sent', null],
            ['read', 'read', null],
            ['left', 'left', null],
            ['busy', 'pending', 'input_busy'],
            ['fresh', 'pending', 'starting'],
            ['shell', 'skipped', 'shell']
        ])
    })

    test('delivery: agent sessions only, once each, again after a wait, never after the box kept it', async () => {
        const notices = new NoticeStore(fakeStore())
        const notice = notices.create({ text: 'Use the work account', target: { all: true }, until: TODAY, client: 'app' })!
        const sessions = [session('busy'), session('rest'), session('stuck'), session('shell', { agent: false })]
        const answers: Record<string, NoticeAttempt[]> = {
            busy: [{ status: 'waiting', reason: 'working' }, { status: 'sent' }],
            rest: [{ status: 'sent' }],
            stuck: [{ status: 'left' }]
        }
        const typed: Array<[string, string]> = []
        const delivery = new NoticeDelivery({
            store: notices,
            sessions: () => sessions,
            attempt: async (sessionId, text) => {
                typed.push([sessionId, text])
                return answers[sessionId].shift() ?? { status: 'sent' }
            },
            now: () => NOW
        })
        expect(await delivery.tick()).toBe(2)
        expect(typed.map(([id]) => id).sort()).toEqual(['busy', 'rest', 'stuck'])
        expect(typed[0][1]).toBe(noticeLine(notice))
        expect(notices.get(notice.id)!.sessions.busy.pending?.reason).toBe('working')
        expect(await delivery.tick()).toBe(1)
        expect(typed.map(([id]) => id).sort()).toEqual(['busy', 'busy', 'rest', 'stuck'])
        expect(await delivery.tick()).toBe(0)
        expect(typed).toHaveLength(4)
        expect(delivery.jobs()).toEqual([])
        const after = notices.get(notice.id)!.sessions
        expect(after.busy.sentAt).toBeDefined()
        expect(after.busy.pending).toBeUndefined()
        expect(after.stuck.leftAt).toBeDefined()
        expect(after.shell).toEqual({ seenAt: NOW.getTime() })
    })

    test('delivery: a session opened while it lasts gets it; after it ends, no session does', async () => {
        const notices = new NoticeStore(fakeStore())
        notices.create({ text: 'x', target: { all: true }, until: TODAY, client: 'app' })
        const sessions = [session('a')]
        let now = NOW
        const typed: string[] = []
        const delivery = new NoticeDelivery({ store: notices, sessions: () => sessions, attempt: async (id) => (typed.push(id), { status: 'sent' }), now: () => now })
        await delivery.tick()
        sessions.push(session('b'))
        await delivery.tick()
        expect(typed).toEqual(['a', 'b'])
        now = new Date(2026, 11, 17, 9, 0)
        sessions.push(session('c'))
        await delivery.tick()
        expect(typed).toEqual(['a', 'b'])
        expect(delivery.jobs()).toEqual([])
    })

    test('delivery: one line per session per tick; a release line only to the chosen sessions', async () => {
        const notices = new NoticeStore(fakeStore())
        const first = notices.create({ text: 'first', target: { all: true }, until: null, client: 'app' }, 1)!
        notices.create({ text: 'second', target: { sessionIds: ['a'] }, until: null, client: 'app' }, 2)
        const sessions = [session('a'), session('b')]
        const typed: Array<[string, string]> = []
        const delivery = new NoticeDelivery({ store: notices, sessions: () => sessions, attempt: async (id, text) => (typed.push([id, text]), { status: 'sent' }), now: () => NOW })
        await delivery.tick()
        expect(typed.filter(([id]) => id === 'a')).toHaveLength(1)
        expect(typed[0][1]).toContain('first')
        await delivery.tick()
        expect(typed.filter(([id]) => id === 'a').map(([, t]) => t.includes('second'))).toEqual([false, true])
        notices.release(first.id, { to: ['b'], text: 'Back to personal' })
        typed.length = 0
        await delivery.tick()
        expect(typed).toEqual([['b', releaseLine({ text: 'first', releaseText: 'Back to personal' })]])
        await delivery.tick()
        expect(typed).toHaveLength(1)
        expect(notices.get(first.id)!.sessions.b.release?.sentAt).toBeDefined()
        expect(notices.get(first.id)!.sessions.a.release).toBeUndefined()
    })
})
