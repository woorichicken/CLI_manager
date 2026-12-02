import { test, expect } from '@playwright/test'
import {
    aroundMapLayout,
    AROUND_NODE_HEIGHT,
    FOREST_COLUMN_STEP,
    FOREST_NODE_HEIGHT,
    forestMapLayout,
    MAP_PADDING,
    pillsOverlap,
    type MapNode
} from '../../src/renderer/src/utils/sessionMap'
import { sessionForestFor, sessionTreeFor } from '../../src/renderer/src/utils/relatedSessions'
import { StatusPollerReasons } from '../../src/main/statusPollerReasons'
import type { SessionRelation, TerminalSession, Workspace } from '../../src/shared/types'

/**
 * T233 — the Map tab's pure parts (agent visualisation ④), without Electron: the whole forest left to right in layers
 * (lead → work → helper), no two pills overlapping at 30 and 80 sessions, the sessions in no tree below, the lines by
 * kind (opened · added by hand · a pair the tree put aside); around one session, one level each way with «+N below»
 * and «+N above», the filter shared with the list; and main's poller reasons (a tab's reason ends with its window).
 *
 * Fails on the code before this change: utils/sessionMap.ts and main/statusPollerReasons.ts do not exist.
 */

function session(id: string): TerminalSession {
    return { id, name: `S ${id}`, cwd: '/tmp', type: 'regular' } as TerminalSession
}

function workspaceOf(ids: string[]): Workspace {
    return { id: 'ws', name: 'WS', path: '/tmp', sessions: ids.map(session), createdAt: 0 } as Workspace
}

function entries(workspace: Workspace) {
    return workspace.sessions.map(s => ({ session: s, workspace }))
}

const opened = (from: string, to: string, at = 1): SessionRelation => ({ from, to, kind: 'opened', at })
const manual = (from: string, to: string, at = 1): SessionRelation => ({ from, to, kind: 'manual', at })

function expectNoOverlap(nodes: MapNode[], height: number): void {
    for (let i = 0; i < nodes.length; i++) {
        for (let j = i + 1; j < nodes.length; j++) {
            expect(pillsOverlap(nodes[i], nodes[j], height), `${nodes[i].id} and ${nodes[j].id} overlap`).toBe(false)
        }
    }
}

/** chief → `leads` leads → `workers` each → one helper under the first worker of each lead, plus `loose` unrelated. */
function fleet(leads: number, workers: number, loose: number): { workspace: Workspace; relations: SessionRelation[] } {
    const ids = ['chief']
    const relations: SessionRelation[] = []
    let at = 1
    for (let l = 0; l < leads; l++) {
        const lead = `L${l}`
        ids.push(lead)
        relations.push(opened('chief', lead, at++))
        for (let w = 0; w < workers; w++) {
            const worker = `${lead}w${w}`
            ids.push(worker)
            relations.push(opened(lead, worker, at++))
            if (w === 0) {
                ids.push(`${worker}h`)
                relations.push(opened(worker, `${worker}h`, at++))
            }
        }
    }
    for (let i = 0; i < loose; i++) ids.push(`loose${i}`)
    return { workspace: workspaceOf(ids), relations }
}

function forestOf(workspace: Workspace, relations: SessionRelation[]) {
    const forest = sessionForestFor(relations, entries(workspace))
    return forestMapLayout(
        forest.rows.map(row => ({ id: row.session.id, depth: row.depth })),
        forest.unlinked.map(entry => entry.session.id),
        relations
    )
}

test.describe('T233 whole forest', () => {
    test('layers left to right: lead → work → helper, a parent in the middle of its children', () => {
        const { workspace, relations } = fleet(2, 3, 0)
        const map = forestOf(workspace, relations)
        const at = (id: string) => map.nodes.find(node => node.id === id)!
        expect(at('chief').x).toBe(MAP_PADDING)
        expect(at('L0').x).toBe(MAP_PADDING + FOREST_COLUMN_STEP)
        expect(at('L0w1').x).toBe(MAP_PADDING + 2 * FOREST_COLUMN_STEP)
        expect(at('L0w0h').x).toBe(MAP_PADDING + 3 * FOREST_COLUMN_STEP)
        const kids = ['L0w0', 'L0w1', 'L0w2'].map(id => at(id).y)
        expect(at('L0').y).toBe((Math.min(...kids) + Math.max(...kids)) / 2)
        // one node per session, nothing drawn twice
        expect(map.nodes).toHaveLength(workspace.sessions.length)
        expect(new Set(map.nodes.map(node => node.id)).size).toBe(map.nodes.length)
        expect(map.width).toBe(2 * MAP_PADDING + 3 * FOREST_COLUMN_STEP + map.nodes[0].width)
    })

    for (const [label, leads, workers, loose] of [['30 sessions', 4, 5, 5], ['80 sessions', 6, 10, 7]] as const) {
        test(`${label}: no two pills overlap, every node inside the canvas`, () => {
            const { workspace, relations } = fleet(leads, workers, loose)
            const map = forestOf(workspace, relations)
            expect(map.nodes).toHaveLength(workspace.sessions.length)
            expectNoOverlap(map.nodes, FOREST_NODE_HEIGHT)
            for (const node of map.nodes) {
                expect(node.x + node.width).toBeLessThanOrEqual(map.width)
                expect(node.y + FOREST_NODE_HEIGHT / 2).toBeLessThanOrEqual(map.height)
                expect(node.y - FOREST_NODE_HEIGHT / 2).toBeGreaterThanOrEqual(0)
            }
        })
    }

    test('sessions in no tree go below, in the first column', () => {
        const { workspace, relations } = fleet(1, 2, 3)
        const map = forestOf(workspace, relations)
        const treeBottom = Math.max(...map.nodes.filter(node => !node.id.startsWith('loose')).map(node => node.y))
        const loose = map.nodes.filter(node => node.id.startsWith('loose'))
        expect(loose).toHaveLength(3)
        for (const node of loose) {
            expect(node.x).toBe(MAP_PADDING)
            expect(node.y).toBeGreaterThan(treeBottom)
        }
        expect(map.looseTop).not.toBeNull()
        expect(map.looseTop!).toBeGreaterThan(treeBottom)
        expect(map.looseTop!).toBeLessThanOrEqual(Math.min(...loose.map(node => node.y)))
    })

    test('no sessions: an empty map, no loose label', () => {
        const map = forestMapLayout([], [], [])
        expect(map.nodes).toEqual([])
        expect(map.height).toBe(0)
        expect(map.looseTop).toBeNull()
    })

    test('lines by kind: opened solid, a hand-added parent violet, a pair that lost its place drawn across', () => {
        // A opened B and C; C was then dropped by hand on B (hand parent wins); D added by hand under A
        const workspace = workspaceOf(['A', 'B', 'C', 'D'])
        const relations = [opened('A', 'B', 1), opened('A', 'C', 2), manual('B', 'C', 3), manual('A', 'D', 4)]
        const map = forestOf(workspace, relations)
        const kind = (from: string, to: string) => map.edges.find(edge => edge.from === from && edge.to === to)?.kind
        expect(kind('A', 'B')).toBe('opened')
        expect(kind('B', 'C')).toBe('hand')
        expect(kind('A', 'D')).toBe('hand')
        // A → C lost its place to the hand-added parent: still drawn, across, as an opener
        expect(kind('A', 'C')).toBe('aside')
        // a removed pair is not drawn
        const without = forestOf(workspace, [opened('A', 'B', 1), { ...manual('A', 'D', 2), dismissed: true }])
        expect(without.edges.some(edge => edge.to === 'D')).toBe(false)
    })
})

test.describe('T233 around one session', () => {
    // chief → L1, L2, L3 (siblings); L2 → w1 (→ h1, h2), w2, w3; a hand-added pair aside
    const workspace = workspaceOf(['top', 'chief', 'L1', 'L2', 'L3', 'w1', 'h1', 'h2', 'w2', 'w3', 'x'])
    const relations = [
        opened('top', 'chief', 1), opened('chief', 'L1', 2), opened('chief', 'L2', 3), opened('chief', 'L3', 4),
        opened('L2', 'w1', 5), opened('w1', 'h1', 6), opened('w1', 'h2', 7), opened('L2', 'w2', 8), opened('L2', 'w3', 9),
        manual('x', 'L2', 1), manual('chief', 'L2', 10)
    ]
    const tree = () => sessionTreeFor(relations, 'L2', [workspace], 'oldest')
    const ids = (layout: ReturnType<typeof aroundMapLayout>) => layout.nodes.map(node => node.id).sort()

    test('the session in the middle, its parent above, siblings beside, children below, grandchildren counted', () => {
        const layout = aroundMapLayout(tree(), 'L2', 'all', 1000)
        const at = (id: string) => layout.nodes.find(node => node.id === id)!
        expect(ids(layout)).toEqual(['L1', 'L2', 'L3', 'chief', 'w1', 'w2', 'w3', 'x'].sort())
        expect(at('chief').y).toBeLessThan(at('L2').y)
        for (const id of ['w1', 'w2', 'w3']) expect(at(id).y).toBeGreaterThan(at('L2').y)
        // siblings left and right of the middle
        expect(Math.min(at('L1').x, at('L3').x)).toBeLessThan(at('L2').x)
        expect(Math.max(at('L1').x, at('L3').x)).toBeGreaterThan(at('L2').x + at('L2').width)
        // h1, h2 are not drawn: «+2 below» under w1
        expect(layout.belowNotes).toEqual([expect.objectContaining({ id: 'w1', count: 2 })])
        // top is two levels up: «+1 above»
        expect(layout.aboveNote?.count).toBe(1)
        const kind = (to: string) => layout.edges.find(edge => edge.to === to || edge.from === to)?.kind
        expect(kind('L1')).toBe('beside')
        expect(kind('w1')).toBe('opened')
        expect(kind('x')).toBe('hand')
        expect(layout.edges.find(edge => edge.from === 'chief' && edge.to === 'L2')?.kind).toBe('hand')
        expectNoOverlap(layout.nodes, AROUND_NODE_HEIGHT)
    })

    test('the filter shows only its part, like the list', () => {
        expect(ids(aroundMapLayout(tree(), 'L2', 'above', 1000))).toEqual(['L2', 'chief'])
        expect(ids(aroundMapLayout(tree(), 'L2', 'beside', 1000))).toEqual(['L1', 'L2', 'L3'])
        expect(ids(aroundMapLayout(tree(), 'L2', 'below', 1000))).toEqual(['L2', 'w1', 'w2', 'w3'])
        expect(aroundMapLayout(tree(), 'L2', 'below', 1000).aboveNote).toBeNull()
    })

    test('many children wrap into rows inside the width; many siblings stack; nothing overlaps', () => {
        const kids = Array.from({ length: 14 }, (_, i) => `k${i}`)
        const sibs = Array.from({ length: 9 }, (_, i) => `s${i}`)
        const ws = workspaceOf(['p', 'c', ...kids, ...sibs])
        const rel = [opened('p', 'c'), ...kids.map((k, i) => opened('c', k, i + 2)), ...sibs.map((s, i) => opened('p', s, i + 20))]
        const layout = aroundMapLayout(sessionTreeFor(rel, 'c', [ws], 'oldest'), 'c', 'all', 900)
        expect(layout.nodes).toHaveLength(2 + kids.length + sibs.length)
        expectNoOverlap(layout.nodes, AROUND_NODE_HEIGHT)
        for (const node of layout.nodes) {
            expect(node.x).toBeGreaterThanOrEqual(0)
            expect(node.x + node.width).toBeLessThanOrEqual(layout.width)
            expect(node.y + AROUND_NODE_HEIGHT / 2).toBeLessThanOrEqual(layout.height)
        }
    })

    test('a session alone: only itself', () => {
        const layout = aroundMapLayout(sessionTreeFor([], 'a', [workspaceOf(['a'])]), 'a', 'all', 800)
        expect(ids(layout)).toEqual(['a'])
        expect(layout.edges).toEqual([])
        expect(layout.belowNotes).toEqual([])
    })
})

test.describe('T233 status poller reasons (main)', () => {
    test('the sidebar or an open Board / Map tab keeps it running; closing the window clears the tabs only', () => {
        const reasons = new StatusPollerReasons()
        expect(reasons.running).toBe(false)
        expect(reasons.setTab('board', true)).toBe(true)
        expect(reasons.setTab('board', true)).toBe(false)
        expect(reasons.setTab('map', true)).toBe(true)
        expect(reasons.openTabs).toEqual(['board', 'map'])
        expect(reasons.running).toBe(true)
        // a name main does not know, or a non-boolean, changes nothing
        expect(reasons.setTab('plugin:x', true)).toBe(false)
        expect(reasons.setTab('map', 'yes')).toBe(true) // anything but true reads as closed
        expect(reasons.openTabs).toEqual(['board'])
        expect(reasons.setSidebar(true)).toBe(true)
        // the main window closes / its renderer dies: the tabs go, the setting stays
        expect(reasons.clearTabs()).toBe(true)
        expect(reasons.openTabs).toEqual([])
        expect(reasons.running).toBe(true)
        expect(reasons.clearTabs()).toBe(false)
        expect(reasons.setSidebar(false)).toBe(true)
        expect(reasons.running).toBe(false)
    })
})
