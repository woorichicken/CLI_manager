import { test, expect } from '@playwright/test'
import { aroundMapLayout, AROUND_NODE_HEIGHT, forestMapLayout } from '../../src/renderer/src/utils/sessionMap'
import { parentSessionsOf, sessionForestFor, sessionTreeFor } from '../../src/renderer/src/utils/relatedSessions'
import { entriesForFilter, RELATION_FILTERS } from '../../src/renderer/src/components/RelatedSessions/RelationFilter'
import { samePeeks } from '../../src/renderer/src/hooks/useBoardPeeks'
import type { SessionPeek, SessionRelation, TerminalSession, Workspace } from '../../src/shared/types'

/**
 * T250 — the pure parts of the agent visualisation nit bundle (r3-pr5, backlog 「독립 리뷰가 남긴 nit 묶음」), without
 * Electron:
 * - blind QA (a): the header's ↰ and the Map's «Around» agree on the session above — the tree's rule
 *   (`splitTreeRelations`: a hand-added parent takes the place of the opener).
 * - blind QA (b): the relation filter has a part for «Also related», so the parts add up to All; the Map's «also»
 *   draws only those.
 * - ④ «+N above» keeps clear of the pills under it · the whole map draws a second opener's line.
 * - ③ a peek answer that changed nothing is «the same» (no re-render).
 *
 * Fails on the code before this change: the header picks the opener (API lead), there is no `also` filter, the note
 * sits 9px from the pills, the second opener has no line, and `samePeeks` does not exist.
 */

function session(id: string, name = `S ${id}`): TerminalSession {
    return { id, name, cwd: '/tmp', type: 'regular' } as TerminalSession
}

function workspaceOf(sessions: TerminalSession[]): Workspace {
    return { id: 'ws', name: 'WS', path: '/tmp', sessions, createdAt: 0 } as Workspace
}

const opened = (from: string, to: string, at = 1): SessionRelation => ({ from, to, kind: 'opened', at })
const manual = (from: string, to: string, at = 1): SessionRelation => ({ from, to, kind: 'manual', at })

// The blind QA's shop: API lead opened Rate limiter fix, which was then dragged under Cart bug by hand.
const BLIND = workspaceOf([
    session('plan', 'Release planning'),
    session('web', 'Web lead'),
    session('cart', 'Cart bug'),
    session('api', 'API lead'),
    session('fix', 'Rate limiter fix'),
    session('load', 'Rate limiter load test')
])
const BLIND_RELATIONS: SessionRelation[] = [
    opened('plan', 'web', 1),
    opened('web', 'cart', 2),
    opened('api', 'fix', 3),
    manual('cart', 'fix', 4),
    opened('fix', 'load', 5)
]

test.describe('T250 blind QA (a): one session above', () => {
    test('a hand-added parent is the header’s ↰ and Around’s first level above', () => {
        const parents = parentSessionsOf(BLIND_RELATIONS, 'fix', [BLIND])
        const tree = sessionTreeFor(BLIND_RELATIONS, 'fix', [BLIND])
        expect(parents.map(entry => entry.session.id)).toEqual(['cart'])
        expect(tree.ancestors.filter(entry => entry.depth === 1).map(entry => entry.session.id)).toEqual(['cart'])
        // the opener it lost to is «Also related» there, and not a parent here
        expect(tree.other.map(entry => entry.session.id)).toEqual(['api'])
    })

    test('without a hand-added pair the opener stays; two openers are two parents (no ↰ then)', () => {
        expect(parentSessionsOf([opened('api', 'fix')], 'fix', [BLIND]).map(entry => entry.session.id)).toEqual(['api'])
        expect(parentSessionsOf([opened('api', 'fix', 1), opened('web', 'fix', 2)], 'fix', [BLIND]).map(entry => entry.session.id)).toEqual(['web', 'api'])
        // a removed pair and a closed parent do not count
        expect(parentSessionsOf([{ ...manual('cart', 'fix'), dismissed: true }, opened('api', 'fix')], 'fix', [BLIND]).map(entry => entry.session.id)).toEqual(['api'])
        expect(parentSessionsOf([opened('gone', 'fix')], 'fix', [BLIND])).toEqual([])
    })
})

test.describe('T250 blind QA (b): the filter’s parts add up to All', () => {
    test('Also related is a part of its own, last', () => {
        expect(RELATION_FILTERS.map(filter => filter.key)).toEqual(['all', 'above', 'beside', 'below', 'also'])
        expect(RELATION_FILTERS.find(filter => filter.key === 'also')!.label).toBe('Also related')
    })

    test('above + beside + below + also = all, for the blind case and a busier one', () => {
        const trees = [
            sessionTreeFor(BLIND_RELATIONS, 'fix', [BLIND]),
            sessionTreeFor([...BLIND_RELATIONS, opened('cart', 'web', 6), manual('load', 'api', 7)], 'cart', [BLIND])
        ]
        for (const tree of trees) {
            const parts = (['above', 'beside', 'below', 'also'] as const).map(key => entriesForFilter(tree, key).length)
            expect(parts.reduce((a, b) => a + b, 0)).toBe(entriesForFilter(tree, 'all').length)
        }
        expect(entriesForFilter(trees[0], 'also').map(entry => entry.session.id)).toEqual(['api'])
    })

    test('the Map’s «also» draws only those, beside the session in the middle', () => {
        const tree = sessionTreeFor(BLIND_RELATIONS, 'fix', [BLIND])
        const layout = aroundMapLayout(tree, 'fix', 'also', 900)
        expect(layout.nodes.map(node => node.id).sort()).toEqual(['api', 'fix'])
        expect(layout.edges).toEqual([{ from: 'fix', to: 'api', kind: 'hand' }])
        // and the other parts leave it out
        expect(aroundMapLayout(tree, 'fix', 'above', 900).nodes.map(node => node.id)).not.toContain('api')
    })
})

test.describe('T250 Map layout (④)', () => {
    test('«+N above» keeps at least 16px clear of the pills under it', () => {
        const tree = sessionTreeFor(BLIND_RELATIONS, 'fix', [BLIND])
        const layout = aroundMapLayout(tree, 'fix', 'all', 900)
        expect(layout.aboveNote).not.toBeNull()
        // the note is drawn 8px over its y, 11px text: its bottom is about y + 4
        const noteBottom = layout.aboveNote!.y + 4
        const parentTop = Math.min(...layout.nodes.filter(node => node.id === 'cart').map(node => node.y - AROUND_NODE_HEIGHT / 2))
        expect(parentTop - noteBottom).toBeGreaterThanOrEqual(16)
    })

    test('the whole map draws a second opener’s line, once', () => {
        const ws = workspaceOf(['a', 'b', 'c'].map(id => session(id)))
        const relations = [opened('a', 'c', 1), opened('b', 'c', 2)]
        const forest = sessionForestFor(relations, ws.sessions.map(s => ({ session: s, workspace: ws })))
        const layout = forestMapLayout(forest.rows.map(row => ({ id: row.session.id, depth: row.depth })), forest.unlinked.map(e => e.session.id), relations)
        const toC = layout.edges.filter(edge => edge.to === 'c').map(edge => `${edge.from}:${edge.kind}`).sort()
        expect(toC).toEqual(['a:opened', 'b:opened'])
        // a parent pair already drawn is not drawn twice
        expect(layout.edges.filter(edge => edge.from === 'a' && edge.to === 'c')).toHaveLength(1)
    })
})

test.describe('T250 Board peeks (③)', () => {
    const peek = (id: string, line: string, at = 10): SessionPeek => ({ sessionId: id, state: 'idle', awaitingInput: false, lastLine: line, lastLineIsRecap: false, lastOutputAt: at })

    test('the same answer is the same; any field a card reads makes it new', () => {
        const before = new Map([['a', peek('a', 'x')], ['b', peek('b', 'y')]])
        expect(samePeeks(before, [peek('a', 'x'), peek('b', 'y')])).toBe(true)
        expect(samePeeks(before, [peek('a', 'x'), peek('b', 'changed')])).toBe(false)
        expect(samePeeks(before, [peek('a', 'x'), peek('b', 'y', 11)])).toBe(false)
        expect(samePeeks(before, [peek('a', 'x')])).toBe(false)
        expect(samePeeks(before, [peek('a', 'x'), peek('c', 'y')])).toBe(false)
        expect(samePeeks(before, [peek('a', 'x'), { ...peek('b', 'y'), state: 'busy' }])).toBe(false)
        expect(samePeeks(before, [peek('a', 'x'), { ...peek('b', 'y'), agentsRun: true }])).toBe(false)
        expect(samePeeks(new Map(), [])).toBe(true)
    })
})
