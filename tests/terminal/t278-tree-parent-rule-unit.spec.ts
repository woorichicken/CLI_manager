import { test, expect } from '@playwright/test'
import { handParentsInTheWay, pairOutranked, parentSessionsOf, sessionForestFor, sessionTreeFor, splitTreeRelations } from '../../src/renderer/src/utils/relatedSessions'
import { leadBoard } from '../../src/renderer/src/utils/board'
import { forestMapLayout } from '../../src/renderer/src/utils/sessionMap'
import type { SessionRelation, TerminalSession, Workspace } from '../../src/shared/types'

/**
 * T278 — one parent per session in the tree (report a1ff94af, 2026-12-04). No Electron.
 *
 * splitTreeRelations: a hand-added pair beats an opener, an opener (`opened`) beats a session that only typed in
 * (`connected`), and within one kind the newer pair wins; a tie keeps the first. The pairs that lose go `aside`.
 * The report's shape (this Mac, 2026-12-04): an old chief reached three leads first (connected 11-17), the chief
 * that leads now reached two of them later (connected 12-01 / 12-04) and a fourth; the workers under the leads
 * were opened by them, and a sibling typed into one worker later. Sidebar forest, Board lanes, Map edges, the
 * header's ↰ and Around: the new chief is the chief row, the old one keeps only the lead it alone reached, the
 * workers stay under the lead that opened them.
 * pairOutranked: a drop on a stored pair that lost to an opener says which pair to turn into a hand-added one.
 */

function session(id: string): TerminalSession {
    return { id, name: id, cwd: '/tmp' } as TerminalSession
}
const ws: Workspace = { id: 'w', name: 'T278', path: '/tmp', createdAt: 0, sessions: [] } as unknown as Workspace
function workspaces(ids: string[]): Workspace[] {
    return [{ ...ws, sessions: ids.map(session) }]
}
function entries(ids: string[]): Array<{ session: TerminalSession; workspace: Workspace }> {
    const [w] = workspaces(ids)
    return w.sessions.map(s => ({ session: s, workspace: w }))
}
const rel = (from: string, to: string, kind: SessionRelation['kind'], at: number): SessionRelation => ({ from, to, kind, at })
const treeParents = (relations: SessionRelation[], ids: string[]): Record<string, string> =>
    Object.fromEntries(splitTreeRelations(relations, id => ids.includes(id)).tree.map(r => [r.to, r.from]))

test.describe('T278 the parent rule', () => {
    test('hand-added > opened > connected; newest within a kind; a tie keeps the first', () => {
        const ids = ['a', 'b', 'c', 'x']
        expect(treeParents([rel('a', 'x', 'connected', 1), rel('b', 'x', 'connected', 2)], ids)).toEqual({ x: 'b' })
        expect(treeParents([rel('a', 'x', 'opened', 1), rel('b', 'x', 'connected', 9)], ids)).toEqual({ x: 'a' })
        expect(treeParents([rel('a', 'x', 'opened', 1), rel('b', 'x', 'opened', 2)], ids)).toEqual({ x: 'b' })
        expect(treeParents([rel('a', 'x', 'opened', 9), rel('b', 'x', 'manual', 1)], ids)).toEqual({ x: 'b' })
        expect(treeParents([rel('a', 'x', 'manual', 1), rel('b', 'x', 'manual', 2), rel('c', 'x', 'opened', 3)], ids)).toEqual({ x: 'b' })
        expect(treeParents([rel('a', 'x', 'connected', 5), rel('b', 'x', 'connected', 5)], ids)).toEqual({ x: 'a' })
        // a removed pair and a closed session take no part
        expect(treeParents([rel('a', 'x', 'connected', 1), { ...rel('b', 'x', 'connected', 2), dismissed: true }], ids)).toEqual({ x: 'a' })
        expect(treeParents([rel('a', 'x', 'connected', 1), rel('gone', 'x', 'connected', 2)], ids)).toEqual({ x: 'a' })
        // the losers stay related, aside
        const split = splitTreeRelations([rel('a', 'x', 'connected', 1), rel('b', 'x', 'connected', 2)], id => ids.includes(id))
        expect(split.aside.map(r => r.from)).toEqual(['a'])
    })

    // a1ff94af's shape: old chief reached CLI, contest and content leads on 11-17; the chief now reached contest
    // (12-01), content (12-04) and events (12-01). Leads opened their workers; a sibling typed into one worker later.
    const NOV17 = Date.UTC(2026, 10, 17)
    const DEC1 = Date.UTC(2026, 11, 1)
    const DEC4 = Date.UTC(2026, 11, 4)
    const SEED = [
        rel('oldChief', 'cliLead', 'connected', NOV17),
        rel('oldChief', 'contestLead', 'connected', NOV17),
        rel('oldChief', 'contentLead', 'connected', NOV17),
        rel('chief', 'contestLead', 'connected', DEC1),
        rel('chief', 'eventLead', 'connected', DEC1),
        rel('chief', 'contentLead', 'connected', DEC4),
        rel('cliLead', 'cliWorker', 'opened', DEC1),
        rel('contestLead', 'contestWorker', 'opened', DEC1),
        rel('eventLead', 'eventWeb', 'opened', DEC1),
        rel('eventLead', 'eventInsta', 'opened', DEC1),
        rel('eventWeb', 'eventInsta', 'connected', DEC4)
    ]
    // the sidebar order puts the old chief first — the order that hung everything under it before
    const ORDER = ['oldChief', 'chief', 'cliLead', 'contestLead', 'contentLead', 'eventLead', 'cliWorker', 'contestWorker', 'eventWeb', 'eventInsta']

    test('the sidebar forest: the chief that leads now holds three leads, workers stay under their opener', () => {
        const forest = sessionForestFor(SEED, entries(ORDER))
        expect(forest.rows.map(r => `${r.session.id}@${r.depth}`)).toEqual([
            'oldChief@0', 'cliLead@1', 'cliWorker@2',
            'chief@0', 'contestLead@1', 'contestWorker@2', 'eventLead@1', 'eventWeb@2', 'eventInsta@2', 'contentLead@1'
        ])
        expect(forest.unlinked).toEqual([])
    })

    test('Board: the chief that leads now is a chief row with the contest and events lanes; content is its direct card', () => {
        const forest = sessionForestFor(SEED, entries(ORDER))
        const board = leadBoard(forest.rows.map(r => ({ id: r.session.id, depth: r.depth })), [], () => 'idle')
        expect(board.chiefs).toEqual(['oldChief', 'chief'])
        expect(board.lanes.map(lane => lane.leadId)).toEqual(['cliLead', 'contestLead', 'eventLead'])
        expect(board.direct).toEqual([{ chiefId: 'chief', ids: ['contentLead'] }])
    })

    test('Map, ↰ and Around agree: the old chief is a grey line across, not a parent', () => {
        const forest = sessionForestFor(SEED, entries(ORDER))
        const layout = forestMapLayout(forest.rows.map(r => ({ id: r.session.id, depth: r.depth })), forest.unlinked.map(e => e.session.id), SEED)
        const into = (id: string): string[] => layout.edges.filter(e => e.to === id).map(e => `${e.from}:${e.kind}`).sort()
        expect(into('contentLead')).toEqual(['chief:opened', 'oldChief:aside'])
        expect(into('eventInsta')).toEqual(['eventLead:opened', 'eventWeb:aside'])
        const all = workspaces(ORDER)
        expect(parentSessionsOf(SEED, 'contentLead', all).map(e => e.session.id)).toEqual(['chief'])
        expect(parentSessionsOf(SEED, 'eventInsta', all).map(e => e.session.id)).toEqual(['eventLead'])
        const around = sessionTreeFor(SEED, 'contestLead', all)
        expect(around.ancestors.map(e => e.session.id)).toEqual(['chief'])
        expect(around.other.map(e => e.session.id)).toEqual(['oldChief'])
    })

    test('a drop on a stored pair that lost to an opener names it; nothing for a winner, a hand pair in the way or no pair', () => {
        const all = workspaces(ORDER)
        // eventInsta dropped on eventWeb: their pair is stored but the opener holds it — turn it into a hand-added one
        expect(pairOutranked(SEED, 'eventWeb', 'eventInsta', all)).toEqual(rel('eventWeb', 'eventInsta', 'connected', DEC4))
        expect(handParentsInTheWay(SEED, 'eventWeb', 'eventInsta', all)).toEqual([])
        // already the parent / no stored pair / wrong direction
        expect(pairOutranked(SEED, 'eventLead', 'eventInsta', all)).toBeNull()
        expect(pairOutranked(SEED, 'cliLead', 'eventInsta', all)).toBeNull()
        expect(pairOutranked(SEED, 'eventInsta', 'eventWeb', all)).toBeNull()
        // once made hand-added (what the sidebar's drop stores), it wins
        const after = [...SEED.filter(r => !(r.from === 'eventWeb' && r.to === 'eventInsta')), rel('eventWeb', 'eventInsta', 'manual', DEC4 + 1)]
        expect(parentSessionsOf(after, 'eventInsta', all).map(e => e.session.id)).toEqual(['eventWeb'])
        expect(pairOutranked(after, 'eventLead', 'eventInsta', all)).toEqual(rel('eventLead', 'eventInsta', 'opened', DEC1))
        // dropping back on the opener: the hand pair is in the way and goes (handParentsInTheWay), not this path
        expect(handParentsInTheWay(after, 'eventLead', 'eventInsta', all).map(r => r.from)).toEqual(['eventWeb'])
    })
})
