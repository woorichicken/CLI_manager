import { test, expect } from '@playwright/test'
import { ENDED_SESSIONS_KEY, EndedSessions } from '../../src/main/EndedSessions'
import type { EndedSessionRow } from '../../src/shared/endedSessions'
import type { TerminalSession, Workspace } from '../../src/shared/types'

/** T1506 — Undo is pressed while the settings file cannot be read or written (decision 0036): the session is not ended. */

const WAIT_MS = 40
const past = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, WAIT_MS * 3))

interface World {
    data: Record<string, unknown>
    ended: EndedSessions
    /** Writes of these keys fail, as on a full disk. */
    failing: Set<string>
    /** The settings file is not there (every key is undefined), or it is broken (every read and write throws). */
    unreadable?: 'missing' | 'broken'
    closed: string[]
    restored: string[]
    /** The workspace the window is told for each of them. */
    restoredTo: string[]
    relationsBack: string[]
    rows: EndedSessionRow[]
    ids(): string[]
}

function world(data: Record<string, unknown> = { workspaces: [{ id: 'w', name: 'w', path: '/w', sessions: ['a', 'b', 'c'].map((id) => ({ id, name: id })) }] }): World {
    const workspaces = (): Workspace[] => data.workspaces as Workspace[]
    const store = {
        get: (key: string) => {
            if (w.unreadable === 'broken') throw new SyntaxError('Unexpected end of JSON input')
            return w.unreadable || data[key] === undefined ? undefined : JSON.parse(JSON.stringify(data[key]))
        },
        set: (key: string, value: unknown) => {
            if (w.unreadable === 'broken') throw new SyntaxError('Unexpected end of JSON input')
            if (w.failing.has(key)) throw new Error('ENOSPC: no space left on device')
            data[key] = JSON.parse(JSON.stringify(value))
        }
    }
    const w: World = {
        data, failing: new Set(), closed: [], restored: [], restoredTo: [], relationsBack: [], rows: [],
        ids: () => workspaces().flatMap((x) => x.sessions.map((s) => s.id)),
        ended: new EndedSessions({
            store,
            enabled: () => true,
            close: (id) => {
                w.closed.push(id)
                store.set('workspaces', workspaces().map((x) => ({ ...x, sessions: x.sessions.filter((s) => s.id !== id) })))
            },
            setRelationsAside: () => {},
            bringRelationsBack: (session: TerminalSession) => w.relationsBack.push(session.id),
            writeMemo: () => {},
            restored: ({ session, workspaceId }) => {
                w.restored.push(session.id)
                w.restoredTo.push(workspaceId)
            },
            changed: (rows) => { w.rows = rows },
            waitMs: WAIT_MS
        })
    }
    return w
}

const fillDisk = (w: World): void => { for (const key of ['workspaces', ENDED_SESSIONS_KEY]) w.failing.add(key) }

test('T1506 the session is not ended when the time is up, the band is told, and Undo works once it can be written', async () => {
    const w = world()
    w.ended.end('w', 'b')
    expect(w.rows).toMatchObject([{ sessionId: 'b' }])
    expect(w.rows[0].undoFailed).toBeUndefined()
    fillDisk(w)
    try { w.ended.undo('b') } catch { /* what the window gets is the next line */ }
    expect(w.rows).toMatchObject([{ sessionId: 'b', name: 'b', undoFailed: true }])
    await past()
    expect(w.closed).toEqual([])
    expect(w.ended.holds('b')).toBe(true)
    w.failing.clear()
    expect(w.ended.undo('b')).toBe(true)
    expect([w.ids(), w.restored, w.relationsBack, w.rows, w.data[ENDED_SESSIONS_KEY]]).toEqual([['a', 'b', 'c'], ['b'], ['b'], [], []])
    await past()
    expect(w.closed).toEqual([])
})

test('T1506 quitting puts it back instead of ending it, and still ends the others that wait', () => {
    const w = world()
    w.ended.end('w', 'a')
    w.ended.end('w', 'b')
    fillDisk(w)
    try { w.ended.undo('b') } catch { /* as above */ }
    w.failing.clear()
    w.ended.finishAll()
    expect([w.closed, w.ids()]).toEqual([['a'], ['b', 'c']])
})

test('T1506 the app died after a failed Undo that another ending wrote down: the next start puts it back', () => {
    const before = world()
    before.ended.end('w', 'b')
    before.failing.add('workspaces')
    try { before.ended.undo('b') } catch { /* as above */ }
    before.failing.clear()
    before.ended.end('w', 'c')
    const after = world(JSON.parse(JSON.stringify(before.data)))
    after.ended.recover()
    expect([after.closed, after.ids(), after.data[ENDED_SESSIONS_KEY]]).toEqual([['c'], ['a', 'b'], []])
    before.ended.finishAll()
})

test('T1506 the session was put back but not taken off the waiting list: it is shown, and never ended', async () => {
    const w = world()
    w.ended.end('w', 'b')
    w.failing.add(ENDED_SESSIONS_KEY)
    try { w.ended.undo('b') } catch { /* as above */ }
    w.failing.clear()
    expect([w.ids(), w.restored, w.rows]).toEqual([['a', 'b', 'c'], ['b'], []])
    await past()
    w.ended.finishAll()
    expect(w.closed).toEqual([])
})

const folder = (id: string, more: Partial<Workspace> = {}): Workspace => ({ id, name: id, path: `/${id}`, createdAt: 1, sessions: [{ id: `${id}1`, name: `${id}1` } as TerminalSession], ...more })

/** `w1` of the workspace `w` waits after an Undo that failed. */
function failedUndo(workspaces: Workspace[]): World {
    const w = world({ workspaces })
    w.ended.end('w', 'w1')
    w.failing.add('workspaces')
    try { w.ended.undo('w1') } catch { /* as above */ }
    w.failing.clear()
    return w
}
const without = (w: World, ...ids: string[]): void => { w.data.workspaces = (w.data.workspaces as Workspace[]).filter((x) => !ids.includes(x.id)) }
const lists = (w: World): Record<string, string[]> => Object.fromEntries((w.data.workspaces as Workspace[]).map((x) => [x.id, x.sessions.map((s) => s.id)]))

test('T1506 its workspace went after the failed Undo: it goes on in another one, by the next press, by quitting or by the next start', () => {
    const start = (): World => failedUndo([folder('w'), folder('v')])
    const goesOn = (w: World): void => {
        expect([w.closed, lists(w), w.ended.ids(), w.data[ENDED_SESSIONS_KEY]]).toEqual([[], { v: ['w1', 'v1'] }, [], []])
        expect(w.restored).toEqual(['w1'])
    }

    const pressed = start()
    const kept = pressed.data.workspaces
    // the settings file could not be read: the workspace may still be there
    pressed.data.workspaces = undefined
    expect(pressed.ended.undo('w1')).toBe(false)
    expect([pressed.closed, pressed.ended.ids()]).toEqual([[], ['w1']])
    pressed.data.workspaces = kept
    without(pressed, 'w')
    // the disk is full again: the band stays, and the next press does it
    pressed.failing.add('workspaces')
    expect(pressed.ended.undo('w1')).toBe(false)
    expect(pressed.rows).toMatchObject([{ sessionId: 'w1', undoFailed: true }])
    pressed.failing.clear()
    expect(pressed.ended.undo('w1')).toBe(true)
    // the window puts it where it is stored
    expect([pressed.rows, pressed.restoredTo]).toEqual([[], ['v']])
    goesOn(pressed)

    const quit = start()
    without(quit, 'w')
    quit.ended.finishAll()
    goesOn(quit)

    const died = start()
    died.ended.saveMemo('w1', 'written down with the failed Undo')
    without(died, 'w')
    const next = world(JSON.parse(JSON.stringify(died.data)))
    next.ended.recover()
    goesOn(next)
})

test('T1506 the workspace it goes on in: the parent of a worktree, else one the sidebar always shows, else any; with none left it is ended', () => {
    const hidden = [
        folder('play', { isPlayground: true }), folder('tree', { parentWorkspaceId: 'v' }),
        folder('ai', { aiRegistration: { client: 'api', since: 1, ephemeral: true } })
    ]
    const cases: Array<[Workspace[], string[], string]> = [
        [[...hidden, folder('v'), folder('repo'), folder('w', { parentWorkspaceId: 'repo' })], ['w'], 'repo'],
        [[...hidden, folder('v'), folder('repo'), folder('w', { parentWorkspaceId: 'repo' })], ['w', 'repo'], 'v'],
        [[...hidden, folder('home', { isHome: true }), folder('v'), folder('w')], ['w'], 'home'],
        [[...hidden, folder('w')], ['w'], 'play']
    ]
    for (const [workspaces, gone, to] of cases) {
        const w = failedUndo(workspaces)
        without(w, ...gone)
        expect(w.ended.undo('w1')).toBe(true)
        expect([w.restoredTo, w.closed]).toEqual([[to], []])
        expect(lists(w)[to]).toContain('w1')
    }
    const none = failedUndo([folder('w')])
    without(none, 'w')
    expect(none.ended.undo('w1')).toBe(false)
    expect([none.closed, none.ended.ids(), none.rows, none.data[ENDED_SESSIONS_KEY]]).toEqual([['w1'], [], [], []])
})

for (const unreadable of ['missing', 'broken'] as const) {
    test(`T1506 the settings file is ${unreadable} when Undo is pressed: the band is told, nothing ends when the time is up, and the time, the next press or quitting puts it back`, async () => {
        const again = world()
        again.ended.end('w', 'b')
        again.unreadable = unreadable
        expect(again.ended.undo('b')).toBe(false)
        // it can be read again before the time is up
        again.unreadable = undefined
        await past()
        expect([again.closed, again.ids(), again.restored, again.rows]).toEqual([[], ['a', 'b', 'c'], ['b'], []])

        const w = world()
        w.ended.end('w', 'b')
        w.unreadable = unreadable
        expect(w.ended.undo('b')).toBe(false)
        expect(w.rows).toMatchObject([{ sessionId: 'b', undoFailed: true }])
        await past()
        expect([w.closed, w.ended.ids()]).toEqual([[], ['b']])
        // not at the next press either, nor when quitting
        expect(w.ended.undo('b')).toBe(false)
        w.ended.finishAll()
        expect([w.closed, w.ended.ids()]).toEqual([[], ['b']])
        w.unreadable = undefined
        expect(w.ended.undo('b')).toBe(true)
        expect([w.closed, w.ids(), w.restored, w.rows]).toEqual([[], ['a', 'b', 'c'], ['b'], []])

        const quit = world()
        quit.ended.end('w', 'b')
        quit.unreadable = unreadable
        quit.ended.undo('b')
        quit.unreadable = undefined
        quit.ended.finishAll()
        expect([quit.closed, quit.ids()]).toEqual([[], ['a', 'b', 'c']])
    })
}

for (const [what, breakIt] of [
    ['cannot be written', fillDisk],
    ['is broken', (w: World): void => { w.unreadable = 'broken' }]
] as const) {
    test(`T1506 the app can quit while the settings file ${what}, and the next start ends what waited`, async () => {
        const w = world()
        w.ended.end('w', 'a')
        w.ended.end('w', 'b')
        breakIt(w)
        expect(() => w.ended.finishAll()).not.toThrow()
        w.unreadable = undefined
        w.failing.clear()
        const next = world(w.data)
        next.ended.recover()
        expect(next.closed.sort()).toEqual(['a', 'b'])
        expect(next.ids()).toEqual(['c'])
    })
}

test('T1506 one session that cannot be ended when the app quits does not keep the others from it', async () => {
    const w = world()
    w.ended.end('w', 'a')
    w.ended.end('w', 'b')
    const finish = w.ended.finish.bind(w.ended)
    w.ended.finish = (id) => {
        if (id === 'a') throw new Error('ENOSPC: no space left on device')
        finish(id)
    }
    w.ended.finishAll()
    expect(w.closed).toEqual(['b'])
    w.ended.finish = finish
    w.ended.finishAll()
    expect(w.closed).toEqual(['b', 'a'])
})
