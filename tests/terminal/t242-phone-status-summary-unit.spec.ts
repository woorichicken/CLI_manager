import { test, expect } from '@playwright/test'
import { countStates, listLines, treeLines, NO_FOLDER_PART, type ListLine } from '../../src/renderer/src/phone/sessionListLines'
import type { PhoneSession, PhoneSessionState, PhoneSessionsResponse } from '../../src/shared/phone'

/**
 * T242 — the phone list's status summary, unit (agent visualisation ②, the backlog's phone gap). No Electron.
 * `countStates` counts waiting · error · done · working over the listed sessions (idle · exited · stopped and
 * threads left out). `listLines(data, folded, filter)` keeps only that state's rows, a heading only where rows
 * remain (count = what the filter left), the pinned line only where pinned rows remain; a folded folder's heading
 * says how many of its sessions wait. `treeLines(data, filter)` keeps a row as deep as its kept ancestors.
 */

function s(id: string, state: PhoneSessionState, extra: Partial<PhoneSession> = {}): PhoneSession {
    return { id, name: id, workspaceId: 'w', workspaceName: 'w', agent: null, state, ...extra }
}

const DATA: PhoneSessionsResponse = {
    sessions: [
        s('a1', 'waiting', { sessionFolderId: 'fa', pinned: true }),
        s('a2', 'idle', { sessionFolderId: 'fa' }),
        s('a3', 'waiting', { sessionFolderId: 'fa' }),
        s('b1', 'working', { sessionFolderId: 'fb' }),
        s('b2', 'done', { sessionFolderId: 'fb' }),
        s('n1', 'error', { pinned: true }),
        s('n2', 'waiting'),
        s('n3', 'exited'),
        s('n4', 'stopped'),
        // a thread waiting: not a row, not counted
        s('t1', 'waiting', { sessionFolderId: 'fa', thread: true })
    ],
    sessionFolders: [{ id: 'fa', name: 'Alpha' }, { id: 'fb', name: 'Beta' }]
}
const ids = (lines: ListLine[]) => lines.flatMap((l) => (l.kind === 'row' ? [l.session.id] : []))
const headings = (lines: ListLine[]) => lines.flatMap((l) => (l.kind === 'folder' ? [{ title: l.title, count: l.count, waiting: l.waiting }] : []))
const dividers = (lines: ListLine[]) => lines.flatMap((l) => (l.kind === 'divider' ? [l.key] : []))

test('T242 unit: the summary counts the listed sessions in four states — idle, exited, stopped and threads are not counted', () => {
    expect(countStates(DATA)).toEqual({ waiting: 3, error: 1, done: 1, working: 1 })
    expect(countStates({ sessions: [s('x', 'idle'), s('y', 'exited'), s('z', 'stopped')], sessionFolders: [] })).toEqual({ waiting: 0, error: 0, done: 0, working: 0 })
    expect(countStates({ sessions: [], sessionFolders: [] })).toEqual({ waiting: 0, error: 0, done: 0, working: 0 })
})

test('T242 unit: a filter keeps that state\'s rows, headings only where rows remain, pinned lines only between kept rows', () => {
    // unfiltered: as before (T173)
    expect(ids(listLines(DATA))).toEqual(['a1', 'a2', 'a3', 'b1', 'b2', 'n1', 'n2', 'n3', 'n4'])
    expect(listLines(DATA, new Set(), null)).toEqual(listLines(DATA))

    const waiting = listLines(DATA, new Set(), 'waiting')
    expect(ids(waiting)).toEqual(['a1', 'a3', 'n2'])
    // Beta has no waiting session: no heading; the counts are what the filter left
    expect(headings(waiting)).toEqual([
        { title: 'Alpha', count: 2, waiting: 0 },
        { title: 'No folder', count: 1, waiting: 0 }
    ])
    // Alpha's pinned a1 then a3: one line between; «No folder»'s pinned n1 is filtered out, so no line there
    expect(dividers(waiting)).toEqual(['divider-fa'])

    expect(ids(listLines(DATA, new Set(), 'done'))).toEqual(['b2'])
    expect(headings(listLines(DATA, new Set(), 'done')).map((h) => h.title)).toEqual(['Beta'])
    const error = listLines(DATA, new Set(), 'error')
    expect(ids(error)).toEqual(['n1'])
    // a pinned row alone: no line under it
    expect(dividers(error)).toEqual([])

    // nothing in that state: no lines at all
    const none: PhoneSessionsResponse = { sessions: [s('x', 'idle', { sessionFolderId: 'fa' }), s('y', 'working')], sessionFolders: DATA.sessionFolders }
    expect(listLines(none, new Set(), 'waiting')).toEqual([])
    // without session folders: rows only
    expect(listLines({ sessions: [s('x', 'waiting'), s('y', 'idle')], sessionFolders: [] }, new Set(), 'waiting').map((l) => l.kind)).toEqual(['row'])
})

test('T242 unit: a folded folder\'s heading says how many of its sessions wait; an open one and none waiting say nothing', () => {
    const folded = listLines(DATA, new Set(['fa', 'fb', NO_FOLDER_PART]))
    expect(ids(folded)).toEqual([])
    expect(headings(folded)).toEqual([
        // the thread t1 is not counted
        { title: 'Alpha', count: 3, waiting: 2 },
        { title: 'Beta', count: 2, waiting: 0 },
        { title: 'No folder', count: 4, waiting: 1 }
    ])
    // open folders: no waiting on the heading (the rows show it)
    expect(headings(listLines(DATA)).map((h) => h.waiting)).toEqual([0, 0, 0])
    // filtered and folded: the heading is kept with the filtered count, and its rows stay folded
    const filteredFolded = listLines(DATA, new Set(['fa']), 'waiting')
    expect(ids(filteredFolded)).toEqual(['n2'])
    expect(headings(filteredFolded)[0]).toEqual({ title: 'Alpha', count: 2, waiting: 2 })
})

test('T242 unit: a filtered Tree keeps a row as deep as its kept ancestors; «Not in a tree» only with rows on both sides', () => {
    const tree: PhoneSessionsResponse = {
        sessions: [
            s('lead', 'idle'), s('w1', 'waiting'), s('h1', 'waiting'), s('w2', 'working'), s('h2', 'waiting'),
            s('lead2', 'waiting'), s('w3', 'waiting'), s('loose', 'waiting'), s('loose2', 'idle'), s('th', 'waiting', { thread: true })
        ],
        sessionFolders: [],
        tree: {
            rows: [
                { id: 'lead', depth: 0 }, { id: 'w1', depth: 1 }, { id: 'h1', depth: 2 }, { id: 'w2', depth: 1 }, { id: 'h2', depth: 2 },
                { id: 'lead2', depth: 0 }, { id: 'w3', depth: 1 }
            ],
            unlinked: ['loose', 'loose2', 'th']
        }
    }
    const depths = (lines: ListLine[] | null) => (lines ?? []).flatMap((l) => (l.kind === 'row' ? [`${l.session.id}:${l.depth}`] : l.kind === 'folder' ? [l.title] : []))
    // unfiltered: main's depths, untouched
    expect(depths(treeLines(tree))).toEqual(['lead:0', 'w1:1', 'h1:2', 'w2:1', 'h2:2', 'lead2:0', 'w3:1', 'Not in a tree', 'loose:0', 'loose2:0'])
    expect(depths(treeLines(tree, 'waiting'))).toEqual([
        // the idle lead goes: w1 to the edge, h1 under it; w2 (working) goes: h2 to the edge
        'w1:0', 'h1:1', 'h2:0',
        // a waiting lead keeps its waiting child under it
        'lead2:0', 'w3:1',
        'Not in a tree', 'loose:0'
    ])
    expect(depths(treeLines(tree, 'done'))).toEqual([])
    // only unlinked rows left: no «Not in a tree» heading over them
    const onlyLoose = { ...tree, sessions: tree.sessions.map((x) => (x.id === 'loose2' ? { ...x, state: 'error' as const } : x)) }
    expect(depths(treeLines(onlyLoose, 'error'))).toEqual(['loose2:0'])
    // no tree sent (the Mac's «Show Session Tree» off): null, filter or not
    expect(treeLines({ sessions: [], sessionFolders: [] }, 'waiting')).toBeNull()
})
