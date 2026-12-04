import { test, expect } from '@playwright/test'
import { relatedForPhone } from '../../src/main/phone/phoneRelated'
import { isTalkSession } from '../../src/renderer/src/utils/relatedSessions'
import type { SessionRelation, TerminalSession, Workspace } from '../../src/shared/types'

/**
 * T289 — the «Talk» tag reads the session's role, not a «대화:» name (decision 0015; the person, 2026-12-04: the
 * «AI:» · «대화:» prefixes go from session names). No Electron.
 *
 *  isTalkSession: role talk with no prefix → Talk · an old «대화:» name with no role → Talk (fallback) · role work
 *  with a «대화:» name → not Talk · no role and no prefix → not Talk.
 *  relatedForPhone carries the role on each row, so the phone's sheet makes the same call (PhoneRelatedSheet uses
 *  isTalkSession on the row); a session with no role sends no `role` key.
 */

const LEAD = 't289-lead-0000-4000-8000-000000000001'
const TALK = 't289-talk-0000-4000-8000-000000000002'
const OLD = 't289-old-00000-4000-8000-000000000003'
const WORK = 't289-work-0000-4000-8000-000000000004'

const session = (id: string, name: string, role?: TerminalSession['role']): TerminalSession =>
    ({ id, name, cwd: '/tmp', ...(role ? { role } : {}) }) as TerminalSession

test.describe('T289 Talk by role', () => {
    test('isTalkSession reads the role; the «대화:» name only when there is no role', () => {
        expect(isTalkSession({ name: 'design talk', role: 'talk' })).toBe(true)
        expect(isTalkSession({ name: '대화: design talk' })).toBe(true)
        expect(isTalkSession({ name: '대화: design talk', role: null })).toBe(true)
        expect(isTalkSession({ name: '대화: design talk', role: 'work' })).toBe(false)
        expect(isTalkSession({ name: 'design talk', role: 'lead' })).toBe(false)
        expect(isTalkSession({ name: 'design talk' })).toBe(false)
    })

    test('the phone rows carry the role, so the sheet tags the same sessions', () => {
        const ws: Workspace = {
            id: 'w', name: 'T289', path: '/tmp', createdAt: 0,
            sessions: [session(LEAD, 'lead', 'lead'), session(TALK, 'design talk', 'talk'), session(OLD, '대화: old talk'), session(WORK, '대화: worker', 'work')]
        } as Workspace
        const relations: SessionRelation[] = [
            { from: LEAD, to: TALK, kind: 'opened', at: 1 },
            { from: LEAD, to: OLD, kind: 'opened', at: 2 },
            { from: LEAD, to: WORK, kind: 'opened', at: 3 }
        ]
        const listed = ws.sessions.map((s) => ({ workspace: ws, session: s }))
        const sheet = relatedForPhone(relations, listed, [ws], LEAD)!
        const byId = new Map(sheet.below.map((row) => [row.id, row]))
        expect(byId.get(TALK)!.role).toBe('talk')
        expect(byId.get(WORK)!.role).toBe('work')
        expect('role' in byId.get(OLD)!).toBe(false)
        expect(sheet.below.filter((row) => isTalkSession(row)).map((row) => row.id).sort()).toEqual([OLD, TALK].sort())
    })
})
