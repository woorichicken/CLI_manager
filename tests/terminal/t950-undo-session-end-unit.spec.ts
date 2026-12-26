import { putMemoPages } from '../../src/shared/hostMemo'
import { test, expect } from '@playwright/test'
import { ENDED_SESSIONS_KEY, EndedSessions } from '../../src/main/EndedSessions'
import { SessionRelations, SESSION_RELATIONS_KEY } from '../../src/main/SessionRelations'
import { restoreSessionTab } from '../../src/shared/sessionTabs'
import type { EndedSessionRow, RestoredSession } from '../../src/shared/endedSessions'
import type { SessionRelation, TerminalSession, Workspace } from '../../src/shared/types'

/**
 * T950 — «끝낸 세션을 10~20초 안에 되돌리기» (5b9c8949, decision 0036), without Electron: the end is held back, everything
 * reads the session as gone meanwhile, and Undo puts the record, its place and its pairs back as they were. `close`
 * stands in for ControlApiService.closeSession: it reads the session from the store, drops it and forgets its pairs.
 */

const WAIT_MS = 60

interface World {
    data: Record<string, unknown>
    ended: EndedSessions
    pairs: SessionRelations
    closed: TerminalSession[]
    restored: RestoredSession[]
    rows: EndedSessionRow[][]
    /** Writes of this key fail, as on a full disk. */
    failing: string | null
    ids(workspace?: string): string[]
    shown(): string[]
}

const session = (id: string, extra: Partial<TerminalSession> = {}): TerminalSession => ({ id, name: id, cwd: '/', type: 'regular', ...extra }) as TerminalSession

function world(sessions: Record<string, TerminalSession[]>, relations: SessionRelation[] = [], options: { on?: boolean; data?: Record<string, unknown> } = {}): World {
    const data: Record<string, unknown> = options.data ?? {
        workspaces: Object.entries(sessions).map(([id, list]) => ({ id, name: id, path: `/${id}`, sessions: list })),
        [SESSION_RELATIONS_KEY]: relations
    }
    const store = {
        get: (key: string) => (data[key] === undefined ? undefined : JSON.parse(JSON.stringify(data[key]))),
        set: (key: string, value: unknown) => {
            if (w?.failing === key) throw new Error('ENOSPC: no space left on device')
            data[key] = JSON.parse(JSON.stringify(value))
        }
    }
    const pairs = new SessionRelations(store)
    const workspaces = (): Workspace[] => data.workspaces as Workspace[]
    const present = (): Set<string> => new Set(workspaces().flatMap((w) => w.sessions).map((s) => s.id))
    const w: World = {
        data, pairs, closed: [], restored: [], rows: [], failing: null,
        ids: (workspace) => workspaces().filter((x) => !workspace || x.id === workspace).flatMap((x) => x.sessions.map((s) => s.id)),
        shown: () => pairs.list().map((r) => `${r.from}>${r.to}@${r.at}`).sort(),
        ended: new EndedSessions({
            store,
            enabled: () => options.on !== false,
            close: (id) => {
                const found = workspaces().flatMap((x) => x.sessions).find((s) => s.id === id)
                if (!found) throw new Error(`close: ${id} is not stored`)
                w.closed.push(found)
                store.set('workspaces', workspaces().map((x) => ({ ...x, sessions: x.sessions.filter((s) => s.id !== id) })))
                pairs.forget(id, { present: present() })
            },
            setRelationsAside: (id) => pairs.setAside(id, present()),
            bringRelationsBack: (s) => {
                pairs.bringBack(present())
                if (s.bot) pairs.noteBotSession(s.id, `bot:${s.bot}`, present())
            },
            writeMemo: (session, pages) => putMemoPages(session, pages),
            restored: (r) => w.restored.push(r),
            changed: (rows) => w.rows.push(rows),
            waitMs: WAIT_MS
        })
    }
    return w
}
const opened = (from: string, to: string, at: number, extra: Partial<SessionRelation> = {}): SessionRelation => ({ from, to, kind: 'opened', at, ...extra })
const past = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, WAIT_MS * 3))

test.describe('T950 an ended session waits, and Undo puts it back', () => {
    for (const key of [ENDED_SESSIONS_KEY, 'workspaces']) {
        test(`the end could not be written (${key}): the session goes on, and quitting later does not end it`, async () => {
            const w = world({ w: [session('a'), session('b'), session('c')] }, [opened('a', 'b', 1), opened('b', 'c', 2)])
            w.failing = key
            expect(() => w.ended.end('w', 'b')).toThrow('ENOSPC')
            w.failing = null
            expect(w.ids()).toEqual(['a', 'b', 'c'])
            expect([w.ended.holds('b'), w.ended.rows()]).toEqual([false, []])
            await past()
            w.ended.finishAll()
            expect(w.closed).toEqual([])
            expect(w.shown()).toEqual(['a>b@1', 'b>c@2'])
            // the next try is an ordinary one
            expect(w.ended.end('w', 'b')).toBe(true)
            expect(w.ids()).toEqual(['a', 'c'])
            w.ended.finishAll()
        })
    }

    test('its relations could not be written: closed for good after that, what hung under it goes to what it hung under', () => {
        const w = world({ w: [session('a'), session('b'), session('c')] }, [opened('a', 'b', 1), opened('b', 'c', 2)])
        w.failing = SESSION_RELATIONS_KEY
        expect(() => w.ended.end('w', 'b')).toThrow('ENOSPC')
        w.failing = null
        expect(w.ids()).toEqual(['a', 'b', 'c'])
        expect([w.ended.holds('b'), w.ended.rows()]).toEqual([false, []])
        expect(w.shown()).toEqual(['a>b@1', 'b>c@2'])
        w.pairs.forget('b', { present: new Set(['a', 'c']) })
        expect(w.shown()).toEqual(['a>c@2'])
    })

    test('switched off, or a session that is not there: nothing waits and nothing changes', () => {
        const off = world({ w: [session('a')] }, [], { on: false })
        expect(off.ended.end('w', 'a')).toBe(false)
        const on = world({ w: [session('a')] })
        expect(on.ended.end('w', 'nope')).toBe(false)
        expect(on.ended.end('other', 'a')).toBe(false)
        for (const x of [off, on]) {
            expect(x.ids()).toEqual(['a'])
            expect(x.data[ENDED_SESSIONS_KEY]).toBeUndefined()
        }
    })

    test('it leaves the list at once and is closed only when the wait is over', async () => {
        const w = world({ w: [session('a'), session('b')] })
        expect(w.ended.end('w', 'a')).toBe(true)
        expect(w.ids()).toEqual(['b'])
        expect(w.closed).toEqual([])
        expect(w.ended.rows()).toMatchObject([{ sessionId: 'a', name: 'a' }])
        await past()
        expect(w.closed.map((s) => s.id)).toEqual(['a'])
        expect(w.ids()).toEqual(['b'])
        expect(w.data[ENDED_SESSIONS_KEY]).toEqual([])
        expect(w.rows.at(-1)).toEqual([])
        expect(w.ended.undo('a')).toBe(false)
    })

    test('Undo: the same record in the same place, and it is never closed', async () => {
        const kept = session('b', { memo: 'note', cliSessionId: 'c-1', sessionFolderId: 'f', isPinned: true })
        const w = world({ w: [session('a'), kept, session('c')] })
        w.ended.end('w', 'b')
        expect(w.ended.undo('b')).toBe(true)
        expect(w.ids()).toEqual(['a', 'b', 'c'])
        expect(w.restored).toEqual([{ workspaceId: 'w', session: kept, order: ['a', 'b', 'c'] }])
        await past()
        expect(w.closed).toEqual([])
        expect(w.data[ENDED_SESSIONS_KEY]).toEqual([])
    })

    for (const [ends, undos] of [['bc', 'bc'], ['bc', 'cb'], ['cb', 'bc'], ['cb', 'cb'], ['abcd', 'dbca'], ['dcba', 'acbd'], ['bdac', 'cabd']]) {
        test(`several ended ${ends}, taken back ${undos}: the old order`, () => {
            const w = world({ w: ['a', 'b', 'c', 'd'].map((id) => session(id)) })
            for (const id of ends) w.ended.end('w', id)
            for (const id of undos) expect(w.ended.undo(id)).toBe(true)
            expect(w.ids()).toEqual(['a', 'b', 'c', 'd'])
        })
    }

    test('its pairs: the child goes to the grandparent at once, Undo brings each pair back, the end is the ordinary one', async () => {
        const relations = [opened('one', 'two', 1), opened('two', 'three', 2, { kind: 'manual' }), opened('two', 'gone', 3, { dismissed: true }), opened('two', 'thread', 4, { anchor: { turnTs: '2026-12-23T00:00:00.000Z' } })]
        const all = ['one', 'two', 'three', 'gone', 'thread'].map((id) => session(id))
        const w = world({ w: all }, relations)
        w.ended.end('w', 'two')
        expect(w.shown()).toEqual(['one>thread@4', 'one>three@2'])
        w.ended.undo('two')
        const byPair = (list: SessionRelation[]): SessionRelation[] => [...list].sort((a, b) => a.at - b.at)
        expect(byPair(w.data[SESSION_RELATIONS_KEY] as SessionRelation[])).toEqual(relations)

        const plain = world({ w: all }, relations)
        plain.pairs.forget('two', { present: new Set(['one', 'three', 'gone', 'thread']) })
        w.ended.end('w', 'two')
        await past()
        expect(byPair(w.data[SESSION_RELATIONS_KEY] as SessionRelation[])).toEqual(byPair(plain.data[SESSION_RELATIONS_KEY] as SessionRelation[]))
    })

    test('a bot: what hung under its session is there again after Undo', () => {
        const w = world({ w: [session('bot', { bot: 'june' } as Partial<TerminalSession>), session('kid')] }, [opened('bot', 'kid', 7)])
        w.pairs.noteBotSession('bot', 'bot:june', new Set(['bot', 'kid']))
        w.ended.end('w', 'bot')
        expect(w.shown()).toEqual([])
        w.ended.undo('bot')
        expect(w.shown()).toEqual(['bot>kid@7'])
    })

    test('quitting ends all that waits, a workspace going ends its own, a bot being opened ends its own', () => {
        const w = world({ w: [session('a'), session('b', { bot: 'june' } as Partial<TerminalSession>)], v: [session('c')] })
        for (const [ws, id] of [['w', 'a'], ['w', 'b'], ['v', 'c']]) w.ended.end(ws, id)
        expect([w.ended.holdsWorkspace('v'), w.ended.holdsWorkspace('x')]).toEqual([true, false])
        w.ended.finishWhere((_s, workspaceId) => workspaceId === 'v')
        expect(w.closed.map((s) => s.id)).toEqual(['c'])
        w.ended.finishWhere((s) => s.bot === 'june')
        expect(w.closed.map((s) => s.id)).toEqual(['c', 'b'])
        w.ended.finishAll()
        expect(w.closed.map((s) => s.id)).toEqual(['c', 'b', 'a'])
        expect(w.ended.rows()).toEqual([])
    })

    test('a memo saved after the session left the list comes back with it, or goes with the ordinary close', async () => {
        const w = world({ w1: [session('a', { memo: 'old', memoPages: ['two'] }), session('b')] })
        expect(w.ended.saveMemo('a', 'nobody waits')).toBe(false)
        w.ended.end('w1', 'a')
        expect(w.ended.saveMemo('a', 'typed last')).toBe(true)
        w.ended.undo('a')
        expect(w.restored[0].session).toMatchObject({ memo: 'typed last', memoPages: ['two'] })
        w.ended.end('w1', 'a')
        w.ended.saveMemo('a', 'typed again', [])
        w.ended.finish('a')
        expect(w.closed[0].memo).toBe('typed again')
        expect(w.closed[0].memoPages).toBeUndefined()
    })

    test('its workspace went meanwhile: no Undo, and the end still runs', () => {
        const w = world({ w: [session('a')], v: [session('c')] })
        w.ended.end('w', 'a')
        w.data.workspaces = (w.data.workspaces as Workspace[]).filter((x) => x.id !== 'w')
        expect(w.ended.undo('a')).toBe(false)
        w.ended.finish('a')
        expect(w.closed.map((s) => s.id)).toEqual(['a'])
        expect(w.ids()).toEqual(['c'])
    })

    test('the app died while it waited: the next start ends it, and only it', () => {
        const before = world({ w: [session('a'), session('b')] }, [opened('a', 'b', 1)])
        before.ended.end('w', 'a')
        const data = JSON.parse(JSON.stringify(before.data)) as Record<string, unknown>
        before.ended.finishAll()

        const after = world({}, [], { data })
        after.ended.recover()
        expect(after.closed.map((s) => s.id)).toEqual(['a'])
        expect(after.ids()).toEqual(['b'])
        expect(after.data[ENDED_SESSIONS_KEY]).toEqual([])

        // died between the two writes: the session is still listed, so it never left
        const half = world({}, [], { data: { workspaces: [{ id: 'w', name: 'w', path: '/', sessions: [session('a')] }], [ENDED_SESSIONS_KEY]: data[ENDED_SESSIONS_KEY] } })
        half.ended.recover()
        expect([half.closed, half.ids(), half.data[ENDED_SESSIONS_KEY]]).toEqual([[], ['a'], []])
    })

    test('another Mac\'s own session says it runs on there', () => {
        const w = world({ w: [session('a', { remote: { host: 'mini', via: 'daemon', hostOwned: true } } as Partial<TerminalSession>), session('b')] })
        w.ended.end('w', 'a')
        w.ended.end('w', 'b')
        expect(w.ended.rows().map((r) => r.runsOn)).toEqual([true, undefined])
        w.ended.finishAll()
    })

    test('the tab comes back in its place, a preview as a preview', () => {
        const tabs = { ids: ['a', 'c'], activeId: 'a', previewIds: [] }
        expect(restoreSessionTab(tabs, 'b', ['a'], false)).toEqual({ ids: ['a', 'b', 'c'], activeId: 'a', previewIds: [] })
        expect(restoreSessionTab(tabs, 'b', ['a', 'c'], true)).toEqual({ ids: ['a', 'c', 'b'], activeId: 'a', previewIds: ['b'] })
        expect(restoreSessionTab(tabs, 'c', [], true)).toBe(tabs)
    })
})
