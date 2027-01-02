import { test, expect } from '@playwright/test'
import { ClosedMemos } from '../../src/main/ClosedMemos'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { HostMemos, MEMO_SEND_MAX_BYTES } from '../../src/main/HostMemos'
import type { TerminalSession, Workspace } from '../../src/shared/types'
import { closedMemoCards, memoCardsOf, type MemoCardItem } from '../../src/renderer/src/utils/memoCards'
import { lastMemoWriteSeq, memoTimeOf, noteMemoWrite } from '../../src/renderer/src/utils/memoWrites'
import { MEMO_ORDERS, orderMemos } from '../../src/renderer/src/utils/memoOrder'

/** T2280 — the Memos tab's Sort, and when a memo was last edited: kept from every way a memo is written, never made up. */

const card = (sessionId: string, name: string, editedAt?: number): MemoCardItem => ({ sessionId, workspaceId: 'w', name, folder: 'W', pages: ['x'], starred: [], editedAt })
const ids = (items: MemoCardItem[]): string => items.map((item) => item.sessionId).join(' ')

test('T2280 the orders: what is not known comes last, in the order the sidebar has', () => {
    expect(MEMO_ORDERS.map(({ label }) => label)).toEqual(['Sidebar order', 'Recently edited', 'Name', 'Recently viewed'])
    const items = [card('a', 'Plan 10'), card('b', 'plan 2', 5), card('c', '가'.normalize('NFD')), card('d', '나', 9), card('e', 'Alpha')]
    expect(ids(orderMemos(items, 'sidebar', ['e']))).toBe('a b c d e')
    expect(ids(orderMemos(items, 'edited', ['e']))).toBe('d b a c e')
    expect(ids(orderMemos(items, 'name', []))).toBe('e b a c d')
    expect(ids(orderMemos(items, 'viewed', ['gone', 'd', 'a']))).toBe('d a b c e')
    expect(ids(items), 'the list given is left alone').toBe('a b c d e')
})

function mac(sessions: Array<Partial<TerminalSession>>, send?: (memo: { pages: string[]; base: string[]; editedAt?: number }) => unknown) {
    let workspaces = [{ id: 'w', name: 'W', sessions: sessions.map((s) => ({ name: 'x', ...s })) }] as unknown as Workspace[]
    const clock = { now: 100 }
    const told: string[] = []
    const memos = new HostMemos({
        workspaces: () => structuredClone(workspaces), save: (next) => { workspaces = structuredClone(next) }, changed: (_w, session) => { told.push(session.id) }, sending: () => undefined, now: () => clock.now,
        send: async (_t, _id, memo) => {
            if (!send) throw new Error('off')
            send(memo)
            return { status: 200, body: Buffer.from('{"ok":true}') }
        }
    })
    return { memos, clock, told, now: (id = 's'): TerminalSession => workspaces[0].sessions.find((s) => s.id === id)! }
}

test('T2280 an edit is dated by its words: not by a star, nor by saving what was there', () => {
    const m = mac([{ id: 's', memo: 'old', memoPages: ['two'] }])
    m.memos.star('s', ['old', 'two'], 0, true)
    m.memos.write('s', ['old', 'two'])
    expect(m.now().memoEditedAt, 'written before this was kept: not known').toBeUndefined()
    m.memos.write('s', ['old', 'two more'])
    expect(m.now().memoEditedAt).toBe(100)
    m.clock.now = 200
    m.memos.star('s', ['old', 'two more'], 1, true)
    m.memos.write('s', ['old', 'two more', ''])
    expect(m.now().memoEditedAt).toBe(100)
    m.memos.write('s', ['from the phone'], { tell: true })
    expect(m.now().memoEditedAt).toBe(200)
    m.clock.now = 300
    const waiting = { id: 'z', memo: 'a' } as TerminalSession
    m.memos.writeInto(waiting, ['b'])
    expect(waiting.memoEditedAt, 'a session whose end waits').toBe(300)
})

test('T2280 another Mac\'s memo has that Mac\'s time; one that does not say leaves it unknown', () => {
    const remote = { host: 'mini', via: 'daemon' } as TerminalSession['remote']
    const m = mac([{ id: 's', remote }, { id: 'old', remote }, { id: 'mine', remote, memo: 'same', hostMemo: { base: ['same'] }, memoEditedAt: 40 }])
    const look = (pages: string, at?: number): void => m.memos.take('mini', new Map([['s', [pages]], ['old', ['there before']], ['mine', ['same']]]), new Map(at ? [['s', at]] : []))
    look('theirs', 50)
    expect([m.now().memoEditedAt, m.now('old').memoEditedAt, m.now('mine').memoEditedAt]).toEqual([50, undefined, 40])
    const saves = m.told.length
    look('theirs', 50)
    expect(m.told.length, 'nothing new, nothing saved').toBe(saves)
    look('theirs', 60)
    expect(m.now().memoEditedAt, 'the same words, dated later: edited and put back').toBe(60)
    look('newer words')
    expect(m.now().memoEditedAt, 'changed there, and that Mac is too old to say when').toBeUndefined()
})

test('T2280 written while the other Mac was away: it gets the time of the writing, and no time still to come', async () => {
    const host = mac([{ id: 's', memo: 'a' }])
    host.clock.now = 900
    const here = mac([{ id: 's', remote: { host: 'mini', via: 'daemon' } as TerminalSession['remote'], memo: 'a', hostMemo: { base: ['a'] } }], (memo) => host.memos.writeFromAfar('s', memo.pages, memo.base, memo.editedAt))
    here.memos.write('s', ['b'])
    await here.memos.settled('s')
    expect([host.now().memo, host.now().memoEditedAt]).toEqual(['b', 100])
    host.memos.writeFromAfar('s', ['c'], ['b'], 5000)
    expect(host.now().memoEditedAt, 'a clock that is ahead').toBe(900)
    host.clock.now = 950
    host.memos.writeFromAfar('s', ['d'], ['c'])
    expect(host.now().memoEditedAt, 'an app that does not say').toBe(950)
})

test('T2280 a closed memo keeps its time, and an edit that comes late dates it', () => {
    const data: Record<string, unknown> = {}
    const clock = { now: 500 }
    const closed = new ClosedMemos({ store: { get: (key) => data[key], set: (key, value) => { data[key] = value } }, now: () => clock.now })
    closed.keep({ id: 's', name: 'S', memo: 'words', memoEditedAt: 30 }, 'W')
    closed.keep({ id: 'u', name: 'U', memo: 'undated' }, 'W')
    expect([closed.of('s')?.editedAt, closed.of('u')?.editedAt]).toEqual([30, undefined])
    closed.star('s', ['words'], 0, true)
    closed.lateSave('s', ['words'])
    expect(closed.of('s')?.editedAt).toBe(30)
    clock.now = 600
    closed.lateSave('s', ['words typed on'])
    expect(closed.of('s')?.editedAt).toBe(600)
    clock.now = 700
    const later = new ClosedMemos({ store: { get: (key) => data[key], set: (key, value) => { data[key] = value } }, now: () => clock.now })
    later.lateSave('s', ['edited again'], { seen: ['words typed on'], pages: ['edited again'], from: [0] })
    expect(later.of('s')?.editedAt, 'past the ones closed lately').toBe(700)
    data.closedMemos = [{ sessionId: 'x', name: 'X', folder: 'W', pages: ['p'], closedAt: 1, editedAt: 'soon' }]
    expect(later.of('x')).not.toHaveProperty('editedAt')
    expect(closedMemoCards([{ sessionId: 'x', name: 'X', folder: 'W', pages: ['p'], closedAt: 1, editedAt: 7 }])[0].editedAt).toBe(7)
})

test('T2280 the time goes between Macs with the memo, and only a time that is one', () => {
    let workspaces = [{ id: 'w', name: 'W', path: '/w', sessions: [{ id: 's1', name: 'x', memo: 'a', memoEditedAt: 70 }, { id: 's2', name: 'y', memo: 'b' }] }] as unknown as Workspace[]
    const service = new ControlApiService({
        store: { get: (key: string) => (key === 'workspaces' ? structuredClone(workspaces) : undefined), set: (_k: string, next: Workspace[]) => { workspaces = next } },
        terminals: { events: { on: () => undefined }, hasTerminal: () => false }, mirror: new Proxy({}, { get: () => () => false }), hookStatus: () => null, broadcast: () => undefined
    } as unknown as ControlApiDeps)
    const [dated, undated] = service.listHostMetadata()
    expect(dated.sharedMemoAt).toBe(70)
    expect(undated).not.toHaveProperty('sharedMemoAt')
    service.writeMemoFromAnotherMac('s1', { pages: ['c'], base: ['a'], editedAt: 80 }, 'host-sessions@Mac', true)
    expect(workspaces[0].sessions[0].memoEditedAt).toBe(80)
    const before = Date.now()
    service.writeMemoFromAnotherMac('s1', { pages: ['d'], base: ['c'], editedAt: 'x' }, 'host-sessions@Mac', true)
    expect(workspaces[0].sessions[0].memoEditedAt).toBeGreaterThanOrEqual(before)
    expect(memoCardsOf(workspaces, [], () => ['p'])[1].editedAt).toBeUndefined()
})

test('T2280 what a window saves is dated as main dates it: by the words', () => {
    noteMemoWrite('w', ['a', ''], 'pad', ['a'])
    expect(memoTimeOf('w'), 'a page with nothing on it').toBeUndefined()
    const before = Date.now()
    noteMemoWrite('w', ['b'], 'page', ['a'])
    const edited = memoTimeOf('w')!
    expect(edited.editedAt).toBeGreaterThanOrEqual(before)
    noteMemoWrite('w', ['b', ' '], 'pad', ['b'])
    expect(memoTimeOf('w')).toBe(edited)
    expect(lastMemoWriteSeq()).toBeGreaterThan(edited.seq)
})

test('T2280 opened again just as a late save dates the closed memo anew: the same words are not kept twice', async () => {
    const data: Record<string, unknown> = {}
    const clock = { now: 1 }
    const closed = new ClosedMemos({ store: { get: (key) => data[key], set: (key, value) => { data[key] = value } }, now: () => clock.now++ })
    const talk = { conversationId: 'c' }
    const close = (): void => closed.keep({ id: 's', name: 'S', memo: 'words', cliSessionId: 'c' }, 'W')
    const open = (meanwhile: () => void) => closed.openWith(talk, async (readMemo) => { readMemo(); meanwhile(); return { terminalStarted: true } })
    close()
    await open(() => { closed.lateSave('s', ['words!']); closed.lateSave('s', ['words']) })
    expect(closed.list()).toEqual([])
    close()
    await open(() => { closed.lateSave('s', ['words and more']) })
    expect(closed.list().map(({ pages }) => pages), 'other words are').toEqual([['words and more']])
})

test('T2280 a memo that just fits what a Mac reads of one call still goes, without its time', async () => {
    const room = MEMO_SEND_MAX_BYTES - Buffer.byteLength(JSON.stringify({ pages: [''], base: [''] }))
    let workspaces = [{ id: 'w', name: 'W', path: '/w', sessions: [{ id: 's', name: 'x', remote: { host: 'mini', via: 'daemon', hostOwned: true }, hostMemo: { base: [''] } }] }] as unknown as Workspace[]
    const bodies: Buffer[] = []
    const service = new ControlApiService({
        store: { get: (key: string) => (key === 'workspaces' ? structuredClone(workspaces) : undefined), set: (_k: string, next: Workspace[]) => { workspaces = next } },
        terminals: { events: { on: () => undefined }, hasTerminal: () => false }, mirror: new Proxy({}, { get: () => () => false }), hookStatus: () => null, broadcast: () => undefined,
        remoteHosts: () => [{ id: 'h', name: 'Mini', target: 'mini', enabled: true, runsCliManager: true, createdAt: 1 }],
        remoteApi: async (_d: string, _n: string, request: { body: Buffer }) => { bodies.push(request.body); return { status: 200, headers: {}, body: Buffer.from('{"ok":true}') } }
    } as unknown as ControlApiDeps)
    service.saveWindowMemo('s', 'short')
    await expect.poll(() => bodies.length).toBe(1)
    expect(JSON.parse(bodies[0].toString())).toMatchObject({ pages: ['short'], editedAt: workspaces[0].sessions[0].memoEditedAt })
    workspaces[0].sessions[0].hostMemo = { base: [''] }
    service.saveWindowMemo('s', 'x'.repeat(room))
    await expect.poll(() => bodies.length).toBe(2)
    expect(bodies[1].length).toBe(MEMO_SEND_MAX_BYTES)
    expect(JSON.parse(bodies[1].toString())).not.toHaveProperty('editedAt')
    await expect.poll(() => workspaces[0].sessions[0].hostMemo).not.toHaveProperty('tooLong')
})
