import { test, expect } from '@playwright/test'
import { ClosedMemos } from '../../src/main/ClosedMemos'
import { EndedSessions } from '../../src/main/EndedSessions'
import { HostMemos } from '../../src/main/HostMemos'
import { putMemoPages, putStarredPages, starredPagesIn } from '../../src/shared/hostMemo'
import { findPage, NEW_PAGE, readMemoEdit, type MemoStars } from '../../src/shared/memoStars'
import { importantPages, matchingPage, memoCardsOf } from '../../src/renderer/src/utils/memoCards'
import type { TerminalSession, Workspace } from '../../src/shared/types'

/**
 * T1584 — a memo page marked important (report dd6bdb32): the star goes with its page whoever writes the memo, and
 * comes off when nothing says which page it was. It is never on another page.
 */

const REMOTE = { host: 'mini', via: 'daemon', hostOwned: true }

function mac(session: Partial<TerminalSession>, starredAt: number[] = []) {
    const first = { id: 's1', name: 'x', ...session } as TerminalSession
    putStarredPages(first, starredAt)
    let workspaces = [{ id: 'w', name: 'W', sessions: [first] }] as unknown as Workspace[]
    const heard: MemoStars[] = []
    const sent: string[] = []
    const memos = new HostMemos({
        workspaces: () => structuredClone(workspaces),
        save: (next) => { workspaces = structuredClone(next) },
        changed: () => undefined, sending: () => undefined, starred: (_id, stars) => { heard.push(stars) },
        send: async (_target, _id, memo) => { sent.push(JSON.stringify(memo)); return { status: 200, body: Buffer.from('{}') } }
    })
    const now = (): TerminalSession => workspaces[0].sessions[0]
    const pages = (): string[] => [now().memo ?? '', ...(now().memoPages ?? [])]
    return { memos, now, pages, heard, sent, edit: (change: (session: TerminalSession) => void) => change(workspaces[0].sessions[0]), starred: () => starredPagesIn(now()).map((at) => pages()[at]) }
}

test('T1584 the page is found by its words, or not at all', () => {
    const cases: Array<[string, string[], number, string[], number]> = [
        ['a page before it is deleted', ['one', 'two', 'three'], 2, ['two', 'three'], 1],
        ['a page is put in before it', ['one', 'two'], 1, ['new', 'one', 'two'], 2],
        ['its words go on', ['one', 'check before'], 1, ['one', 'check before the release'], 1],
        ['a word in it is changed', ['pay on Monday', 'x'], 0, ['pay on Friday', 'x'], 0],
        ['deleted', ['one', 'two'], 1, ['one'], NEW_PAGE],
        ['deleted, the next one takes its place', ['one', 'two', 'three'], 1, ['one', 'three'], NEW_PAGE],
        ['other words in its place', ['one', 'two'], 1, ['one', 'buy milk'], NEW_PAGE],
        ['emptied, or deleted and a new page added', ['one', 'two'], 1, ['one', ''], NEW_PAGE],
        ['one of two alike is deleted', ['same', 'same'], 1, ['same'], NEW_PAGE],
        ['two alike with nothing between them', ['same', 'same'], 1, ['same', 'same', 'x'], NEW_PAGE],
        ['two alike, the pages between tell them apart', ['same', 'minutes', 'same'], 2, ['new', 'same', 'minutes', 'same'], 3],
        ['the first of two alike deleted, and one like it added at the end', ['to do', 'minutes', 'to do'], 0, ['minutes', 'to do', 'to do'], NEW_PAGE],
        ['the same with the page between edited', ['to do', 'minutes', 'to do'], 0, ['minutes of Monday', 'to do', 'to do'], NEW_PAGE],
        ['one like it added on the other side of a page that stayed', ['to do', 'minutes'], 0, ['to do', 'minutes', 'to do'], 0],
        ['a copy of it is added', ['same'], 0, ['same', 'same'], NEW_PAGE],
        ['two pages could be it', ['before release'], 0, ['before release: pay', 'before release: mail'], NEW_PAGE],
        ['it could be either of two', ['list: a', 'list: b'], 0, ['list: c'], NEW_PAGE],
        ['a like page on the other side of one that stayed', ['TODO a', 'TODO b'], 0, ['TODO b', 'TODO c'], NEW_PAGE],
        ['a letter inside other words', ['a', 'x'], 0, ['banana bread', 'x'], NEW_PAGE]
    ]
    for (const [what, before, at, after, expected] of cases) expect(findPage(before, at, after), what).toBe(expected)
})

test('T1584 whatever one change is, the star is on its own page or on none', () => {
    let state = 7
    const random = (below: number): number => (state = (state * 48271) % 2147483647) % below
    const words = ['', 'a', 'ab', 'abc', 'abcd', 'list: a', 'list: b', 'list: ab', 'pay Monday', 'pay Friday']
    let kept = 0
    for (let round = 0; round < 20_000; round++) {
        const before = Array.from({ length: 1 + random(4) }, (_, id) => ({ id, text: words[random(words.length)] }))
        const at = random(before.length)
        const after = before.map((page) => ({ ...page }))
        const change = random(3)
        if (change === 0) after.splice(random(after.length + 1), 0, { id: 99, text: words[random(words.length)] })
        else if (change === 1) after.splice(random(after.length), 1)
        else after[random(after.length)].text = words[random(words.length)]
        const found = findPage(before.map((page) => page.text), at, after.map((page) => page.text))
        if (found === NEW_PAGE) continue
        kept++
        // two pages with the same words cannot be told apart by anyone
        const same = after[found].id === before[at].id || after.some((page) => page.id === before[at].id && page.text === after[found].text)
            || after[found].text === before[at].text
        expect(same, JSON.stringify({ before, at, after, found })).toBe(true)
    }
    expect(kept).toBeGreaterThan(8_000)
})

test('T1584 a window says where its pages went, so any words may change', () => {
    const m = mac({ memo: 'one', memoPages: ['two', 'three'] }, [1])
    const save = (pages: string[], from: number[]): void => {
        const seen = m.pages()
        m.memos.write('s1', pages, { seen, edit: readMemoEdit(seen, pages, from) })
    }
    save(['one', 'nothing like it', 'three'], [0, 1, 2])
    expect(m.starred()).toEqual(['nothing like it'])
    save(['', 'three'], [1, 2])
    expect(starredPagesIn(m.now()), 'the first page deleted and this one emptied').toEqual([0])
    save(['typed anew', 'three'], [0, 1])
    expect(m.starred()).toEqual(['typed anew'])
    save(['three', 'typed anew!'], [1, NEW_PAGE])
    expect(m.starred(), 'deleted, and one like it added').toEqual([])
    expect(m.now()).not.toHaveProperty('memoStars')
    expect(m.heard.at(-1)).toEqual({ pages: ['three', 'typed anew!'], at: [] })
    for (const from of [undefined, [0], [0, 5], [0, 'x'], [0, 1.5]]) expect(readMemoEdit(['a', 'b'], ['a', 'c'], from), String(from)).toBeUndefined()
})

test('T1584 the phone, another Mac, and an app that knows of no stars', async () => {
    const phone = mac({ memo: 'one', memoPages: ['check before'] }, [1])
    phone.memos.write('s1', ['check before the release'], { tell: true })
    expect(phone.starred()).toEqual(['check before the release'])
    phone.memos.write('s1', ['something else'], { tell: true })
    expect(phone.starred()).toEqual([])

    const old = mac({ memo: 'one', memoPages: ['two', 'three'] }, [2])
    old.edit((session) => { session.memo = 'two'; session.memoPages = ['three'] })
    expect(old.starred(), 'an older build deleted page 1').toEqual(['three'])
    old.edit((session) => { delete session.memoPages })
    expect(old.starred()).toEqual([])

    const host = mac({ memo: 'mine', memoPages: ['two'] }, [0])
    host.memos.writeFromAfar('s1', ['theirs', 'mine', 'two'], ['mine', 'two'])
    expect(host.starred()).toEqual(['mine'])

    const viewer = mac({ memo: 'x', memoPages: ['y'], remote: REMOTE as never, hostMemo: { base: ['x', 'y'] } }, [0])
    viewer.memos.take('mini', new Map([['s1', ['new', 'x', 'y']]]))
    expect(viewer.starred()).toEqual(['x'])
    // the page deleted here while the other Mac added one, and the page left was edited
    viewer.memos.write('s1', ['y2'], { seen: ['x', 'y'], edit: readMemoEdit(['x', 'y'], ['y2'], [1]) })
    expect(viewer.starred(), `merged: ${viewer.pages().join(' | ')}`).not.toContain('y2')
    await viewer.memos.settled('s1')

    const crossed = mac({ memo: 'x', memoPages: ['y'], remote: REMOTE as never, hostMemo: { base: ['x', 'y'] } }, [0])
    crossed.memos.take('mini', new Map([['s1', ['x', 'y', 'z']]]))
    crossed.memos.write('s1', ['written over', 'y'], { seen: ['x', 'y'], edit: readMemoEdit(['x', 'y'], ['written over', 'y'], [0, 1]) })
    expect(crossed.pages()).toEqual(['written over', 'y', 'z'])
    expect(crossed.starred()).toEqual(['written over'])
    await crossed.memos.settled('s1')
    expect(crossed.sent.join(), 'the star stays on this Mac').not.toMatch(/star/i)
    expect(crossed.sent.length).toBeGreaterThan(0)
})

test('T1584 the star is set on the page the window shows, and the memo itself is stored as before', () => {
    const m = mac({ memo: 'one', memoPages: ['two'] })
    expect(m.memos.star('s1', ['one', 'two'], 1, true)).toEqual({ pages: ['one', 'two'], at: [1] })
    expect(m.now()).toMatchObject({ memo: 'one', memoPages: ['two'] })
    expect(m.memos.star('s1', ['two', 'three'], 0, true), 'a window behind: still that page').toEqual({ pages: ['one', 'two'], at: [1] })
    expect(m.memos.star('s1', ['not here'], 0, true), 'no such page').toEqual({ pages: ['one', 'two'], at: [1] })
    expect(m.memos.star('s1', ['one', 'two'], 1, false)).toEqual({ pages: ['one', 'two'], at: [] })
    expect(m.now()).not.toHaveProperty('memoStars')
    expect(m.memos.star('gone', ['one'], 0, true)).toBeNull()
    for (const memoStars of [null, 'x', { pages: ['one'] }, { pages: [1], at: [0] }, { pages: ['one', 'two'], at: [7, -1, 'x'] }]) {
        m.edit((session) => Object.assign(session, { memoStars }))
        expect(m.starred(), JSON.stringify(memoStars)).toEqual([])
    }
})

test('T1584 closed, saved late, starred there and opened again', () => {
    const data: Record<string, unknown> = {}
    const closed = new ClosedMemos({ store: { get: (key) => data[key], set: (key, value) => { data[key] = value } } })
    const session = { id: 's1', name: 'x', memo: '', memoPages: ['one', ' ', 'two'] } as unknown as TerminalSession
    putStarredPages(session, [1, 3])
    closed.keep(session, 'W')
    expect(closed.of('s1')).toMatchObject({ pages: ['one', 'two'], starred: [0, 1] })
    const seen = ['', 'one', ' ', 'two']
    const late = ['', ' ', 'two, typed at the end']
    closed.lateSave('s1', late, readMemoEdit(seen, late, [0, 2, 3]))
    expect(closed.of('s1')).toMatchObject({ pages: ['two, typed at the end'], starred: [0] })
    expect(closed.star('s1', ['two, typed at the end'], 0, false)).toMatchObject({ at: [] })
    expect(closed.of('s1')).not.toHaveProperty('starred')
    closed.star('s1', ['two, typed at the end'], 0, true)
    expect(closed.star('never', ['x'], 0, true)).toBeNull()
    const again = {} as TerminalSession
    putMemoPages(again, closed.of('s1')!.pages)
    putStarredPages(again, closed.of('s1')!.starred!)
    expect(starredPagesIn(again)).toEqual([0])
    // an older build wrote the list: it drops what it does not know, never moves it
    data.closedMemos = [{ sessionId: 's1', name: 'x', folder: 'W', pages: ['a', '', 'b'], closedAt: 1, starred: [2, 9] }]
    expect(closed.of('s1')).toMatchObject({ pages: ['a', 'b'], starred: [1] })
})

test('T1584 the marked page emptied, written anew and closed before the save: the star is on the new words', () => {
    const data: Record<string, unknown> = {}
    const store = { get: (key: string) => data[key], set: (key: string, value: unknown) => { data[key] = value } }
    const closed = new ClosedMemos({ store })
    const close = (id: string, pages: string[], at: number[]): void => {
        const session = { id, name: id, memo: pages[0], memoPages: pages.slice(1) } as unknown as TerminalSession
        putStarredPages(session, at)
        closed.keep(session, 'W')
    }
    const save = (id: string, seen: string[], pages: string[], from: number[]): void => {
        expect(closed.lateSave(id, pages, readMemoEdit(seen, pages, from))).toBe(true)
    }
    close('a', ['one', ''], [1])
    expect(closed.of('a')).not.toHaveProperty('starred')
    save('a', ['one', ''], ['one', 'written anew'], [0, 1])
    expect(closed.of('a')).toMatchObject({ pages: ['one', 'written anew'], starred: [1] })
    save('a', ['one', 'written anew'], ['', 'written anew, and more'], [0, 1])
    expect(closed.of('a')).toMatchObject({ pages: ['written anew, and more'], starred: [0] })

    close('only', [''], [0])
    save('only', [''], ['its first words'], [0])
    expect(closed.of('only')).toMatchObject({ pages: ['its first words'], starred: [0] })

    // unmarked on the closed card, or deleted there: a save that comes later brings nothing back
    closed.star('a', ['written anew, and more'], 0, false)
    save('a', ['', 'written anew, and more'], ['', 'written anew, and more, late'], [0, 1])
    expect(closed.of('a')).not.toHaveProperty('starred')
    closed.star('a', ['written anew, and more, late'], 0, true)
    save('a', ['', 'written anew, and more, late'], ['', 'late again'], [0, 1])
    expect(closed.of('a')).toMatchObject({ pages: ['late again'], starred: [0] })
    closed.remove('only')
    expect(closed.lateSave('only', ['its first words, late'], readMemoEdit(['its first words'], ['its first words, late'], [0]))).toBe(false)
    expect(closed.of('only')).toBeNull()
})

test('T1584 the end of a session taken back: the star is there, also after a save that came late', () => {
    const session = { id: 's1', name: 'x', memo: 'one', memoPages: ['two'] } as unknown as TerminalSession
    putStarredPages(session, [1])
    const data: Record<string, unknown> = { workspaces: [{ id: 'w', name: 'W', path: '/w', sessions: [session] }] }
    const memos = new HostMemos({ workspaces: () => [], save: () => undefined, changed: () => undefined, sending: () => undefined, send: async () => { throw new Error('no') } })
    const ended = new EndedSessions({
        store: { get: (key) => structuredClone(data[key]), set: (key, value) => { data[key] = structuredClone(value) } },
        enabled: () => true, close: () => undefined, setRelationsAside: () => undefined, bringRelationsBack: () => undefined,
        writeMemo: (one, pages, seen, edit) => memos.writeInto(one, pages, seen, edit), restored: () => undefined, changed: () => undefined, waitMs: 60_000
    })
    ended.end('w', 's1')
    ended.saveMemo('s1', 'other words', [], ['one', 'two'], readMemoEdit(['one', 'two'], ['other words'], [1]))
    expect(ended.undo('s1')).toBe(true)
    const back = (data.workspaces as Workspace[])[0].sessions[0]
    expect(back.memo).toBe('other words')
    expect(starredPagesIn(back)).toEqual([0])
})

test('T1584 only the starred pages: which one shows, and finding among them', () => {
    const pages = ['pay Monday', 'mail', 'pay Friday']
    expect(matchingPage(pages, 1, '', [0, 2])).toBe(0)
    expect(matchingPage(pages, 2, '', [0, 2])).toBe(2)
    expect(matchingPage(pages, 1, 'pay', [2])).toBe(2)
    expect(matchingPage(pages, 0, 'friday', [0, 2])).toBe(2)
    expect(importantPages({ pages: ['a', ' ', 'b'], starred: [1, 2] }), 'an emptied page has nothing to show').toEqual([2])
    const workspaces = [{ id: 'w', name: 'W', path: '/w', sessions: [{ id: 's', name: 'S', memo: 'a', memoPages: ['b'] }] }] as unknown as Workspace[]
    expect(memoCardsOf(workspaces, [], () => ['a', 'b'], null, () => [1])[0].starred).toEqual([1])
})
