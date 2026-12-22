import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import type { Workspace } from '../../src/shared/types'

// Run the main-process functions without starting Electron. Each store read returns a snapshot.
const source = ts.createSourceFile('index.ts', readFileSync(require.resolve('../../src/main/index.ts'), 'utf8'), ts.ScriptTarget.Latest)
const functions = ['storedWorkspaces', 'ensureHomeWorkspace', 'parseWorktreeListPorcelain', 'syncWorktreeWorkspaces']
const body = source.statements
    .filter(node => ts.isFunctionDeclaration(node) && functions.includes(node.name?.text ?? ''))
    .map(node => node.getText(source)).join('\n')
const script = ts.transpileModule(body, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText

const parent: Workspace = { id: 'repo', path: '/repo', name: 'repo', createdAt: 1, sessions: [] }
const child: Workspace = { ...parent, id: 'tree', parentWorkspaceId: parent.id, path: '/tree', branchName: 'topic' }
const session = { id: 'task', name: 'task', cwd: child.path, type: 'regular' as const }

function fixture(initial: Workspace[], scan: () => Promise<string> = async () => '') {
    const state = { workspaces: structuredClone(initial), settings: { showHomeWorkspace: false } }
    const store = {
        get: (key: keyof typeof state) => structuredClone(state[key]),
        set: (key: 'workspaces', value: Workspace[]) => { state[key] = structuredClone(value) }
    }
    const simpleGit = () => ({ checkIsRepo: async () => true, raw: scan })
    const { syncWorktreeWorkspaces: sync, ensureHomeWorkspace: home } = runInNewContext(
        script + '\n;({syncWorktreeWorkspaces, ensureHomeWorkspace})',
        { store, simpleGit, path, uuidv4: () => 'imported' }
    )
    return { state, sync, home }
}

test('a missing worktree stays until its last session, even a hidden one, closes', async () => {
    const { sync, state } = fixture([parent, { ...child, sessions: [{ ...session, hidden: true }] }])
    expect((await sync()).removed).toBe(0)
    expect(state.workspaces[1].sessions[0].id).toBe(session.id)
    state.workspaces[1].sessions = []
    expect((await sync()).removed).toBe(1)
    expect(state.workspaces).toEqual([parent])
})

test('detached HEAD keeps a known tree and its branch, but never imports an unknown one', async () => {
    const { sync, state } = fixture([parent, child], async () =>
        'worktree /tree\nHEAD abc\ndetached\n\nworktree /other\nHEAD def\ndetached\n\n')
    expect(await sync()).toEqual({ removed: 0, updated: 0, imported: 0 })
    expect(state.workspaces).toEqual([parent, child])
})

test('a session created while Git is listing worktrees survives a branch update', async () => {
    const { sync, state } = fixture([parent, child], async () => {
        state.workspaces[1].sessions.push(session)
        return 'worktree /tree\nbranch refs/heads/switched\n\n'
    })
    expect((await sync()).updated).toBe(1)
    expect(state.workspaces[1]).toEqual({ ...child, branchName: 'switched', sessions: [session] })
})

test('a prunable worktree keeps its saved name and position while the folder is unavailable', async () => {
    const saved = [{ ...child, name: 'My topic' }, parent]
    const { sync, state } = fixture(saved, async () =>
        'worktree /tree\nbranch refs/heads/topic\nprunable gitdir file points to non-existent location\n\n')
    expect(await sync()).toEqual({ removed: 0, updated: 0, imported: 0 })
    expect(state.workspaces).toEqual(saved)
})

test('startup treats missing sessions as empty during worktree sync and Home cleanup', async () => {
    const { sync, home, state } = fixture([parent, child, { ...parent, id: 'home', isHome: true }])
    for (const workspace of state.workspaces) Reflect.deleteProperty(workspace, 'sessions')
    expect((await sync()).removed).toBe(1)
    expect(state.workspaces.map(w => w.id)).toEqual(['repo', 'home'])
    home()
    expect(state.workspaces.map(w => w.id)).toEqual(['repo'])
})

test('a workspace removed during a scan cannot return with its children', async () => {
    const { sync, state } = fixture([parent], async () => {
        state.workspaces = []
        return 'worktree /tree\nbranch refs/heads/topic\n\n'
    })
    expect((await sync()).imported).toBe(0)
    expect(state.workspaces).toEqual([])
})

test('a failed scan keeps the tree, a new branch imports without a shell', async () => {
    const failed = fixture([parent, child], async () => { throw new Error('git failed') })
    expect((await failed.sync()).removed).toBe(0)
    expect(failed.state.workspaces).toEqual([parent, child])
    const fresh = fixture([parent], async () => 'worktree /tree\nbranch refs/heads/topic\n\n')
    expect((await fresh.sync()).imported).toBe(1)
    expect(fresh.state.workspaces[1]).toMatchObject({ path: child.path, branchName: 'topic', sessions: [] })
})

test('turning Home off only removes it once its sessions are gone', () => {
    const { home, state } = fixture([{ ...parent, isHome: true, sessions: [session] }])
    home()
    expect(state.workspaces[0]?.sessions).toEqual([session])
    state.workspaces[0].sessions = []
    home()
    expect(state.workspaces).toEqual([])
})
