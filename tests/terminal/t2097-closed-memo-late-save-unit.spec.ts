import fs from 'fs'
import path from 'path'
import ts from 'typescript'
import { test, expect } from '@playwright/test'
import { CLOSED_MEMOS_MAX, ClosedMemos } from '../../src/main/ClosedMemos'
import { putStarredPages } from '../../src/shared/hostMemo'
import { readMemoEdit } from '../../src/shared/memoStars'
import type { TerminalSession } from '../../src/shared/types'

function fakeStore(initial: Record<string, unknown> = {}) {
    const data: Record<string, unknown> = { ...initial }
    return { get: (key: string) => data[key], set: (key: string, value: unknown) => { data[key] = value }, data }
}

const session = (id: string, extra: Partial<TerminalSession> = {}): TerminalSession => ({ id, name: `name ${id}`, cwd: '/', type: 'regular', ...extra }) as TerminalSession

function windowSave(store: ReturnType<typeof fakeStore>, closedMemos: ClosedMemos): (...call: unknown[]) => boolean {
    const source = fs.readFileSync(path.resolve(__dirname, '../../src/main/index.ts'), 'utf8')
    const start = source.indexOf("ipcMain.handle('update-session-memo'")
    const handler = source.slice(start, source.indexOf('ipcMain.handle(', start + 1))
    const register = new Function('ipcMain', 'store', 'closedMemos', 'endedSessions', 'readMemoEdit',
        'return ' + ts.transpile(handler, { target: ts.ScriptTarget.ES2022 }))
    return register({ handle: (_name: string, fn: unknown) => fn }, store, closedMemos, { saveMemo: () => false }, readMemoEdit)
}

test.describe('T2097 closed memo late saves', () => {
    test('a page-one-only save cannot replace an archived memo and its stars', () => {
        const archived = { sessionId: 'old', name: 'Note', folder: 'Work', pages: ['one', 'keep'], starred: [1], closedAt: 12 }
        const store = fakeStore({ workspaces: [], closedMemos: [archived] })
        const closedMemos = new ClosedMemos({ store })
        const save = windowSave(store, closedMemos)

        expect(save({}, 'past', 'old', 'revised')).toBe(false)
        expect(closedMemos.of('old')).toEqual(archived)
        expect(save({}, 'past', 'old', 'revised', [], archived.pages, [0])).toBe(true)
        expect(closedMemos.of('old')?.pages).toEqual(['revised'])
    })

    test('the star of a memo closed just now follows its text when only the first page is sent', () => {
        const store = fakeStore({ workspaces: [] })
        const closedMemos = new ClosedMemos({ store })
        const note = session('recent', { memo: 'Old grocery list' })
        putStarredPages(note, [0])
        closedMemos.keep(note, 'Store')
        expect(windowSave(store, closedMemos)({}, 'past', 'recent', 'Project notes', undefined, ['Old grocery list'], [0])).toBe(true)
        expect(closedMemos.of('recent')).toMatchObject({ pages: ['Project notes'], starred: [0] })
    })

    test('a late save is taken after 50+ other sessions close when the memo is still kept, preserving metadata', () => {
        const store = fakeStore()
        let now = 1000
        const closed = new ClosedMemos({ store, now: () => now })
        closed.keep(session('s1', { name: 'Alpha', memo: 'before', hostMemo: { base: ['before'] } }), 'Store')
        for (let i = 0; i < 55; i++) {
            now += 10
            closed.keep(session(`other-${i}`, { memo: `m${i}` }), 'Other')
        }
        expect(closed.of('s1')).toMatchObject({ sessionId: 's1', name: 'Alpha', folder: 'Store', pages: ['before'], closedAt: 1000, base: ['before'] })

        expect(closed.lateSave('s1', ['typed later'], readMemoEdit(['before'], ['typed later'], [0]))).toBe(true)
        expect(closed.of('s1')).toEqual({ sessionId: 's1', name: 'Alpha', folder: 'Store', pages: ['typed later'], closedAt: 1000, editedAt: 1550, base: ['before'] })

        const afterRestart = new ClosedMemos({ store, now: () => 9999 })
        expect(afterRestart.lateSave('s1', ['typed after restart'], readMemoEdit(['typed later'], ['typed after restart'], [0]))).toBe(true)
        expect(afterRestart.of('s1')).toEqual({ sessionId: 's1', name: 'Alpha', folder: 'Store', pages: ['typed after restart'], closedAt: 1000, editedAt: 9999, base: ['before'] })
    })

    test('deleted memos stay deleted, and empty sessions past the last 50 stay refused', () => {
        const store = fakeStore()
        const closed = new ClosedMemos({ store })
        closed.keep(session('kept', { memo: 'hello' }), 'Store')
        closed.keep(session('empty'), 'Store')
        for (let i = 0; i < 55; i++) closed.keep(session(`other-${i}`, { memo: `m${i}` }), 'Other')

        expect(closed.lateSave('empty', ['first words'], readMemoEdit([''], ['first words'], [0]))).toBe(false)
        expect(closed.of('empty')).toBeNull()

        expect(closed.remove('kept')).toBe(true)
        expect(closed.lateSave('kept', ['must not return'], readMemoEdit(['hello'], ['must not return'], [0]))).toBe(false)
        expect(closed.of('kept')).toBeNull()

        expect(closed.lateSave('never-closed', ['x'])).toBe(false)
    })

    test('words typed after an archived note was cleared are kept, and so is the note', () => {
        const closed = new ClosedMemos({ store: fakeStore() })
        closed.keep(session('s', { memo: 'the old note' }), 'Store')
        for (let i = 0; i < 55; i++) closed.keep(session(String(i), { memo: 'm' }), 'Other')
        const save = (seen: string[], next: string[]) => closed.lateSave('s', next, readMemoEdit(seen, next, [0]))
        expect(save(['the old note'], [''])).toBe(false)
        expect(closed.of('s')?.pages).toEqual(['the old note'])
        expect(save([''], ['the new note'])).toBe(true)
        expect([...closed.of('s')!.pages].sort()).toEqual(['the new note', 'the old note'])
    })

    test('an archived edit keeps a new page from the other Mac and the star on the edited page', () => {
        const store = fakeStore()
        const closed = new ClosedMemos({ store })
        const note = session('s', { memo: 'plan', memoPages: ['from the other Mac'] })
        putStarredPages(note, [0])
        closed.keep(note, 'Store')
        const reopened = new ClosedMemos({ store })
        const pages = ['revised']
        expect(reopened.lateSave('s', pages, readMemoEdit(['plan'], pages, [0]))).toBe(true)
        expect(reopened.of('s')).toMatchObject({ pages: ['revised', 'from the other Mac'], starred: [0] })
    })

    test('the star stays on the second of two pages alike with an empty page between them', () => {
        const store = fakeStore()
        const closed = new ClosedMemos({ store })
        const note = session('s', { memo: 'same words', memoPages: ['', 'same words'] })
        putStarredPages(note, [2])
        closed.keep(note, 'Store')
        const reopened = new ClosedMemos({ store })
        const seen = ['same words', '', 'same words']
        const pages = ['same words', '', 'same words, and more']
        expect(reopened.lateSave('s', pages, readMemoEdit(seen, pages, [0, 1, 2]))).toBe(true)
        expect(reopened.of('s')).toMatchObject({ pages: ['same words', 'same words, and more'], starred: [1] })
        expect(reopened.lateSave('s', ['same words'], readMemoEdit(pages, ['same words'], [0]))).toBe(true)
        expect(reopened.of('s')?.pages).toEqual(['same words'])
        expect(reopened.of('s')?.starred).toBeUndefined()
    })

    test('a save that cannot tell which page the star is on keeps the words of both sides and drops the star', () => {
        const archived = { sessionId: 's', name: 'Note', folder: 'Work', pages: ['same words', 'same words', 'from the other Mac'], starred: [1], closedAt: 12 }
        const closed = new ClosedMemos({ store: fakeStore({ closedMemos: [archived] }) })
        const seen = ['same words', '', 'same words']
        const pages = ['same words', '', 'same words, and more']
        expect(closed.lateSave('s', pages, readMemoEdit(seen, pages, [0, 1, 2]))).toBe(true)
        expect([...closed.of('s')!.pages].sort()).toEqual(['from the other Mac', 'same words', 'same words, and more'])
        expect(closed.of('s')?.starred).toBeUndefined()
    })

    test('the starred page deleted while another card added a page: the other edit and the new page are kept', () => {
        const archived = { sessionId: 's', name: 'Note', folder: 'Work', pages: ['first', 'second', 'added by another card'], starred: [0], closedAt: 12 }
        const closed = new ClosedMemos({ store: fakeStore({ closedMemos: [archived] }) })
        const pages = ['second, revised']
        expect(closed.lateSave('s', pages, readMemoEdit(['first', 'second'], pages, [1]))).toBe(true)
        expect([...closed.of('s')!.pages].sort()).toEqual(['added by another card', 'second, revised'])
        expect(closed.of('s')?.starred).toBeUndefined()
    })

    test('an edited card keeps its place, so the card closed the longest ago is the one let go', () => {
        const cards = Array.from({ length: CLOSED_MEMOS_MAX }, (_, i) => ({ sessionId: `c${i}`, name: '', folder: '', pages: [`memo ${i}`], closedAt: 1000 - i }))
        const closed = new ClosedMemos({ store: fakeStore({ closedMemos: cards }) })
        const oldest = `c${CLOSED_MEMOS_MAX - 1}`
        const before = `memo ${CLOSED_MEMOS_MAX - 1}`
        expect(closed.lateSave(oldest, ['revised'], readMemoEdit([before], ['revised'], [0]))).toBe(true)
        expect(closed.list().map((memo) => memo.sessionId)).toEqual(cards.map((card) => card.sessionId))
        closed.keep(session('new', { memo: 'closed last' }), 'Store')
        expect(closed.of(oldest)).toBeNull()
        expect(closed.of(`c${CLOSED_MEMOS_MAX - 2}`)).not.toBeNull()
    })

    test('editing an archived card leaves the most recent 50 sessions in place', () => {
        const closed = new ClosedMemos({ store: fakeStore() })
        closed.keep(session('old', { memo: 'plan' }), 'Store')
        for (let i = 0; i < 50; i++) closed.keep(session(String(i)), 'Store')
        const pages = ['revised']
        expect(closed.lateSave('old', pages, readMemoEdit(['plan'], pages, [0]))).toBe(true)
        expect(closed.lateSave('0', ['first words'])).toBe(true)
        expect(closed.of('0')?.pages).toEqual(['first words'])
    })
})
