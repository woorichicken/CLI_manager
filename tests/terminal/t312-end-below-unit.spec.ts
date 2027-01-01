import { test, expect } from '@playwright/test'
import { endChoice, endSessionPrompt, END_PROMPT_NAMES } from '../../src/renderer/src/utils/endSessionPrompt'
import { sessionsBelow, unlistedSessionIds, withoutThreadSessions } from '../../src/renderer/src/utils/relatedSessions'
import { orderForAllSessions, sessionsInSidebarOrder } from '../../src/renderer/src/utils/sessionNavigation'
import type { SessionRelation, TerminalSession, Workspace } from '../../src/shared/types'

/**
 * T312 — ending a session that has sessions under it (fb-1204b e2cc5193), the pure parts. No Electron.
 *
 * `sessionsBelow` is what the dialog counts: the sidebar Tree's descendants (hand-added parent wins, removed pairs out),
 * over the listed sessions — reply threads and Autocron's background sessions left out, a hidden worktree's kept, a
 * child in another workspace kept. `endSessionPrompt` asks only when there is something to ask: nothing under it and
 * nothing running is no dialog; running alone is the old two-button dialog; sessions under it add a third button,
 * last, so button 1 (and Enter, the default) still ends this session alone.
 * Fails on the code before this change: neither function exists.
 */

const session = (id: string, extra: Partial<TerminalSession> = {}): TerminalSession =>
    ({ id, name: `name ${id}`, cwd: '/tmp', type: 'regular', ...extra }) as TerminalSession
const workspace = (id: string, sessions: TerminalSession[], extra: Partial<Workspace> = {}): Workspace =>
    ({ id, name: id, path: `/tmp/${id}`, sessions, createdAt: 0, ...extra }) as Workspace
const rel = (from: string, to: string, at: number, extra: Partial<SessionRelation> = {}): SessionRelation =>
    ({ from, to, kind: 'opened', at, ...extra }) as SessionRelation
/** The sidebar's listed sessions in its order, as App hands them to `sessionsBelow` (threads and background runs out). */
const listed = (relations: SessionRelation[], workspaces: Workspace[], showWorktrees = true, showPlayground = true) =>
    orderForAllSessions(sessionsInSidebarOrder(withoutThreadSessions(workspaces, unlistedSessionIds(relations, workspaces)), [], showWorktrees, showPlayground), [])
const below = (relations: SessionRelation[], id: string, workspaces: Workspace[], showWorktrees = true, showPlayground = true): string[] =>
    sessionsBelow(relations, id, listed(relations, workspaces, showWorktrees, showPlayground)).map(row => row.session.id)

test.describe('T312 sessions below · end prompt', () => {
    test('the sessions below follow the Tree', () => {
        const workspaces = [
            workspace('w1', [session('chief'), session('lead'), session('worker'), session('helper'), session('thread'), session('bg', { hidden: true }), session('gone-pair')]),
            // a child living in another project still sits under the lead
            workspace('w2', [session('other-project')]),
            // a worktree the sidebar may hide: its sessions are real
            workspace('wt', [session('in-worktree')], { parentWorkspaceId: 'w1' } as Partial<Workspace>)
        ]
        const relations = [
            rel('chief', 'lead', 1),
            rel('lead', 'worker', 2),
            rel('worker', 'helper', 3),
            rel('lead', 'other-project', 4),
            rel('lead', 'in-worktree', 5),
            // a reply thread and a background run under the lead: not in the Tree
            rel('lead', 'thread', 6, { anchor: { turnTs: '2026-12-04T00:00:00Z' } } as Partial<SessionRelation>),
            rel('lead', 'bg', 7),
            // a pair the person removed
            rel('lead', 'gone-pair', 8, { dismissed: true } as Partial<SessionRelation>)
        ]
        expect(below(relations, 'lead', workspaces)).toEqual(['worker', 'helper', 'other-project', 'in-worktree'])
        expect(below(relations, 'chief', workspaces)).toEqual(['lead', 'worker', 'helper', 'other-project', 'in-worktree'])
        expect(below(relations, 'helper', workspaces)).toEqual([])

        // a newer hand-added parent takes the worker from the lead, as in the Tree
        const moved = [...relations, rel('chief', 'worker', 9, { kind: 'manual' })]
        expect(below(moved, 'lead', workspaces)).toEqual(['other-project', 'in-worktree'])
        expect(below(moved, 'chief', workspaces)).toContain('helper')
    })

    test('the sidebar hides worktrees or the Playground: what it does not draw is not under (PR #291 review 1)', () => {
        const workspaces = [
            workspace('w1', [session('lead')]),
            workspace('wt', [session('in-worktree'), session('its-kid')], { parentWorkspaceId: 'w1' } as Partial<Workspace>),
            workspace('pg', [session('in-playground')], { isPlayground: true } as Partial<Workspace>)
        ]
        const relations = [rel('lead', 'in-worktree', 1), rel('in-worktree', 'its-kid', 2), rel('lead', 'in-playground', 3)]
        expect(below(relations, 'lead', workspaces)).toEqual(['in-worktree', 'its-kid', 'in-playground'])
        expect(below(relations, 'lead', workspaces, false)).toEqual(['in-playground'])
        expect(below(relations, 'lead', workspaces, false, false)).toEqual([])
        // a session the sidebar does not list has nothing under it there
        expect(below(relations, 'in-worktree', workspaces, false)).toEqual([])
    })

    test('each session below once: two parents, a ring', () => {
        const workspaces = [workspace('w1', [session('root'), session('a'), session('b'), session('shared'), session('ring1'), session('ring2')])]
        const relations = [
            rel('root', 'a', 1),
            rel('root', 'b', 2),
            // opened by both a and b
            rel('a', 'shared', 3),
            rel('b', 'shared', 4),
            // a ring back to the root
            rel('shared', 'ring1', 5),
            rel('ring1', 'ring2', 6),
            rel('ring2', 'root', 7)
        ]
        const ids = below(relations, 'root', workspaces)
        expect(new Set(ids).size).toBe(ids.length)
        expect(ids).not.toContain('root')
        expect([...ids].sort()).toEqual(['a', 'b', 'ring1', 'ring2', 'shared'])
        // two parents: the Tree draws «shared» under the first one only, so only that one's End All takes it (review 5)
        expect(below(relations, 'a', workspaces)).toEqual(['shared', 'ring1', 'ring2'])
        expect(below(relations, 'b', workspaces)).toEqual([])
    })

    test('no dialog when nothing needs asking; the old one when only running', () => {
        expect(endSessionPrompt('a', [], false)).toBeNull()
        const running = endSessionPrompt('a', [], true)!
        expect(running.buttons).toEqual(['Cancel', 'Terminate'])
        expect(running.message).toBe('End “a”?')
        expect(running.detail).toBe('What runs in it is stopped, and it leaves the list.')
        expect(endChoice(running, 0)).toBe('cancel')
        expect(endChoice(running, 1)).toBe('this')
    })

    test('sessions below: three buttons, this one by default', () => {
        const one = endSessionPrompt('Lead', ['Worker'], false)!
        expect(one.title).toBe('End Session')
        expect(one.message).toBe('End “Lead”?')
        expect(one.buttons).toEqual(['Cancel', 'End This Only', 'End All 2'])
        expect(one.defaultId).toBe(1)
        expect(one.cancelId).toBe(0)
        expect(one.detail).toContain('1 session sits under it:')
        expect(one.detail).toContain('• Worker')
        expect(one.detail).toContain('End This Only leaves it running.')
        expect(one.detail).not.toContain('running processes')
        expect(endChoice(one, 0)).toBe('cancel')
        expect(endChoice(one, 1)).toBe('this')
        expect(endChoice(one, 2)).toBe('all')
        // a closed box (Esc gives cancelId) or a number out of range never ends anything
        expect(endChoice(one, -1)).toBe('cancel')
        expect(endChoice(one, 3)).toBe('cancel')

        const names = Array.from({ length: END_PROMPT_NAMES + 3 }, (_, i) => `S${i}`)
        const many = endSessionPrompt('Chief', names, true)!
        expect(many.buttons[2]).toBe(`End All ${names.length + 1}`)
        expect(many.detail).toContain(`${names.length} sessions sit under it:`)
        expect(many.detail).toContain(`• S${END_PROMPT_NAMES - 1}`)
        expect(many.detail).not.toContain(`• S${END_PROMPT_NAMES}`)
        expect(many.detail).toContain('…and 3 more')
        expect(many.detail).toContain('End This Only leaves them running.')
        expect(many.detail).toContain('Its running processes will be terminated.')
        // End All does not ask about what runs under it, but says it (PR #291 review 3)
        expect(many.detail).toContain('End All stops whatever runs in them too.')
        expect(one.detail).toContain('End All stops whatever runs in it too.')
    })
})
