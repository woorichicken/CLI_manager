import { test, expect } from '@playwright/test'
import {
    BOARD_STATE_ORDER,
    countStates,
    defaultBoardDisplay,
    filterLeadBoard,
    formatAgo,
    leadBoard,
    leadIndex,
    matchesBoardFilter,
    nodeIndex,
    parseBoardDisplay,
    parseBoardGroup,
    shortSessionId,
    splitMore,
    statusBoard,
    subProgress,
    treeFromRows,
    urgencyOf,
    type BoardTreeRow
} from '../../src/renderer/src/utils/board'
import type { SessionScreenState } from '../../src/shared/types'

/**
 * T230 — the Board tab's pure parts (agent visualisation ③), without Electron: lanes from the sidebar's session
 * forest, card order (waiting > error > done > working > idle, a quiet card whose helper waits counts as waiting),
 * the Status columns and 「+N more」, ↳ finished/all, the eye menu's saved value read defensively, the filters.
 *
 * Fails on the code before this change: utils/board.ts does not exist.
 */

// The mock's shape (review-agent-viz mock.html): a chief, three leads, one worker with a helper; two loose sessions.
const ROWS: BoardTreeRow[] = [
    { id: 'chief', depth: 0 },
    { id: 'L1', depth: 1 },
    { id: 'w11', depth: 2 },
    { id: 'w12', depth: 2 },
    { id: 'w13', depth: 2 },
    { id: 'L2', depth: 1 },
    { id: 'w21', depth: 2 },
    { id: 'w21a', depth: 3 },
    { id: 'w22', depth: 2 },
    { id: 'L3', depth: 1 }
]
const STATES: Record<string, SessionScreenState> = {
    chief: 'idle', L1: 'working', w11: 'done', w12: 'working', w13: 'waiting',
    L2: 'idle', w21: 'idle', w21a: 'waiting', w22: 'error', L3: 'idle',
    x1: 'idle', x2: 'working', x3: 'waiting'
}
const stateOf = (id: string): SessionScreenState => STATES[id] ?? 'idle'

test.describe('T230 board — lanes', () => {
    test('a chief goes in the strip and each session it opened gets a lane; loose sessions most urgent first', () => {
        const board = leadBoard(ROWS, ['x1', 'x2', 'x3'], stateOf)
        expect(board.chiefs).toEqual(['chief'])
        // L3 opened nothing: no empty lane, a card in the chief's group (r3-pr5 ③)
        expect(board.lanes.map(lane => lane.leadId)).toEqual(['L1', 'L2'])
        expect(board.direct).toEqual([{ chiefId: 'chief', ids: ['L3'] }])
        expect(board.loose).toEqual(['x3', 'x2', 'x1'])
    })

    test("a chief's sessions that opened nothing go together, most urgent first, after the lanes (r3-pr5 ③)", () => {
        const rows: BoardTreeRow[] = [
            { id: 'c', depth: 0 }, { id: 'l1', depth: 1 }, { id: 'w1', depth: 2 },
            { id: 'solo-a', depth: 1 }, { id: 'solo-b', depth: 1 }
        ]
        const board = leadBoard(rows, [], id => (id === 'solo-b' ? 'waiting' : 'idle'))
        expect(board.lanes.map(lane => lane.leadId)).toEqual(['l1'])
        expect(board.direct).toEqual([{ chiefId: 'c', ids: ['solo-b', 'solo-a'] }])
        // the filter keeps a group with a card that passes and drops one with none
        expect(filterLeadBoard(board, id => id === 'solo-a').direct).toEqual([{ chiefId: 'c', ids: ['solo-a'] }])
        expect(filterLeadBoard(board, id => id === 'w1').direct).toEqual([])
        // no lane, so no lead to name
        expect(leadIndex(board).get('solo-a')).toBeUndefined()
    })

    test('cards in a lane: waiting > error > done > working > idle; a helper stays under its parent, indented', () => {
        const board = leadBoard(ROWS, [], stateOf)
        expect(board.lanes[0].cards).toEqual([
            { id: 'w13', depth: 0 }, { id: 'w11', depth: 0 }, { id: 'w12', depth: 0 }
        ])
        // w21 is idle, but its helper waits — the pair sorts as waiting, ahead of the error
        expect(board.lanes[1].cards).toEqual([
            { id: 'w21', depth: 0 }, { id: 'w21a', depth: 1 }, { id: 'w22', depth: 0 }
        ])
        expect(board.lanes[1].members).toEqual(['w21', 'w21a', 'w22'])
        expect(board.lanes).toHaveLength(2)
    })

    // board-lead-role-1204: a session marked role lead (0015) is a lead though it opened nothing yet
    test('a role-lead session under a chief gets its own lane though it opened nothing; a role-less one stays in 「Under」', () => {
        const isLead = (id: string): boolean => id === 'L3'
        const board = leadBoard(ROWS, [], stateOf, isLead)
        expect(board.lanes.map(lane => lane.leadId)).toEqual(['L1', 'L2', 'L3'])
        expect(board.lanes[2]).toEqual({ leadId: 'L3', cards: [], members: [] })
        expect(board.direct).toEqual([])
        expect(leadIndex(board).get('L3')).toBe('L3')
        // without the role it is the card it was
        expect(leadBoard(ROWS, [], stateOf).direct).toEqual([{ chiefId: 'chief', ids: ['L3'] }])
        // a filter that passes the lead keeps its (empty) lane
        expect(filterLeadBoard(board, id => id === 'L3').lanes.map(lane => lane.leadId)).toEqual(['L3'])
    })

    test('a root whose sessions opened nothing is a chief when one of them is a role lead', () => {
        const rows: BoardTreeRow[] = [{ id: 'c', depth: 0 }, { id: 'lead-a', depth: 1 }, { id: 'plain', depth: 1 }, { id: 'lead-b', depth: 1 }]
        const isLead = (id: string): boolean => id.startsWith('lead-')
        const board = leadBoard(rows, [], id => (id === 'lead-b' ? 'waiting' : 'idle'), isLead)
        expect(board.chiefs).toEqual(['c'])
        expect(board.lanes.map(lane => lane.leadId)).toEqual(['lead-a', 'lead-b'])
        expect(board.direct).toEqual([{ chiefId: 'c', ids: ['plain'] }])
        // without roles the same tree is one lane, as before
        const plain = leadBoard(rows, [], () => 'idle')
        expect(plain.chiefs).toEqual([])
        expect(plain.lanes.map(lane => lane.leadId)).toEqual(['c'])
    })

    test('a role-lead root with no sessions under it is still its own lane; a chief stays a chief though it is a lead', () => {
        expect(leadBoard([{ id: 'lone', depth: 0 }], [], () => 'idle', () => true).lanes).toEqual([{ leadId: 'lone', cards: [], members: [] }])
        // a lead in no tree at all: a lane of its own after the trees, not a card in 「Not in a tree」
        const unlinked = leadBoard(ROWS, ['x1', 'solo-lead', 'x3'], stateOf, id => id === 'solo-lead')
        expect(unlinked.lanes.map(lane => lane.leadId)).toEqual(['L1', 'L2', 'solo-lead'])
        expect(unlinked.loose).toEqual(['x3', 'x1'])
        const board = leadBoard(ROWS, [], stateOf, id => id === 'chief')
        expect(board.chiefs).toEqual(['chief'])
        expect(board.lanes.map(lane => lane.leadId)).toEqual(['L1', 'L2'])
    })

    test('a two-level tree (root → workers) is one lane, not a row of empty lanes', () => {
        const rows: BoardTreeRow[] = [{ id: 'lead', depth: 0 }, { id: 'a', depth: 1 }, { id: 'b', depth: 1 }]
        const board = leadBoard(rows, [], () => 'idle')
        expect(board.chiefs).toEqual([])
        expect(board.lanes).toEqual([{ leadId: 'lead', cards: [{ id: 'a', depth: 0 }, { id: 'b', depth: 0 }], members: ['a', 'b'] }])
    })

    test('several roots: each chief in the strip, chief-less roots as their own lanes, in the forest order', () => {
        const rows: BoardTreeRow[] = [
            { id: 'c1', depth: 0 }, { id: 'l1', depth: 1 }, { id: 'w1', depth: 2 },
            { id: 'solo', depth: 0 }, { id: 's1', depth: 1 },
            { id: 'c2', depth: 0 }, { id: 'l2', depth: 1 }, { id: 'w2', depth: 2 }, { id: 'l3', depth: 1 }
        ]
        const board = leadBoard(rows, [], () => 'idle')
        expect(board.chiefs).toEqual(['c1', 'c2'])
        expect(board.lanes.map(lane => lane.leadId)).toEqual(['l1', 'solo', 'l2'])
        expect(board.direct).toEqual([{ chiefId: 'c2', ids: ['l3'] }])
    })

    test('equal urgency keeps the tree order (stable)', () => {
        const rows: BoardTreeRow[] = [{ id: 'r', depth: 0 }, ...['a', 'b', 'c', 'd'].map(id => ({ id, depth: 1 }))]
        const board = leadBoard(rows, [], id => (id === 'c' ? 'working' : 'idle'))
        expect(board.lanes[0].cards.map(card => card.id)).toEqual(['c', 'a', 'b', 'd'])
    })

    test('rows that jump a level are clamped (never thrown away)', () => {
        const roots = treeFromRows([{ id: 'a', depth: 0 }, { id: 'b', depth: 3 }, { id: 'c', depth: 1 }])
        expect(roots).toHaveLength(1)
        expect(roots[0].children.map(child => child.id)).toEqual(['b', 'c'])
    })

    test('urgency, sub-progress and the lead of each session', () => {
        const roots = treeFromRows(ROWS)
        const nodes = nodeIndex(roots)
        expect(urgencyOf(nodes.get('L2')!, stateOf)).toBe(BOARD_STATE_ORDER.waiting)
        expect(urgencyOf(nodes.get('L3')!, stateOf)).toBe(BOARD_STATE_ORDER.idle)
        // finished = idle or done: under L1 only w11 (done) of three; under w21 its helper waits
        expect(subProgress(nodes.get('L1'), stateOf)).toEqual({ finished: 1, total: 3 })
        expect(subProgress(nodes.get('w21'), stateOf)).toEqual({ finished: 0, total: 1 })
        expect(subProgress(nodes.get('w11'), stateOf)).toBeNull()
        expect(subProgress(undefined, stateOf)).toBeNull()
        const leads = leadIndex(leadBoard(ROWS, [], stateOf))
        expect(leads.get('w21a')).toBe('L2')
        expect(leads.get('L1')).toBe('L1')
        expect(leads.get('chief')).toBeUndefined()
        expect(countStates(['w11', 'w12', 'w13', 'w22'], stateOf)).toEqual({ waiting: 1, error: 1, done: 1, working: 1, idle: 0 })
    })
})

test.describe('T230 board — status columns', () => {
    test('four columns; Needs you puts the waiting before the errors, each column in the sidebar order', () => {
        const ids = ['w22', 'x1', 'w13', 'w11', 'x2', 'x3', 'L1']
        const columns = statusBoard(ids, stateOf)
        expect(columns.map(column => [column.title, column.ids])).toEqual([
            ['Needs you', ['w13', 'x3', 'w22']],
            ['Done, not seen', ['w11']],
            ['Working', ['x2', 'L1']],
            ['Idle', ['x1']]
        ])
    })

    test('「+N more」 past the limit, everything once opened', () => {
        const items = Array.from({ length: 13 }, (_, i) => `s${i}`)
        expect(splitMore(items, 10, false)).toEqual({ shown: items.slice(0, 10), more: 3 })
        expect(splitMore(items, 10, true)).toEqual({ shown: items, more: 0 })
        expect(splitMore(items.slice(0, 10), 10, false).more).toBe(0)
    })
})

test.describe('T230 board — eye menu and filters', () => {
    test('defaults are the mock\'s first values; the lead\'s name is on in Status only', () => {
        expect(defaultBoardDisplay('lead')).toMatchObject({ statusIcon: true, lastLine: true, agentLogo: true, time: true, subDone: true, sessionId: false, leadName: false, tags: false, workspace: false, progressBar: true, counts: true })
        expect(defaultBoardDisplay('status').leadName).toBe(true)
    })

    test('a saved value is read defensively', () => {
        expect(parseBoardDisplay(null, 'lead')).toEqual(defaultBoardDisplay('lead'))
        expect(parseBoardDisplay('not json', 'lead')).toEqual(defaultBoardDisplay('lead'))
        expect(parseBoardDisplay('[true]', 'lead')).toEqual(defaultBoardDisplay('lead'))
        expect(parseBoardDisplay('null', 'status')).toEqual(defaultBoardDisplay('status'))
        const saved = parseBoardDisplay(JSON.stringify({ sessionId: true, time: 'yes', extra: true, counts: false }), 'lead')
        expect(saved).toEqual({ ...defaultBoardDisplay('lead'), sessionId: true, counts: false })
        expect(saved).not.toHaveProperty('extra')
        expect(parseBoardGroup('status')).toBe('status')
        expect(parseBoardGroup('weird')).toBe('lead')
        expect(parseBoardGroup(null)).toBe('lead')
    })

    test('filters: states, agents (none = a shell), roles; empty passes everything', () => {
        const shell = { state: 'idle' as const, agent: null, role: null }
        const claudeLead = { state: 'waiting' as const, agent: 'claude', role: 'lead' }
        expect(matchesBoardFilter(shell, { states: [], agents: [], roles: [] })).toBe(true)
        expect(matchesBoardFilter(claudeLead, { states: ['waiting', 'error'], agents: [], roles: [] })).toBe(true)
        expect(matchesBoardFilter(shell, { states: ['waiting'], agents: [], roles: [] })).toBe(false)
        expect(matchesBoardFilter(shell, { states: [], agents: ['none'], roles: [] })).toBe(true)
        expect(matchesBoardFilter(claudeLead, { states: [], agents: ['codex'], roles: [] })).toBe(false)
        expect(matchesBoardFilter(claudeLead, { states: [], agents: [], roles: ['lead'] })).toBe(true)
        expect(matchesBoardFilter(shell, { states: [], agents: [], roles: ['work'] })).toBe(false)
    })

    test('a filtered lead board keeps a lane whose lead or card passes', () => {
        const board = leadBoard(ROWS, ['x1', 'x3'], stateOf)
        const waiting = filterLeadBoard(board, id => stateOf(id) === 'waiting')
        expect(waiting.lanes.map(lane => [lane.leadId, lane.cards.map(card => card.id)])).toEqual([['L1', ['w13']], ['L2', ['w21a']]])
        expect(waiting.loose).toEqual(['x3'])
        expect(waiting.chiefs).toEqual([])
    })

    test('time and short id', () => {
        const now = 1_700_000_000_000
        expect(formatAgo(undefined, now)).toBe('')
        expect(formatAgo(now - 5_000, now)).toBe('now')
        expect(formatAgo(now - 6 * 60_000, now)).toBe('6m')
        expect(formatAgo(now - 3 * 3_600_000, now)).toBe('3h')
        expect(formatAgo(now - 49 * 3_600_000, now)).toBe('2d')
        expect(shortSessionId('7E61b2c0-aaaa')).toBe('7e61')
    })
})
