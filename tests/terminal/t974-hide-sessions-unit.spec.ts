import { test, expect } from '@playwright/test'
import { sessionsBelow, unlistedSessionIds, withoutThreadSessions } from '../../src/renderer/src/utils/relatedSessions'
import { hiddenSessionGroups } from '../../src/renderer/src/utils/hiddenSessions'
import { sessionHideLabel } from '../../src/renderer/src/components/Sidebar/ContextMenus'
import { sessionsInSidebarOrder } from '../../src/renderer/src/utils/sessionNavigation'
import { waitingElsewhere } from '../../src/renderer/src/phone/droplets'
import type { PhoneSession } from '../../src/shared/phone'
import type { SessionRelation, TerminalSession, Workspace } from '../../src/shared/types'

/**
 * T974 — fb-1222 6781dcc3: hiding a session with what is under it. A hidden session (`putAway`) is left out of the lists
 * the way a reply thread is, one on screen keeps its row, and the groups for «Hidden (N)» keep who was hidden with whom.
 *
 * Fails on origin/main: nothing reads `putAway`.
 */

const session = (id: string, more: Partial<TerminalSession> = {}): TerminalSession => ({ id, name: id, cwd: '/w', type: 'regular', ...more })
const workspace = (id: string, sessions: TerminalSession[]): Workspace => ({ id, name: id, path: `/${id}`, sessions, createdAt: 1 })
const opened = (from: string, to: string): SessionRelation => ({ from, to, kind: 'opened', at: 1 })

const RELATIONS = [opened('chief', 'lead'), opened('lead', 'w1'), opened('lead', 'w2'), opened('chief', 'other')]

test('hidden sessions leave the lists; one on screen keeps its row', () => {
    const all = [workspace('a', [session('chief'), session('lead', { putAway: 'lead' }), session('other')]), workspace('b', [session('w1', { putAway: 'lead' }), session('w2', { putAway: 'lead' })])]
    const unlisted = unlistedSessionIds(RELATIONS, all)
    expect([...unlisted].sort()).toEqual(['lead', 'w1', 'w2'])
    const ids = (onScreen: string[]): string[] => withoutThreadSessions(all, unlisted, onScreen).flatMap((w) => w.sessions.map((s) => s.id))
    expect(ids([])).toEqual(['chief', 'other'])
    expect(ids(['w2'])).toEqual(['chief', 'other', 'w2'])
})

test('what goes with it is what the Tree draws under it — a branch hidden earlier is not taken over', () => {
    const all = [workspace('a', [session('chief'), session('lead', { putAway: 'lead' }), session('w1', { putAway: 'lead' }), session('w2'), session('other')])]
    const entries = sessionsInSidebarOrder(withoutThreadSessions(all, unlistedSessionIds(RELATIONS, all)), [], true, true)
    expect(sessionsBelow(RELATIONS, 'chief', entries).map((row) => row.session.id)).toEqual(['other'])
})

test('groups: the one hidden first leads, a group outlives it, sidebar order between groups', () => {
    const entries = sessionsInSidebarOrder([
        workspace('a', [session('w1', { putAway: 'lead' }), session('lead', { putAway: 'lead' }), session('shown')]),
        workspace('b', [session('left', { putAway: 'gone' }), session('left2', { putAway: 'gone' })])
    ], [], true, true)
    expect(hiddenSessionGroups(entries).map((group) => [group.id, group.entries.map((entry) => entry.session.id)])).toEqual([
        ['lead', ['lead', 'w1']],
        ['gone', ['left', 'left2']]
    ])
    expect(hiddenSessionGroups([])).toEqual([])
})

test('the menu says how many go with it', () => {
    expect(sessionHideLabel({ hidden: false, others: 0 })).toBe('Hide')
    expect(sessionHideLabel({ hidden: false, others: 3 })).toBe('Hide with 3 below')
    expect(sessionHideLabel({ hidden: true, others: 0 })).toBe('Show again')
    expect(sessionHideLabel({ hidden: true, others: 3 })).toBe('Show again with 3 more')
})

test('the phone badge leaves out a hidden session: it has no row to find', () => {
    const phone = (id: string, more: Partial<PhoneSession> = {}): PhoneSession => ({ id, name: id, workspaceId: 'w', workspaceName: 'w', agent: 'claude', state: 'waiting', ...more })
    expect(waitingElsewhere([phone('a'), phone('b', { thread: true, putAway: true })], null)).toBe(1)
})
