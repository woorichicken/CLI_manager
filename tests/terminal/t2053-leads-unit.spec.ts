import { expect, test } from '@playwright/test'
import type { SessionRelation, Workspace } from '../../src/shared/types'
import { unlistedSessionIds } from '../../src/renderer/src/utils/relatedSessions'
import { mergedForest } from '../../src/renderer/src/utils/otherMacs'
import { botsView, sidebarLeads, waitingBadges } from '../../src/renderer/src/utils/sidebarLeads'

test('T2053 only listed non-bot leads in sidebar order with all Tree descendants', () => {
    const workspace = { id: 'studio', sessions: [
        { id: 'z', role: 'lead', remote: { host: 'remote' } },
        { id: 'local', role: 'lead', bot: 'fern' },
        { id: 'nested', role: 'lead' },
        { id: 'direct', role: 'work' },
        { id: 'peer', role: 'lead', remote: { host: 'remote', hostOwned: true } },
        { id: 'job', role: 'lead', hidden: true },
        { id: 'hidden', role: 'lead', putAway: 'later' },
        { id: 'thread', role: 'lead' },
        { id: 'a', role: 'lead' }
    ] } as Workspace
    const pairs: SessionRelation[] = [
        { from: 'z', to: 'nested', kind: 'opened', at: 1 },
        { from: 'nested', to: 'direct', kind: 'opened', at: 2 },
        { from: 'z', to: 'thread', kind: 'opened', at: 3, anchor: { turnTs: '2026-01-01T00:00:00.000Z' } }
    ]
    const entries = workspace.sessions.map(session => ({ workspace, session }))
    const hidden = unlistedSessionIds(pairs, [workspace])
    const forest = mergedForest(pairs, entries.filter(e => !hidden.has(e.session.id)), [])
    const leads = sidebarLeads(entries, hidden, forest, session => session.id === 'peer')
    expect(leads.map(({ session, below }) => [session.id, below])).toEqual([['z', 2], ['nested', 1], ['a', 0]])
})

test('T2053 only the unselected view counts waiting unless folded, and unknown views fall back to bots', () => {
    expect([null, 'other', 'bots', 'leads'].map(botsView)).toEqual(['bots', 'bots', 'bots', 'leads'])
    expect(waitingBadges('bots', 5, 2)).toEqual({ bots: 0, leads: 2 })
    expect(waitingBadges('leads', 5, 2)).toEqual({ bots: 5, leads: 0 })
    expect(waitingBadges('leads', 5, 2, true)).toEqual({ bots: 5, leads: 2 })
    expect(waitingBadges('bots', 5, 0)).toEqual({ bots: 0, leads: 0 })
})
