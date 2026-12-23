import { test, expect } from '@playwright/test'
import { buildSessionBreadcrumb } from '../../src/renderer/src/utils/sessionBreadcrumb'
import type { SessionFolder, TerminalSession, Workspace, WorkspaceFolder } from '../../src/shared/types'

/**
 * T975 — no Electron. The header path names the session folder a session sits in, next to the session (516830ad).
 */

const session = (id: string, sessionFolderId?: string): TerminalSession => ({ id, name: `name ${id}`, cwd: '/tmp', type: 'regular', ...(sessionFolderId ? { sessionFolderId } : {}) })
const workspace = (id: string, sessions: TerminalSession[], extra: Partial<Workspace> = {}): Workspace =>
    ({ id, name: `project ${id}`, path: '/tmp', sessions, createdAt: 0, ...extra }) as Workspace
const FOLDERS: WorkspaceFolder[] = [{ id: 'f1', name: 'Company', createdAt: 0 }]
const SESSION_FOLDERS: SessionFolder[] = [{ id: 'sf1', name: 'Launch', createdAt: 0 }]
const kinds = (s: TerminalSession, ws: Workspace): string[] => buildSessionBreadcrumb(s, ws, [ws], FOLDERS, SESSION_FOLDERS).map((segment) => segment.kind)

test('T975 the session folder stands between the project and the session', () => {
    const filed = session('s1', 'sf1')
    const ws = workspace('w1', [filed], { folderId: 'f1' })
    expect(buildSessionBreadcrumb(filed, ws, [ws], FOLDERS, SESSION_FOLDERS)).toEqual([
        { kind: 'folder', label: 'Company' },
        { kind: 'project', label: 'project w1' },
        { kind: 'sessionFolder', label: 'Launch' },
        { kind: 'session', label: 'name s1' }
    ])
})

test('T975 no segment for a session outside a folder, or in one that was deleted; the Playground still names it', () => {
    expect(kinds(session('s1'), workspace('w1', []))).toEqual(['project', 'session'])
    expect(kinds(session('s1', 'gone'), workspace('w1', []))).toEqual(['project', 'session'])
    expect(kinds(session('s1', 'sf1'), workspace('w1', [], { isPlayground: true, folderId: 'f1' }))).toEqual(['project', 'sessionFolder', 'session'])
})
