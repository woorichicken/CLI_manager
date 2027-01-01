import { test, expect } from '@playwright/test'
import { countHiddenBelow, endChoice, endSessionPrompt } from '../../src/renderer/src/utils/endSessionPrompt'
import type { SessionRelation, TerminalSession, Workspace } from '../../src/shared/types'

/**
 * T1540 (unit) — ending a session does not end the sessions under it that a person hid, whichever button is pressed: the
 * question says so in one line. They are no reason to ask: with nothing else to ask about, the session ends at once, as
 * before. «End All N» counts what it ends.
 */

const session = (id: string, extra: Partial<TerminalSession> = {}): TerminalSession => ({ id, name: `name ${id}`, cwd: '/tmp', type: 'regular', ...extra }) as TerminalSession
const workspace = (id: string, sessions: TerminalSession[], extra: Partial<Workspace> = {}): Workspace => ({ id, name: id, path: `/tmp/${id}`, sessions, createdAt: 0, ...extra }) as Workspace
const opened = (from: string, to: string, extra: Partial<SessionRelation> = {}): SessionRelation => ({ from, to, kind: 'opened', at: 1, ...extra }) as SessionRelation

test('T1540 the hidden sessions under it are counted, at any depth and in any project, and nothing else', () => {
    const workspaces = [
        workspace('one', [
            session('lead'), session('worker'), session('hidden-a', { putAway: 'hidden-a' }), session('under-a', { putAway: 'hidden-a' }), session('under-worker', { putAway: 'x' }),
            session('thread'), session('autocron', { hidden: true }), session('unpaired', { putAway: 'unpaired' }), session('elsewhere', { putAway: 'elsewhere' })
        ]),
        workspace('two', [session('other-project', { putAway: 'y' })]),
        workspace('tree', [session('in-worktree', { putAway: 'z' })], { parentWorkspaceId: 'one' })
    ]
    const relations = [
        opened('lead', 'worker'), opened('lead', 'hidden-a'), opened('hidden-a', 'under-a'), opened('worker', 'under-worker'), opened('lead', 'other-project'), opened('lead', 'in-worktree'),
        opened('lead', 'thread', { anchor: { turnTs: '2026-12-04T00:00:00Z' } } as Partial<SessionRelation>), opened('lead', 'autocron'), opened('lead', 'unpaired', { dismissed: true })
    ]
    const count = (id: string): number => countHiddenBelow(relations, id, workspaces, [])
    expect(count('lead')).toBe(5)
    expect(count('worker')).toBe(1)
    expect(count('hidden-a')).toBe(1)
    expect(count('under-a')).toBe(0)
    expect(count('elsewhere')).toBe(0)
    expect(count('gone')).toBe(0)
})

const STOPPED = 'What runs in it is stopped, and it leaves the list.'

test('T1540 only hidden sessions under it and nothing running: no question, as before', () => {
    for (const hidden of [0, 1, 3]) expect(endSessionPrompt('Lead', [], false, hidden), `${hidden}`).toBeNull()
})

test('T1540 the line joins the questions there were; «End All» does not count the hidden ones', () => {
    const running = endSessionPrompt('Lead', [], true, 2)!
    expect(running).toMatchObject({ message: 'End “Lead”?', detail: `${STOPPED}\n\n2 hidden sessions under it keep running.`, buttons: ['Cancel', 'Terminate'] })
    expect([endChoice(running, 0), endChoice(running, 1)]).toEqual(['cancel', 'this'])
    expect(endSessionPrompt('Lead', [], true, 1)!.detail).toBe(`${STOPPED}\n\n1 hidden session under it keeps running.`)

    const below = endSessionPrompt('Lead', ['Worker', 'Helper'], true, 2)!
    expect(below.buttons).toEqual(['Cancel', 'End This Only', 'End All 3'])
    expect(below.detail!.split('\n')).toEqual([
        '2 sessions sit under it:', '• Worker', '• Helper', '', 'End This Only leaves them running.', 'End All stops whatever runs in them too.',
        'Its running processes will be terminated.', '2 hidden sessions under it keep running.'
    ])
    expect(endSessionPrompt('Lead', ['Worker'], false, 1)!.detail!.split('\n').at(-1)).toBe('1 hidden session under it keeps running.')
})

test('T1540 nothing hidden under it: every question is word for word what it was', () => {
    expect(endSessionPrompt('Lead', [], false, 0)).toBeNull()
    for (const [below, running] of [[[], true], [['Worker'], false], [['Worker', 'Helper'], true]] as Array<[string[], boolean]>) {
        const prompt = endSessionPrompt('Lead', below, running, 0)
        expect(prompt).toEqual(endSessionPrompt('Lead', below, running))
        expect(JSON.stringify(prompt)).not.toContain('hidden')
    }
})
