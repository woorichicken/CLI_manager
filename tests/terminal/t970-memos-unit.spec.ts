import { test, expect } from '@playwright/test'
import { ClosedMemos, CLOSED_MEMOS_KEY, CLOSED_MEMOS_MAX } from '../../src/main/ClosedMemos'
import { StatusPollerReasons } from '../../src/main/statusPollerReasons'
import { applySettingsPatch } from '../../src/main/settingsApi'
import type { TerminalSession, Workspace } from '../../src/shared/types'
import { closedMemoCards, markFound, matchingPage, memoCardsOf, memoMatches } from '../../src/renderer/src/utils/memoCards'

/** T970 — the Memos tab's rules without Electron: which sessions have a card, finding, and what is kept of a closed session. */

function fakeStore(initial: Record<string, unknown> = {}) {
    const data: Record<string, unknown> = { ...initial }
    let writes = 0
    return { get: (key: string) => data[key], set: (key: string, value: unknown) => { writes++; data[key] = value }, data, writes: () => writes }
}

const session = (id: string, extra: Partial<TerminalSession> = {}): TerminalSession => ({ id, name: `name ${id}`, cwd: '/', type: 'regular', ...extra }) as TerminalSession
const workspace = (id: string, sessions: TerminalSession[], extra: Partial<Workspace> = {}): Workspace => ({ id, name: `folder ${id}`, path: `/${id}`, sessions, createdAt: 1, ...extra }) as Workspace
const pagesOf = (s: TerminalSession): string[] => [s.memo ?? '', ...(s.memoPages ?? [])]

test.describe('T970 memo cards', () => {
    test('only sessions with words have a card, in the sidebar order; hidden ones have theirs too', () => {
        const workspaces = [
            workspace('late', [session('l1', { memo: 'late' })]),
            workspace('tree', [session('t1', { memo: 'in a worktree' })], { parentWorkspaceId: 'gone' }),
            workspace('filed', [session('f1', { memo: ' \n' }), session('f2', { memo: '', memoPages: ['page two'] }), session('f3', { memo: 'x', hidden: true })], { folderId: 'F' }),
            workspace('pinned', [session('p1', { memo: 'first' }), session('p2')], { isPinned: true })
        ]
        const cards = memoCardsOf(workspaces, [{ id: 'F', name: 'F', isExpanded: false, createdAt: 1 }], pagesOf)
        expect(cards.map((c) => c.sessionId)).toEqual(['p1', 'f2', 'f3', 'l1', 't1'])
        expect(cards[1]).toMatchObject({ folder: 'folder filed', name: 'name f2', workspaceId: 'filed', pages: ['', 'page two'] })
        expect(memoCardsOf(workspaces, [], pagesOf, 'p2').map((c) => c.sessionId), 'the card being emptied stays while it is edited').toContain('p2')
    })

    test('finding: text on any page, the names, any case, decomposed Hangul; the page with the words is the one shown', () => {
        const item = { name: '장바구니 버그', folder: 'Online Store', pages: ['one', '쿠폰 확인', 'three'] }
        for (const query of ['', '쿠폰', '쿠폰'.normalize('NFD'), 'ONLINE', '버그 ', 'Three']) expect(memoMatches(item, query), query).toBe(true)
        expect(memoMatches(item, '세금')).toBe(false)
        expect(matchingPage(item.pages, 0, '쿠폰')).toBe(1)
        expect(matchingPage(item.pages, 2, 'e')).toBe(2)
        expect(matchingPage(item.pages, 2, '버그')).toBe(2)
    })

    test('found words are marked and the pieces joined are the text', () => {
        const text = 'Check, then check again'
        const pieces = markFound(text, 'check')
        expect(pieces.filter((p) => p.found).map((p) => p.text)).toEqual(['Check', 'check'])
        for (const query of ['check', 'again', 'zzz', ' ']) expect(markFound(text, query).map((p) => p.text).join('')).toBe(text)
        expect(markFound('İi check', 'check').map((p) => p.text).join('')).toBe('İi check')
    })
})

test.describe('T970 memos of closed sessions', () => {
    test('kept with its names, newest first; blank pages and blank memos are not', () => {
        const store = fakeStore()
        let now = 100
        let told = 0
        const memos = new ClosedMemos({ store, now: () => now, changed: () => told++ })
        memos.keep(session('a', { memo: 'A', memoPages: ['', 'A2'] }), 'Store')
        now = 200
        memos.keep(session('b', { memo: 'B' }), 'App')
        memos.keep(session('c', { memo: '  ', memoPages: [''] }), 'App')
        memos.keep(session('d'), 'App')
        memos.keep(undefined, 'App')
        expect(memos.list()).toEqual([
            { sessionId: 'b', name: 'name b', folder: 'App', pages: ['B'], closedAt: 200 },
            { sessionId: 'a', name: 'name a', folder: 'Store', pages: ['A', 'A2'], closedAt: 100 }
        ])
        expect(told).toBe(2)
        expect(store.writes()).toBe(2)
        expect(new ClosedMemos({ store }).list(), 'after a restart').toEqual(memos.list())
        expect(closedMemoCards(memos.list())[0]).toMatchObject({ sessionId: 'b', closedAt: 200, folder: 'App' })
        expect(memos.remove('b')).toBe(true)
        expect(memos.remove('b')).toBe(false)
        expect(memos.list().map((m) => m.sessionId)).toEqual(['a'])
    })

    test('the last save arriving after the close is taken — also one that empties it, or its first words', () => {
        const memos = new ClosedMemos({ store: fakeStore() })
        memos.keep(session('a', { memo: 'half' }), 'Store')
        expect(memos.lateSave('a', ['half typed', '', 'two'])).toBe(true)
        expect(memos.pagesOf('a')).toEqual(['half typed', 'two'])
        expect(memos.lateSave('a', [''])).toBe(true)
        expect(memos.pagesOf('a')).toBeNull()
        memos.keep(session('new'), 'Store')
        expect(memos.lateSave('new', ['first words'])).toBe(true)
        expect(memos.list()[0]).toMatchObject({ name: 'name new', folder: 'Store', pages: ['first words'] })
        expect(memos.lateSave('never-here', ['x'])).toBe(false)
        memos.keep(session('new'), 'Store')
        expect(memos.pagesOf('new'), 'closed again without a memo: the kept one stays').toEqual(['first words'])
        memos.remove('new')
        expect(memos.lateSave('new', ['x']), 'deleted by the person').toBe(false)
    })

    test('a damaged value is read as what is whole in it, and the oldest go past the limit', () => {
        expect(new ClosedMemos({ store: fakeStore({ [CLOSED_MEMOS_KEY]: 'x' }) }).list()).toEqual([])
        const memos = new ClosedMemos({ store: fakeStore({ [CLOSED_MEMOS_KEY]: [null, { sessionId: 'x' }, { sessionId: 'y', pages: [3, 'ok'] }, { pages: ['no id'] }] }) })
        expect(memos.list()).toEqual([{ sessionId: 'y', name: '', folder: '', pages: ['ok'], closedAt: 0 }])
        for (let i = 0; i < CLOSED_MEMOS_MAX; i++) memos.keep(session(`s${i}`, { memo: 'm' }), 'F')
        expect(memos.list()).toHaveLength(CLOSED_MEMOS_MAX)
        expect(memos.pagesOf('y')).toBeNull()
    })
})

test('T970 the status reader runs while the Memos tab is open, and the paper is a setting an agent can change', () => {
    const reasons = new StatusPollerReasons()
    expect(reasons.setTab('memos', true)).toBe(true)
    expect(reasons.running).toBe(true)
    expect(applySettingsPatch(undefined, { memoPaper: 'dark' })).toMatchObject({ ok: true, next: { memoPaper: 'dark' } })
    expect(applySettingsPatch(undefined, { memoPaper: 'pink' })).toMatchObject({ ok: false })
})
