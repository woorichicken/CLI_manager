import { test, expect } from '@playwright/test'
import { boardStateOf, phoneBoardGroups } from '../../src/renderer/src/phone/phoneBoard'
import { statusBoard } from '../../src/renderer/src/utils/board'
import type { PhoneSession, PhoneSessionState, PhoneSessionsResponse } from '../../src/shared/phone'

/**
 * T244 — the phone Board's groups (agent visualisation r3), without Electron: the phone's list
 * (`/api/phone/sessions`) placed into the Mac Board's Status columns — Needs you · Done, not seen · Working · Idle,
 * same words, same order, waiting before error inside Needs you, the list's order otherwise. `stopped` and `exited`
 * sit with Idle (the Mac Board's fallback for a session with no status); reply threads and Autocron's background
 * sessions (`thread`) are left out as the list leaves them out. Empty groups are still there, with no sessions.
 *
 * Fails on the code before this change: phone/phoneBoard.ts does not exist.
 */

function session(id: string, state: PhoneSessionState, extra: Partial<PhoneSession> = {}): PhoneSession {
    return { id, name: `name ${id}`, workspaceId: 'w', workspaceName: 'ws', agent: 'claude', state, ...extra }
}

function response(sessions: PhoneSession[]): PhoneSessionsResponse {
    return { sessions, sessionFolders: [] }
}

const shape = (data: PhoneSessionsResponse) => phoneBoardGroups(data).map((group) => [group.key, group.title, group.sessions.map((s) => s.id)])

test('T244 unit: the four groups in the Mac Board order and words, each placed by its state', () => {
    const data = response([
        session('i1', 'idle'),
        session('w1', 'working'),
        session('e1', 'error', { error: 'API Error: Connection dropped' }),
        session('d1', 'done'),
        session('q1', 'waiting', { question: 'Proceed?' }),
        session('w2', 'working'),
        session('q2', 'waiting')
    ])
    expect(shape(data)).toEqual([
        // waiting before error, then the list's order
        ['needs', 'Needs you', ['q1', 'q2', 'e1']],
        ['done', 'Done, not seen', ['d1']],
        ['working', 'Working', ['w1', 'w2']],
        ['idle', 'Idle', ['i1']]
    ])
})

test('T244 unit: the same columns as the Mac Board for the same sessions and states', () => {
    const sessions = [session('a', 'waiting'), session('b', 'done'), session('c', 'idle'), session('d', 'error'), session('e', 'working'), session('f', 'waiting')]
    const mac = statusBoard(sessions.map((s) => s.id), (id) => sessions.find((s) => s.id === id)!.state as 'waiting')
    expect(phoneBoardGroups(response(sessions)).map((g) => ({ key: g.key, title: g.title, ids: g.sessions.map((s) => s.id) }))).toEqual(
        mac.map((column) => ({ key: column.key, title: column.title, ids: column.ids }))
    )
})

test('T244 unit: stopped and exited go to Idle with the idle sessions, in the list order', () => {
    expect(boardStateOf('stopped')).toBe('idle')
    expect(boardStateOf('exited')).toBe('idle')
    for (const state of ['working', 'waiting', 'error', 'done', 'idle'] as const) expect(boardStateOf(state)).toBe(state)
    const groups = phoneBoardGroups(response([session('s1', 'stopped'), session('i1', 'idle'), session('x1', 'exited')]))
    expect(groups.find((g) => g.key === 'idle')!.sessions.map((s) => s.id)).toEqual(['s1', 'i1', 'x1'])
    // the row keeps the phone's own state for its dot and words
    expect(groups.find((g) => g.key === 'idle')!.sessions.map((s) => s.state)).toEqual(['stopped', 'idle', 'exited'])
})

test('T244 unit: threads and background sessions are not on the Board, as they are not in the list', () => {
    const groups = phoneBoardGroups(response([session('q1', 'waiting'), session('t1', 'waiting', { thread: true }), session('t2', 'working', { thread: true }), session('w1', 'working')]))
    expect(groups.flatMap((g) => g.sessions.map((s) => s.id))).toEqual(['q1', 'w1'])
    expect(groups.find((g) => g.key === 'needs')!.sessions).toHaveLength(1)
})

test('T244 unit: empty groups stay, with nothing in them; no sessions at all gives four empty groups', () => {
    const one = phoneBoardGroups(response([session('w1', 'working')]))
    expect(one.map((g) => [g.key, g.sessions.length])).toEqual([['needs', 0], ['done', 0], ['working', 1], ['idle', 0]])
    const none = phoneBoardGroups(response([]))
    expect(none.map((g) => g.sessions.length)).toEqual([0, 0, 0, 0])
    expect(none.map((g) => g.title)).toEqual(['Needs you', 'Done, not seen', 'Working', 'Idle'])
})
