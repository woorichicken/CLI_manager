import { test, expect } from '@playwright/test'
import { SessionRelations, SESSION_RELATIONS_KEY } from '../../src/main/SessionRelations'
import { handParentsInTheWay, splitTreeRelations } from '../../src/renderer/src/utils/relatedSessions'
import type { SessionRelation, Workspace } from '../../src/shared/types'

/** T1404 — a session with two hand-added parents of the same time moves under the one it is dragged onto. */

const workspacesOf = (ids: string[]): Workspace[] => [{ id: 'w', name: 'w', path: '/', sessions: ids.map((id) => ({ id, name: id })) }] as unknown as Workspace[]
const parentsOf = (relations: SessionRelation[], ids: string[], child: string): string[] =>
    splitTreeRelations(relations, (id) => ids.includes(id)).tree.filter((relation) => relation.to === child).map((relation) => relation.from)

/** `child` hung under `mid`, which had two parents; `mid` closed, so `child` hangs under both with the time it had. */
function afterMidClosed(): SessionRelations {
    const data: Record<string, unknown> = {
        [SESSION_RELATIONS_KEY]: [
            { from: 'one', to: 'mid', kind: 'opened', at: 1 },
            { from: 'two', to: 'mid', kind: 'opened', at: 2 },
            { from: 'mid', to: 'child', kind: 'manual', at: 3 }
        ]
    }
    const pairs = new SessionRelations({ get: (key) => data[key], set: (key, value) => void (data[key] = JSON.parse(JSON.stringify(value))) })
    pairs.forget('mid', { present: new Set(['one', 'two', 'child']) })
    return pairs
}

test('T1404 a drag onto the parent that lost the tie moves it there, and back', () => {
    const ids = ['one', 'two', 'child']
    const pairs = afterMidClosed()
    expect(pairs.list().filter((relation) => relation.to === 'child').map(({ from, kind, at }) => [from, kind, at])).toEqual([['one', 'manual', 3], ['two', 'manual', 3]])
    expect(parentsOf(pairs.list(), ids, 'child')).toEqual(['one'])

    const inTheWay = handParentsInTheWay(pairs.list(), 'two', 'child', workspacesOf(ids))
    expect(inTheWay.map((relation) => relation.from)).toEqual(['one'])
    const left = pairs.list().filter((relation) => !inTheWay.includes(relation))
    expect(parentsOf(left, ids, 'child')).toEqual(['two'])
})

test('T1404 nothing is in the way of the parent it is under already', () => {
    expect(handParentsInTheWay(afterMidClosed().list(), 'one', 'child', workspacesOf(['one', 'two', 'child']))).toEqual([])
})
