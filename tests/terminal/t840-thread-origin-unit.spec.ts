import { test, expect } from '@playwright/test'
import { threadOriginsOf } from '../../src/renderer/src/utils/relatedSessions'
import type { SessionRelation, TerminalSession, Workspace } from '../../src/shared/types'

/** T840 — no Electron. Where a reply thread split off from its parent (72bfaead). */

const session = (id: string): TerminalSession => ({ id, name: `name ${id}`, cwd: '/tmp', type: 'regular' })
const workspace = (id: string, sessions: TerminalSession[]): Workspace =>
    ({ id, name: `project ${id}`, path: '/tmp', sessions, createdAt: 0 }) as Workspace

test('T840 a thread knows its parent and its fork; other pairs give none', () => {
    const workspaces = [workspace('w1', [session('lead'), session('thread'), session('worker')]), workspace('w2', [session('far')])]
    const anchor = { turnTs: '2026-12-01T00:00:00.000Z' }
    const relations: SessionRelation[] = [
        { from: 'lead', to: 'thread', kind: 'opened', at: 1000, anchor },
        { from: 'lead', to: 'worker', kind: 'opened', at: 2000 },
        { from: 'lead', to: 'dismissed', kind: 'opened', at: 3000, anchor, dismissed: true },
        { from: 'closed', to: 'orphan', kind: 'opened', at: 4000, anchor },
        { from: 'thread', to: 'far', kind: 'opened', at: 5000, anchor }
    ]
    expect([...threadOriginsOf(relations, workspaces)]).toEqual([
        ['thread', { parentId: 'lead', parentName: 'name lead', forkedAt: 1000 }],
        ['far', { parentId: 'thread', parentName: 'name thread', forkedAt: 5000 }]
    ])
})
