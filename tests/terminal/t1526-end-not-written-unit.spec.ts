import { test, expect } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { ENDED_SESSIONS_KEY, EndedSessions } from '../../src/main/EndedSessions'
import { InboxStore, INBOX_KEY } from '../../src/main/InboxStore'
import { RecentSessions, RECENT_SESSIONS_KEY } from '../../src/main/RecentSessions'
import { SessionRelations, SESSION_RELATIONS_KEY } from '../../src/main/SessionRelations'
import { SessionTabs } from '../../src/main/SessionTabs'
import { SESSION_TABS_KEY } from '../../src/shared/sessionTabs'
import type { EndedSessionRow, RestoredSession } from '../../src/shared/endedSessions'
import type { TerminalSession, Workspace } from '../../src/shared/types'

/**
 * T1526 — the time of an ended session is up while the settings cannot be read or written (decision 0036): it goes on, the
 * band is told, and it is ended when they can be. After an Undo that failed it is put back then, not ended.
 */

const WAIT_MS = 40
const rounds = (count: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, WAIT_MS * count + WAIT_MS / 2))

/** What is wrong with the settings: neither list can be written · only the waiting list · the file is not there · it is broken. */
type Trouble = 'full' | 'second write' | 'missing' | 'broken'
const TROUBLES: Trouble[] = ['full', 'second write', 'missing', 'broken']

interface World {
    data: Record<string, unknown>
    store: { get(key: string): unknown; set(key: string, value: unknown): void }
    ended: EndedSessions
    trouble?: Trouble
    closed: string[]
    /** The record each of them had as it was closed. */
    closedAs: TerminalSession[]
    restored: RestoredSession[]
    rows: EndedSessionRow[]
    /** The window hears that a session is back; its band still shows the row. */
    onRestored?: () => void
    ids(): string[]
}

const seed = (): Record<string, unknown> => ({
    workspaces: ['w', 'v'].map((id) => ({ id, name: id, path: `/${id}`, sessions: (id === 'w' ? ['a', 'b', 'c'] : ['d']).map((s) => ({ id: s, name: s })) }))
})

function world(data = seed()): World {
    const workspaces = (): Workspace[] => data.workspaces as Workspace[]
    const store = {
        get: (key: string) => {
            if (w.trouble === 'broken') throw new SyntaxError('Unexpected end of JSON input')
            return w.trouble === 'missing' || data[key] === undefined ? undefined : JSON.parse(JSON.stringify(data[key]))
        },
        set: (key: string, value: unknown) => {
            if (w.trouble === 'broken') throw new SyntaxError('Unexpected end of JSON input')
            if (w.trouble === 'full' || (w.trouble === 'second write' && key === ENDED_SESSIONS_KEY)) throw new Error('ENOSPC: no space left on device')
            data[key] = JSON.parse(JSON.stringify(value))
        }
    }
    const w: World = {
        data, store, closed: [], closedAs: [], restored: [], rows: [],
        ids: () => workspaces().flatMap((x) => x.sessions.map((s) => s.id)),
        ended: new EndedSessions({
            store,
            enabled: () => true,
            close: (id) => {
                if (!w.ids().includes(id)) throw new Error(`close: ${id} is not stored`)
                w.closed.push(id)
                w.closedAs.push(workspaces().flatMap((x) => x.sessions).find((s) => s.id === id)!)
                store.set('workspaces', workspaces().map((x) => ({ ...x, sessions: x.sessions.filter((s) => s.id !== id) })))
            },
            setRelationsAside: () => {},
            bringRelationsBack: () => {},
            writeMemo: () => {},
            restored: (restored) => {
                w.restored.push(restored)
                w.onRestored?.()
            },
            changed: (rows) => { w.rows = rows },
            waitMs: WAIT_MS
        })
    }
    return w
}

/** What a timer throws reaches nobody: in the app it is an uncaught error of the main process. */
async function uncaughtDuring(run: () => Promise<void>): Promise<unknown[]> {
    const caught: unknown[] = []
    const others = process.listeners('uncaughtException')
    process.removeAllListeners('uncaughtException')
    process.on('uncaughtException', (error) => caught.push(error))
    try {
        await run()
    } finally {
        process.removeAllListeners('uncaughtException')
        for (const listener of others) process.on('uncaughtException', listener)
    }
    return caught
}

/** `b` was ended, and the settings are in trouble when its time is up. */
async function timeIsUp(trouble: Trouble): Promise<{ w: World; uncaught: unknown[] }> {
    const w = world()
    w.ended.end('w', 'b')
    w.trouble = trouble
    return { w, uncaught: await uncaughtDuring(() => rounds(2)) }
}

for (const trouble of TROUBLES) {
    test(`T1526 ${trouble}: the session is not ended and the band says so; it is ended once, as soon as it can be`, async () => {
        const { w, uncaught } = await timeIsUp(trouble)
        expect(uncaught).toEqual([])
        expect(w.closed).toEqual([])
        expect(w.rows).toMatchObject([{ sessionId: 'b', name: 'b', endFailed: true }])
        expect(w.ended.holds('b')).toBe(true)
        w.trouble = undefined
        await rounds(2)
        expect([w.closed, w.ids(), w.rows, w.data[ENDED_SESSIONS_KEY]]).toEqual([['b'], ['a', 'c', 'd'], [], []])
    })

    test(`T1526 ${trouble}: Undo keeps it, pressed when it can be put back or before that`, async () => {
        const { w } = await timeIsUp(trouble)
        w.trouble = undefined
        expect(w.ended.undo('b')).toBe(true)
        expect(w.restored).toMatchObject([{ workspaceId: 'w', order: ['a', 'b', 'c'] }])
        expect(w.restored[0].later).toBeUndefined()

        const { w: early } = await timeIsUp(trouble === 'second write' ? 'full' : trouble)
        expect(early.ended.undo('b')).toBe(false)
        expect(early.rows).toMatchObject([{ sessionId: 'b', undoFailed: true }])
        expect(early.rows[0].endFailed).toBeUndefined()
        early.trouble = undefined
        await rounds(2)
        for (const x of [w, early]) expect([x.closed, x.ids(), x.rows, x.data[ENDED_SESSIONS_KEY]]).toEqual([[], ['a', 'b', 'c', 'd'], [], []])
    })
}

for (const trouble of ['full', 'missing', 'broken'] as const) {
    test(`T1526 ${trouble} when Undo was pressed: it is put back by itself, so that an app that dies later does not end it`, async () => {
        const w = world()
        w.ended.end('w', 'b')
        w.trouble = trouble
        expect(w.ended.undo('b')).toBe(false)
        await rounds(2)
        expect([w.closed, w.ended.ids()]).toEqual([[], ['b']])
        w.trouble = undefined
        await rounds(2)
        expect([w.closed, w.ids(), w.rows]).toEqual([[], ['a', 'b', 'c', 'd'], []])
        // the window must not bring it to the screen under what the person does by now
        expect(w.restored).toMatchObject([{ workspaceId: 'w', later: true }])
        const next = world(JSON.parse(JSON.stringify(w.data)))
        next.ended.recover()
        expect([next.closed, next.ids()]).toEqual([[], ['a', 'b', 'c', 'd']])
    })
}

for (const pressed of ['before', 'while', 'after'] as const) {
    test(`T1526 Undo is pressed once more ${pressed} it is put back by itself: it is in the list once, and the window hears of it once`, async () => {
        const w = world()
        w.ended.end('w', 'b')
        w.trouble = 'full'
        expect(w.ended.undo('b')).toBe(false)
        w.trouble = undefined
        const answers: boolean[] = []
        const press = (): void => { answers.push(w.ended.undo('b')) }
        if (pressed === 'before') press()
        if (pressed === 'while') w.onRestored = press
        await rounds(2)
        if (pressed === 'after') press()
        await rounds(2)
        expect(answers).toEqual([pressed === 'before'])
        expect(w.restored.map(({ session, later }) => [session.id, later === true])).toEqual([['b', pressed !== 'before']])
        expect([w.closed, w.ids(), w.rows, w.data[ENDED_SESSIONS_KEY]]).toEqual([[], ['a', 'b', 'c', 'd'], [], []])
    })
}

/** Everything of `b`'s record that can be written while it is listed and still waits. */
const WRITTEN = {
    name: 'renamed', memo: 'typed meanwhile', memoPages: ['page 2'], isPinned: true, role: 'lead', tags: ['batch'], sessionFolderId: 'f', putAway: 'b',
    cliSessionId: 'conversation-2', cliToolName: 'claude', cliCommand: 'claude --model opus', initialCommand: 'claude'
}
const listed = (w: World): Workspace => (w.data.workspaces as Workspace[]).find((x) => x.sessions.some((s) => s.id === 'b'))!

/** Its end was half written: `b` is listed again, and waits. */
const HALF_ENDED: Array<[string, () => Promise<World>]> = [
    ['as its time was up', async () => (await timeIsUp('second write')).w],
    ['at the next start', async () => {
        const before = world()
        before.ended.end('w', 'b')
        const after = world(JSON.parse(JSON.stringify(before.data)))
        before.ended.finishAll()
        after.trouble = 'second write'
        after.ended.recover()
        return after
    }]
]
for (const [when, halfEnded] of HALF_ENDED) {
    for (const undone of [false, true]) {
        test(`T1526 half ended ${when}, then ${undone ? 'Undo' : 'ended'}: what was written into the session meanwhile stays`, async () => {
            const w = await halfEnded()
            expect([w.ids(), w.ended.ids()]).toEqual([['a', 'b', 'c', 'd'], ['b']])
            const workspace = listed(w)
            // moved in the list too
            workspace.sessions = [workspace.sessions[1], workspace.sessions[0], workspace.sessions[2]]
            Object.assign(workspace.sessions[0], WRITTEN)
            w.trouble = undefined
            if (undone) {
                expect(w.ended.undo('b')).toBe(true)
                expect(w.restored).toMatchObject([{ workspaceId: 'w', order: ['b', 'a', 'c'], session: { id: 'b', ...WRITTEN } }])
                expect(listed(w).sessions[0]).toMatchObject({ id: 'b', ...WRITTEN })
            }
            await rounds(2)
            if (!undone) expect(w.closedAs).toMatchObject([{ id: 'b', ...WRITTEN }])
            expect([w.closed, w.ids(), w.rows, w.data[ENDED_SESSIONS_KEY]]).toEqual([undone ? [] : ['b'], undone ? ['b', 'a', 'c', 'd'] : ['a', 'c', 'd'], [], []])
        })

        test(`T1526 half ended ${when} and ended elsewhere since, then ${undone ? 'Undo' : 'the time is up'}: it does not come back and is not ended twice`, async () => {
            const w = await halfEnded()
            const workspace = listed(w)
            workspace.sessions = workspace.sessions.filter((s) => s.id !== 'b')
            w.trouble = undefined
            if (undone) expect(w.ended.undo('b')).toBe(false)
            await rounds(2)
            expect([w.closed, w.restored, w.ids(), w.rows, w.data[ENDED_SESSIONS_KEY]]).toEqual([[], [], ['a', 'c', 'd'], [], []])
        })
    }
}

test('T1526 half ended, and its workspace went since: Undo still puts it into another one', async () => {
    const { w } = await timeIsUp('second write')
    w.trouble = undefined
    w.data.workspaces = (w.data.workspaces as Workspace[]).filter((x) => x.id !== 'w')
    expect(w.ended.undo('b')).toBe(true)
    expect([w.closed, w.ids()]).toEqual([[], ['b', 'd']])
})

const ENDED_HERE: Array<[string, (w: World) => void]> = [
    ['a new session of its conversation opened', (w) => w.ended.finishWhere((session) => session.id === 'b')],
    ['its workspace was removed', (w) => {
        w.ended.finishWhere((_session, workspaceId) => workspaceId === 'w')
        w.data.workspaces = (w.data.workspaces as Workspace[]).filter((x) => x.id !== 'w')
    }]
]
for (const [how, endIt] of ENDED_HERE) {
    test(`T1526 after an Undo that failed, ${how}: the session is ended, and does not come back by itself or at the next start`, async () => {
        const w = world()
        w.ended.end('w', 'b')
        w.trouble = 'full'
        expect(w.ended.undo('b')).toBe(false)
        w.trouble = undefined
        endIt(w)
        const left = w.ids()
        expect([w.closed, left.includes('b')]).toEqual([['b'], false])
        await rounds(3)
        const next = world(JSON.parse(JSON.stringify(w.data)))
        next.ended.recover()
        for (const x of [w, next]) expect([x.ids(), x.restored, x.rows, x.data[ENDED_SESSIONS_KEY]]).toEqual([left, [], [], []])
        expect([w.closed, next.closed]).toEqual([['b'], []])
    })
}

test('T1526 its workspace went after the band said that it goes on: Undo puts it into another one', async () => {
    const { w } = await timeIsUp('full')
    w.trouble = undefined
    w.data.workspaces = (w.data.workspaces as Workspace[]).filter((x) => x.id !== 'w')
    expect(w.ended.undo('b')).toBe(true)
    expect([w.closed, w.ids()]).toEqual([[], ['b', 'd']])
})

test('T1526 no workspace is left after an Undo that failed: it does not end by itself', async () => {
    const w = world()
    w.ended.end('w', 'b')
    w.trouble = 'full'
    w.ended.undo('b')
    w.trouble = undefined
    w.data.workspaces = []
    await rounds(3)
    expect([w.closed, w.rows.map((r) => r.undoFailed)]).toEqual([[], [true]])
    w.data.workspaces = seed().workspaces
})

test('T1526 a new session of its conversation is about to open: refused while it cannot be ended, and nothing is lost', async () => {
    const { w } = await timeIsUp('missing')
    expect(() => w.ended.finishWhere((s) => s.id === 'b')).toThrow('could not be read')
    expect([w.closed, w.ended.ids()]).toEqual([[], ['b']])
    w.trouble = undefined
    w.ended.finishWhere((s) => s.id === 'b')
    expect([w.closed, w.ended.ids()]).toEqual([['b'], []])
})

test('T1526 the next start cannot write either: the app starts, the band says so, and what waited is ended when it can be', async () => {
    const before = world()
    before.ended.end('w', 'a')
    before.ended.end('w', 'b')
    const after = world(JSON.parse(JSON.stringify(before.data)))
    before.ended.finishAll()
    after.trouble = 'full'
    expect(() => after.ended.recover()).not.toThrow()
    expect(after.ended.rows()).toMatchObject([{ sessionId: 'a', endFailed: true }, { sessionId: 'b', endFailed: true }])
    after.trouble = undefined
    await rounds(2)
    expect([after.closed.sort(), after.ids(), after.data[ENDED_SESSIONS_KEY]]).toEqual([['a', 'b'], ['c', 'd'], []])
})

/** The ids main keeps things for at a start, as src/main/index.ts puts them together. */
function idsAtStart(w: World): Set<string> {
    const source = fs.readFileSync(path.resolve(__dirname, '../../src/main/index.ts'), 'utf8')
    const expression = /const existingSessionIds = (new Set\([\s\S]*?\n {4}\))/.exec(source)![1].replace(' as Workspace[] | undefined', '')
    return new Function('store', 'endedSessions', `return ${expression}`)(w.store, w.ended) as Set<string>
}
/** What a start does before there is a window. */
function starts(w: World): void {
    w.ended.recover()
    const ids = idsAtStart(w)
    for (const kept of [new SessionRelations(w.store), new RecentSessions(w.store), new SessionTabs(w.store), new InboxStore(w.store)]) kept.prune(ids)
}

test('T1526 the next start cannot write: nothing it tidies up before there is a window throws; a start that can write tidies up', async () => {
    const before = world({
        ...seed(),
        [RECENT_SESSIONS_KEY]: ['b', 'a'],
        [SESSION_TABS_KEY]: { ids: ['a', 'b'], activeId: 'a', previewIds: [] },
        [SESSION_RELATIONS_KEY]: [{ from: 'a', to: 'b', kind: 'opened', at: 1 }],
        [INBOX_KEY]: [{ id: 'i', sessionId: 'b', kind: 'question', text: 'which one?', at: Date.now(), client: 'cli' }]
    })
    before.ended.end('w', 'b')
    const saved = JSON.parse(JSON.stringify(before.data))
    before.ended.finishAll()

    const full = world(JSON.parse(JSON.stringify(saved)))
    full.trouble = 'full'
    expect(() => starts(full)).not.toThrow()
    expect(full.data).toEqual(saved)

    for (const data of [full.data, saved]) {
        const next = world(JSON.parse(JSON.stringify(data)))
        starts(next)
        expect([next.closed, next.ids(), next.data[ENDED_SESSIONS_KEY]]).toEqual([['b'], ['a', 'c', 'd'], []])
        expect([next.data[RECENT_SESSIONS_KEY], (next.data[SESSION_TABS_KEY] as { ids: string[] }).ids, next.data[SESSION_RELATIONS_KEY], next.data[INBOX_KEY]]).toEqual([['a'], ['a'], [], []])
    }
    full.trouble = undefined
    full.ended.finishAll()
})

test('T1526 quitting while it cannot be ended: nothing throws, the others end, and the next start ends it', async () => {
    const { w } = await timeIsUp('full')
    expect(() => w.ended.finishAll()).not.toThrow()
    expect(w.ended.ids()).toEqual(['b'])
    w.trouble = undefined
    const next = world(JSON.parse(JSON.stringify(w.data)))
    next.ended.recover()
    expect([next.closed, next.ids()]).toEqual([['b'], ['a', 'c', 'd']])
})
