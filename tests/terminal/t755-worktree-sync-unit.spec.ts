import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { lstat, realpath } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { runInNewContext } from 'node:vm'
import { withoutWorkspace } from '../../src/shared/worktreeRows'
import { simpleGit } from 'simple-git'
import ts from 'typescript'
import { phoneListed } from '../../src/main/phone/phoneListed'
import { WorktreeEdits } from '../../src/main/worktreeEdits'
import type { UserSettings, Workspace } from '../../src/shared/types'

// Run the main-process functions without starting Electron. Each store read returns a snapshot.
const source = ts.createSourceFile('index.ts', readFileSync(require.resolve('../../src/main/index.ts'), 'utf8'), ts.ScriptTarget.Latest)
const functions = ['storedWorkspaces', 'eachWorkspace', 'worktreeFile', 'worktreeMatch', 'folderIdentity', 'parseWorktreeListPorcelain', 'syncWorktreeWorkspaces']
const body = source.statements
    .filter(node => ts.isFunctionDeclaration(node) && functions.includes(node.name?.text ?? ''))
    .map(node => node.getText(source)).join('\n')
const channels = ['add-workspace', 'add-worktree-workspace', 'remove-workspace']
const handlers: string[] = []
const collectHandlers = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && node.expression.getText(source) === 'ipcMain.handle'
        && ts.isStringLiteral(node.arguments[0]) && channels.includes(node.arguments[0].text)) handlers.push(node.getText(source))
    ts.forEachChild(node, collectHandlers)
}
collectHandlers(source)
const script = ts.transpileModule([body, ...handlers].join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText

const reads = {
    listing: () => false,
    read: (_folder: string, _kind: string, run: () => Promise<unknown>) => run()
}

const savedFile = async () => ({ isFile: () => true, dev: 1n, ino: 1n, birthtimeNs: 1n, ctimeMs: 1n })
const parent: Workspace = { id: 'repo', path: '/repo', name: 'repo', createdAt: 1, sessions: [] }
const child: Workspace = { ...parent, createdAt: 2, id: 'tree', parentWorkspaceId: parent.id, path: '/tree', name: 'topic', branchName: 'topic', sessions: [] }
const session = { id: 'task', name: 'task', cwd: child.path, type: 'regular' as const }

function fixture(initial: Workspace[], scan: () => Promise<string> = async () => '') {
    const state = { workspaces: structuredClone(initial), settings: {} }
    const store = {
        get: (key: keyof typeof state) => structuredClone(state[key]),
        set: (key: 'workspaces', value: Workspace[]) => { state[key] = structuredClone(value) }
    }
    const listed: string[] = []
    const { syncWorktreeWorkspaces: sync } = runInNewContext(
        script + '\n;({syncWorktreeWorkspaces})',
        { store, lstat: savedFile, realpath: async (folder: string) => folder, workspaceReads: { ...reads, listedWorktree: (folder: string) => listed.push(folder) }, worktreeEdits: new WorktreeEdits(() => {}), broadcast: () => {},
            readWorktrees: async (_dir: string, apply: (list: string) => boolean) => {
                const list = await scan()
                return apply(list)
            }, path, uuidv4: () => 'imported', ipcMain: { handle: () => undefined } }
    )
    return { state, sync, listed }
}

/** The three handlers that wait before they save. `during` runs while the folder dialog or Git is still busy. */
function editFixture(initial: Workspace[], during: (state: { workspaces: Workspace[] }) => void, removeFails = false, trees = 'worktree /tree\nbranch refs/heads/topic\n\n') {
    const state = { workspaces: structuredClone(initial), settings: {} }
    const calls: Record<string, (event: unknown, ...args: unknown[]) => Promise<unknown>> = {}
    const deletedBranches: string[] = []
    const forgotten: string[] = []
    const killed: string[] = []
    let ids = 0
    runInNewContext(script, {
        worktreeEdits: new WorktreeEdits(() => {}),
        store: {
            get: (key: keyof typeof state) => structuredClone(state[key]),
            set: (key: 'workspaces', value: Workspace[]) => { state[key] = structuredClone(value) }
        },
        process, lstat: savedFile,
        simpleGit: () => ({
            env: () => {},
            checkIsRepo: async () => true,
            raw: async (args: string[]) => {
                if (args[1] === 'list') return trees
                during(state)
                if (removeFails) throw new Error('is not a working tree')
            },
            branch: async (args?: string[]) => {
                if (args) deletedBranches.push(args[1])
                return { all: ['main'], current: 'main' }
            }
        }),
        dialog: {
            showOpenDialog: async () => {
                during(state)
                return { canceled: false, filePaths: ['/picked'] }
            }
        },
        endedSessions: { finishWhere: () => {} },
        ipcMain: { handle: (channel: string, handler: (typeof calls)[string]) => { calls[channel] = handler } },
        terminalManager: { killTerminal: (id: string) => killed.push(id) },
        controlApiService: { forgetSession: (id: string) => forgotten.push(id) },
        checklists: { forgetWorkspace: () => undefined }, withoutWorkspace,
        existsSync: (file: string) => file === '/link/tree',
        workspaceReads: reads,
        realpath: async (file: string) => {
            if (file === '/tree' && !trees) throw Object.assign(new Error(), { code: 'ENOENT' })
            return file.replace('/link', '')
        },
        mkdirSync: () => undefined,
        console: { log: () => undefined, error: () => undefined },
        path,
        uuidv4: () => `new-${++ids}`
    })
    return { state, deletedBranches, forgotten, killed, call: (channel: string, ...args: unknown[]) => calls[channel]({}, ...args) }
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

test('a legacy row can be identified while Git normalizes the same branch name', async () => {
    const name = '기능'
    const saved = { ...child, name, branchName: name.normalize('NFD') }
    const { sync, state } = fixture([parent, saved], async () => `worktree /tree\nbranch refs/heads/${name}\n\n`)
    expect(await sync()).toEqual({ removed: 0, updated: 1, imported: 0 })
    expect(state.workspaces[1]).toEqual({ ...saved, branchName: name, worktreeFileId: '1:1' })
})

test('a session created while Git is listing worktrees survives a branch update', async () => {
    const { sync, state } = fixture([parent, child], async () => {
        state.workspaces[1].sessions.push(session)
        return 'worktree /tree\nbranch refs/heads/switched\n\n'
    })
    expect((await sync()).updated).toBe(1)
    expect(state.workspaces[1]).toEqual({ ...child, branchName: 'switched', sessions: [session] })
})

test('only live worktrees in the Git answer can share the parent check', async () => {
    const { sync, listed } = fixture([parent, child], async () =>
        'worktree /repo\nbranch refs/heads/main\n\nworktree /tree\nbranch refs/heads/topic\n\n' +
        'worktree /off\nbranch refs/heads/off\nprunable missing\n\nworktree /locked\ndetached\nlocked\n\n')
    await sync()
    expect(listed).toEqual(['/tree'])
})

test('a prunable worktree keeps its saved name and position while the folder is unavailable', async () => {
    const saved = [{ ...child, name: 'My topic' }, parent]
    const { sync, state } = fixture(saved, async () =>
        'worktree /tree\nbranch refs/heads/topic\nprunable gitdir file points to non-existent location\n\n')
    expect(await sync()).toEqual({ removed: 0, updated: 0, imported: 0 })
    expect(state.workspaces).toEqual(saved)
})

test('startup treats missing sessions as empty during worktree sync', async () => {
    const { sync, state } = fixture([parent, child])
    for (const workspace of state.workspaces) Reflect.deleteProperty(workspace, 'sessions')
    expect((await sync()).removed).toBe(1)
    expect(state.workspaces.map(w => w.id)).toEqual(['repo'])
})

test('a workspace removed during a scan cannot return with its children', async () => {
    const { sync, state } = fixture([parent], async () => {
        state.workspaces = []
        return 'worktree /tree\nbranch refs/heads/topic\n\n'
    })
    expect((await sync(undefined, 'reload')).imported).toBe(0)
    expect(state.workspaces).toEqual([])
})

test('a failed scan keeps the tree, a new branch imports without a shell', async () => {
    const failed = fixture([parent, child], async () => { throw new Error('git failed') })
    expect((await failed.sync()).removed).toBe(0)
    expect(failed.state.workspaces).toEqual([parent, child])
    const fresh = fixture([parent], async () => 'worktree /tree\nbranch refs/heads/topic\n\n')
    expect((await fresh.sync(undefined, 'reload')).imported).toBe(1)
    expect(fresh.state.workspaces[1]).toMatchObject({ path: child.path, branchName: 'topic', sessions: [] })
})

const openSession = (state: { workspaces: Workspace[] }, id = parent.id): void => {
    state.workspaces.find(w => w.id === id)?.sessions.push(session)
}
const sessionIds = (state: { workspaces: Workspace[] }): string[] => state.workspaces.flatMap(w => w.sessions.map(s => s.id))

test('deleting a project keeps its worktrees as rows of their own, an empty one too: a session of it may wait for Undo', async () => {
    const empty = { ...child, id: 'empty', path: '/empty' }
    const active = { ...child, sessions: [session] }
    const { state, call, killed, forgotten } = editFixture([parent, active, empty], () => {})
    expect(await call('remove-workspace', parent.id)).toBe(true)
    expect(state.workspaces.map(row => [row.id, row.parentWorkspaceId])).toEqual([[child.id, undefined], [empty.id, undefined]])
    expect(state.workspaces[0].sessions).toEqual([session])
    const shown = (workspaces: Workspace[], showWorktrees?: boolean): string[] =>
        phoneListed({ workspaces, settings: { showWorktrees } as UserSettings, folders: [] }, []).map(item => item.session.id)
    expect(shown(state.workspaces)).toEqual([session.id])
    // with Show Worktrees off they were hidden; with their project gone they show, as that setting says
    expect([shown([parent, active, empty], false), shown(state.workspaces, false)]).toEqual([[], [session.id]])
    expect(killed).toEqual([])
    expect(forgotten).toEqual([])
})

test('a session opened while the folder dialog is up survives adding the workspace', async () => {
    const { state, call } = editFixture([parent], openSession)
    await call('add-workspace')
    expect(state.workspaces.map(w => w.path)).toEqual(['/repo', '/picked'])
    expect(sessionIds(state)).toContain(session.id)
})

test('a folder registered while its dialog is up keeps both rows, as adding it twice always did', async () => {
    const { state, call } = editFixture([parent], now => now.workspaces.push({ ...parent, id: 'other', path: '/picked', sessions: [session] }))
    await call('add-workspace')
    expect(state.workspaces.map(w => w.path)).toEqual(['/repo', '/picked', '/picked'])
    expect(sessionIds(state)).toContain(session.id)
})

test('a session opened while Git creates a worktree survives', async () => {
    const { state, call } = editFixture([parent], openSession)
    expect(await call('add-worktree-workspace', parent.id, 'topic')).toMatchObject({ success: true })
    expect(state.workspaces).toHaveLength(2)
    expect(sessionIds(state)).toContain(session.id)
})

test('creating a worktree keeps the row already stored at its path', async () => {
    const prior = { ...child, id: 'prior', path: '/repo-worktrees/topic' }
    const { state, call } = editFixture([parent, prior], () => undefined)
    await call('add-worktree-workspace', parent.id, 'topic')
    expect(state.workspaces.slice(0, 2)).toEqual([parent, prior])
    expect(state.workspaces).toHaveLength(3)
})

test('a parent removed while Git creates its worktree does not come back', async () => {
    const { state, call } = editFixture([parent], now => { now.workspaces = [] })
    expect(await call('add-worktree-workspace', parent.id, 'topic')).toMatchObject({ success: false, error: 'Parent workspace not found' })
    expect(state.workspaces).toEqual([])
})

test('removing a worktree keeps a session opened elsewhere and ends one opened in it meanwhile', async () => {
    const { state, call, forgotten, killed } = editFixture([parent, child], now => {
        openSession(now)
        now.workspaces[1].sessions.push({ ...session, id: 'late' })
    })
    expect(await call('remove-workspace', child.id)).toBe(true)
    expect(state.workspaces).toEqual([{ ...parent, sessions: [session] }])
    expect(forgotten).toEqual(['late'])
    expect(killed).toEqual(['late'])
})

test('a worktree already removed meanwhile stays removed, and a new row at its path stays', async () => {
    const again = { ...child, id: 'again', sessions: [session] }
    const { state, call } = editFixture([parent, child], now => { now.workspaces = [parent, again] })
    expect(await call('remove-workspace', child.id)).toBe(true)
    expect(state.workspaces).toEqual([parent, again])
})

test('the branch is deleted only while Git has its worktree on it', async () => {
    const removed = editFixture([parent, child], () => undefined)
    await removed.call('remove-workspace', child.id)
    expect(removed.deletedBranches).toEqual(['topic'])
    const gone = editFixture([parent, child], () => undefined, true, '')
    expect(await gone.call('remove-workspace', child.id)).toBe(true)
    expect(gone.state.workspaces).toEqual([parent])
    expect(gone.deletedBranches).toEqual([])
})

test('a legacy row on detached HEAD leaves the unconfirmed tree and saved branch alone', async () => {
    const { state, call, deletedBranches } = editFixture([parent, child], () => undefined, false, 'worktree /tree\nHEAD abc\ndetached\n\n')
    expect(await call('remove-workspace', child.id)).toEqual({ notice: notice(child.path) })
    expect(state.workspaces).toEqual([parent])
    expect(deletedBranches).toEqual([])
})

test('a worktree reached through a symlink still takes its branch with it', async () => {
    const { call, deletedBranches } = editFixture([parent, { ...child, path: '/link/tree' }], () => undefined)
    await call('remove-workspace', child.id)
    expect(deletedBranches).toEqual(['topic'])
})

// macOS can hand over Korean names decomposed (NFD); Git lists them composed (NFC).
for (const [what, saved, listed] of [
    ['folder', { path: '/한글/tree'.normalize('NFD') }, 'worktree /한글/tree\nbranch refs/heads/topic\n\n'],
    ['branch', { name: '기능'.normalize('NFD'), branchName: '기능'.normalize('NFD') }, 'worktree /tree\nbranch refs/heads/기능\n\n']
] as const) {
    test(`a worktree whose ${what} name was saved decomposed still takes its branch with it`, async () => {
        const row = { ...child, ...saved }
        const { state, call, deletedBranches } = editFixture([parent, row], () => undefined, false, listed.normalize('NFC'))
        await call('remove-workspace', row.id)
        expect(state.workspaces).toEqual([parent])
        expect(deletedBranches).toEqual([row.branchName])
    })
}

/** A real repository with `topic` checked out at the saved row's path, and the handlers on real Git. */
async function realTree(root: string, change: (at: { git: (cwd: string, ...args: string[]) => string; repo: string; tree: string }) => void, folder = 'work', sessions: Workspace['sessions'] = [],
    raw: (args: string[], run: () => PromiseLike<string>) => PromiseLike<string> = (_, run) => run()) {
    const repo = path.join(root, folder, 'repo')
    const tree = path.join(root, folder, 'tree')
    mkdirSync(repo, { recursive: true })
    const git = (cwd: string, ...args: string[]): string =>
        execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim()
    git(repo, 'init', '-q', '-b', 'main')
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'first')
    git(repo, 'worktree', 'add', '-q', '-b', 'topic', tree)
    const createdAt = Date.now()
    change({ git, repo, tree })
    const state: { workspaces: Workspace[]; settings: object } = {
        workspaces: [{ ...parent, path: repo }, { ...child, path: tree, sessions, createdAt }], settings: {}
    }
    const calls: Record<string, (event: unknown, ...args: unknown[]) => Promise<unknown>> = {}
    const forgotten: string[] = []
    const killed: string[] = []
    const { sync } = runInNewContext(script + '\n;({ sync: syncWorktreeWorkspaces })', {
        store: {
            get: (key: 'workspaces') => structuredClone(state[key]),
            set: (key: 'workspaces', value: Workspace[]) => { state[key] = structuredClone(value) }
        },
        worktreeEdits: new WorktreeEdits(() => {}),
        broadcast: () => {},
        workspaceReads: { ...reads, listedWorktree: () => {} }, process, lstat, realpath,
        readWorktrees: async (dir: string, apply: (list: string) => boolean) => {
            const list = await simpleGit(dir).raw(['worktree', 'list', '--porcelain'])
            return apply(list)
        },
        simpleGit: (dir: string) => {
            const real = simpleGit(dir)
            return {
                env: (env: object) => real.env(env),
                checkIsRepo: () => real.checkIsRepo(),
                branch: (args?: string[]) => args ? real.branch(args) : real.branch(),
                raw: (args: string[]) => raw(args, () => real.raw(args))
            }
        },
        existsSync, realpathSync, mkdirSync, path, uuidv4: () => 'imported',
        endedSessions: { finishWhere: () => {} },
        ipcMain: { handle: (channel: string, handler: (typeof calls)[string]) => { calls[channel] = handler } },
        terminalManager: { killTerminal: (id: string) => killed.push(id) },
        controlApiService: { forgetSession: (id: string) => forgotten.push(id) },
        checklists: { forgetWorkspace: () => undefined }, withoutWorkspace,
        console: { log: () => undefined, error: () => undefined }
    })
    return {
        state, tree, forgotten, killed, sync: sync as (folder?: string, mode?: 'saved' | 'reload') => Promise<unknown>,
        remove: () => calls['remove-workspace']({}, child.id),
        branches: () => git(repo, 'branch', '--format=%(refname:short)').split('\n').sort()
    }
}

const notice = (tree: string): string => `Only the row was removed: the worktree at ${tree} could not be confirmed as this row's.`

test.describe('deleting a worktree row, on real Git', () => {
    let root: string
    test.beforeEach(() => { root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 't755-tree-'))) })
    test.afterEach(() => rmSync(root, { recursive: true, force: true }))

    const replaced: Parameters<typeof realTree>[1] = ({ git, repo, tree }) => {
        git(repo, 'worktree', 'remove', tree)
        git(repo, 'worktree', 'add', '-q', '-b', 'unrelated', tree)
        writeFileSync(path.join(tree, 'draft.txt'), 'not committed')
    }
    for (const [what, synced, change] of [
        ['made again at the same path on another branch', false, replaced],
        ['made again at the same path on another branch, after a sync', true, replaced],
        ['switched to another branch', false, ({ git, tree }) => {
            git(tree, 'switch', '-q', '-c', 'unrelated')
            writeFileSync(path.join(tree, 'draft.txt'), 'not committed')
        }]
    ] as [string, boolean, Parameters<typeof realTree>[1]][]) {
        test(`a worktree ${what} is kept with its uncommitted file: only the row goes`, async () => {
            const at = await realTree(root, change, 'work', [session])
            if (synced) await at.sync()
            const result = await at.remove()
            expect(existsSync(at.tree) && readFileSync(path.join(at.tree, 'draft.txt'), 'utf8')).toBe('not committed')
            expect(at.branches()).toEqual(['main', 'topic', 'unrelated'])
            expect(at.state.workspaces.map((row) => row.id)).toEqual([parent.id])
            expect(at.forgotten).toEqual([session.id])
            expect(result).toEqual({ notice: notice(at.tree) })

            await at.sync(undefined, 'reload')
            expect(at.state.workspaces[1]).toMatchObject({ name: 'unrelated', branchName: 'unrelated', path: at.tree })
        })
    }

    const draft = (dir: string): string | false => existsSync(dir) && readFileSync(path.join(dir, 'draft.txt'), 'utf8')

    test('a folder is kept when Git cannot list its worktrees', async () => {
        const at = await realTree(root, replaced, 'work', [], (args, run) =>
            args[1] === 'list' ? Promise.reject(new Error('git failed')) : run())
        expect(await at.remove()).toEqual({ notice: notice(at.tree) })
        expect(draft(at.tree)).toBe('not committed')
        expect(at.branches()).toEqual(['main', 'topic', 'unrelated'])
        expect(at.state.workspaces.map((row) => row.id)).toEqual([parent.id])
    })

    test('a folder Git lists under another letter case is kept', async () => {
        const at = await realTree(root, ({ git, repo, tree }) => {
            git(repo, 'worktree', 'remove', tree)
            const upper = path.join(path.dirname(tree), 'TREE')
            git(repo, 'worktree', 'add', '-q', '-b', 'unrelated', upper)
            writeFileSync(path.join(upper, 'draft.txt'), 'not committed')
        })
        test.skip(!existsSync(at.tree), 'needs a volume that ignores letter case')
        expect(await at.remove()).toEqual({ notice: notice(at.tree) })
        expect(draft(at.tree)).toBe('not committed')
    })

    test('a link turned to another tree while Git lists them does not take that tree', async () => {
        const link = path.join(root, 'work', 'tree')
        const other = `${link}-other`
        const at = await realTree(root, ({ git, repo, tree }) => {
            git(repo, 'worktree', 'move', tree, `${tree}-own`)
            symlinkSync(`${tree}-own`, tree)
            git(repo, 'worktree', 'add', '-q', '-b', 'unrelated', other)
            writeFileSync(path.join(other, 'draft.txt'), 'not committed')
        }, 'work', [], (args, run) => {
            if (args[1] === 'list') { unlinkSync(link); symlinkSync(other, link) }
            return run()
        })
        at.state.workspaces[1].createdAt = Date.now()
        expect(await at.remove()).toBe(true)
        expect(draft(other)).toBe('not committed')
        expect(existsSync(`${link}-own`)).toBe(false)
        expect(at.branches()).toEqual(['main', 'unrelated'])
    })

    test('a tree on another branch keeps its index while its folder is moved aside', async () => {
        const at = await realTree(root, ({ git, tree }) => {
            git(tree, 'switch', '-q', '-c', 'unrelated')
            writeFileSync(path.join(tree, 'draft.txt'), 'staged')
            git(tree, 'add', 'draft.txt')
            renameSync(tree, `${tree}-away`)
        })
        expect(await at.remove()).toEqual({ notice: notice(at.tree) })
        renameSync(`${at.tree}-away`, at.tree)
        expect(execFileSync('git', ['show', ':draft.txt'], { cwd: at.tree, encoding: 'utf8' })).toBe('staged')
    })

    test('a tree switched away, synced and switched back is kept without claiming another branch', async () => {
        const at = await realTree(root, ({ git, tree }) => { git(tree, 'switch', '-q', '-c', 'unrelated') })
        await at.sync()
        execFileSync('git', ['switch', '-q', 'topic'], { cwd: at.tree })
        expect(await at.remove()).toEqual({ notice: notice(at.tree) })
        expect(existsSync(at.tree)).toBe(true)
    })

    for (const synced of [false, true]) {
        test(`detaching a legacy tree keeps its branch and only removes a previously confirmed tree (synced: ${synced})`, async () => {
            const at = await realTree(root, () => {})
            if (synced) await at.sync()
            execFileSync('git', ['switch', '-q', '--detach'], { cwd: at.tree })
            await at.sync()
            expect(await at.remove()).toEqual(synced ? true : { notice: notice(at.tree) })
            expect(existsSync(at.tree)).toBe(!synced)
            expect(at.branches()).toEqual(['main', 'topic'])
            expect(at.state.workspaces.map(w => w.id)).toEqual([parent.id])
        })
    }

    for (const [what, change, folder, left] of [
        ['on its own branch', () => undefined, 'work', ['main']],
        ['under a Korean folder saved decomposed', () => undefined, '한글'.normalize('NFD'), ['main']],
        ['whose folder is gone', ({ tree }) => { renameSync(tree, tree + '-moved') }, 'work', ['main']],
        ['Git no longer lists', ({ git, repo, tree }) => { git(repo, 'worktree', 'remove', tree) }, 'work', ['main', 'topic']]
    ] as [string, Parameters<typeof realTree>[1], string, string[]][]) {
        test(`a worktree ${what} is deleted as before`, async () => {
            const remote = { ...session, remote: { host: 'mini', tmux: 'clim-task' } } as unknown as Workspace['sessions'][number]
            const foreign = { ...session, id: 'foreign', fromOtherMac: { from: 'other' } }
            const at = await realTree(root, change, folder, [remote, foreign])
            expect(await at.remove()).toBe(true)
            expect(existsSync(at.tree)).toBe(false)
            expect(at.branches()).toEqual(left)
            expect(at.state.workspaces.map((row) => row.id)).toEqual([parent.id])
            expect(at.forgotten).toEqual([session.id, foreign.id])
            expect(at.killed).toEqual([])
        })
    }
})
