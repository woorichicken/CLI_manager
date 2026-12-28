import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import type { Workspace } from '../../src/shared/types'
import { git, newRepo, newRoot } from './fixtures/git-shapes'
import { closeApp, launchAppWithWorkspaces, type LaunchResult, type SeedWorkspace } from './helpers'

test.describe('T1939 removing a saved worktree', () => {
    let root: string
    let repo: string
    let app: LaunchResult

    test.beforeEach(() => {
        root = newRoot()
        repo = newRepo(path.join(root, 'repo'))
    })

    async function launch(children: SeedWorkspace[] = []) {
        app = await launchAppWithWorkspaces([{ id: 'parent', name: 'Repo', path: repo, sessions: [] }, ...children], {
            noTerminals: true,
            settings: { showHomeWorkspace: false, showWorktrees: false },
            env: {
                HOME: root, ZDOTDIR: root, CLIMANAGER_HOME: path.join(root, 'manager'),
                CLAUDE_CONFIG_DIR: path.join(root, 'claude'), CODEX_HOME: path.join(root, 'codex')
            }
        })
    }

    test.afterEach(async () => {
        if (app) await closeApp(app)
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 })
    })

    const rows = (): Workspace[] => JSON.parse(fs.readFileSync(path.join(app.userDataDir, 'config.json'), 'utf8')).workspaces
    const remove = (id: string) => app.page.evaluate(id => window.api.removeWorkspace(id), id)
    const sync = async () => {
        const result = await app.page.evaluate(() => window.api.syncWorktreeWorkspaces())
        expect(result.success, result.error).toBe(true)
    }
    async function create() {
        const added = await app.page.evaluate(() => window.api.addWorktreeWorkspace('parent', 'topic'))
        expect(added.success, added.error).toBe(true)
        return added.data!
    }

    test('the same worktree can be removed after only its device number changes', async () => {
        await launch()
        const tree = await create()
        const marker = path.join(tree.path, '.git')
        await app.app.evaluate((_, target) => {
            const files = process.getBuiltinModule('fs/promises')
            const lstat = files.lstat
            files.lstat = (async (...args: Parameters<typeof lstat>) => {
                const file = await lstat(...args)
                if (String(args[0]) === target && file && typeof file.dev === 'bigint') {
                    file.dev += 1n
                    process.env.T1939_REMOUNTED = target
                }
                return file
            }) as typeof lstat
        }, marker)
        const result = await remove(tree.id)
        expect(await app.app.evaluate(() => process.env.T1939_REMOUNTED)).toBe(marker)
        expect.soft(fs.existsSync(tree.path)).toBe(false)
        expect.soft(git(repo, 'branch', '--list', 'topic')).toBe('')
        expect(result).toBe(true)
        expect(rows().some(w => w.id === tree.id)).toBe(false)
    })

    for (const replacement of ['detached', 'same branch']) {
        test(`a new tree at the saved path survives removal after sync (${replacement})`, async () => {
            await launch()
            const detached = replacement === 'detached'
            const folder = path.join(root, 'outside')
            if (!detached) {
                git(repo, 'worktree', 'add', '-q', '-b', 'topic', folder)
                await sync()
            }
            const tree = detached ? await create() : rows().find(w => w.path === folder)!
            git(repo, 'worktree', 'remove', tree.path)
            if (detached) git(repo, 'worktree', 'add', '-q', '--detach', tree.path)
            else git(repo, 'worktree', 'add', '-q', tree.path, 'topic')
            const draft = path.join(tree.path, 'draft.txt')
            if (detached) fs.writeFileSync(draft, 'unsaved')
            await sync()
            expect(rows().some(w => w.id === tree.id)).toBe(true)
            const result = await remove(tree.id)
            expect.soft(fs.existsSync(tree.path)).toBe(true)
            if (detached) expect.soft(fs.existsSync(draft) && fs.readFileSync(draft, 'utf8')).toBe('unsaved')
            expect.soft(git(repo, 'worktree', 'list', '--porcelain')).toContain(`worktree ${tree.path}\n`)
            expect.soft(git(repo, 'branch', '--list', 'topic')).toContain('topic')
            expect.soft(result).toMatchObject({ notice: expect.stringContaining(tree.path) })
            expect(rows().some(w => w.id === tree.id)).toBe(false)
        })
    }

    async function legacyTree() {
        const folder = path.join(root, 'legacy')
        git(repo, 'worktree', 'add', '-q', '-b', 'topic', folder)
        await launch([{ id: 'old', name: 'topic', path: folder, parentWorkspaceId: 'parent', branchName: 'topic', createdAt: Date.now(), sessions: [] }])
        expect(rows().find(w => w.id === 'old')).not.toHaveProperty('worktreeFileId')
        return folder
    }

    for (const synced of [false, true]) {
        for (const content of ['untracked file', 'initialized submodule']) {
            test(`a legacy row removes its own tree with an ${content} (synced: ${synced})`, async () => {
                if (content === 'initialized submodule') {
                    git(repo, 'submodule', 'add', '-q', newRepo(path.join(root, 'module')), 'child')
                    git(repo, 'commit', '-qm', 'add child')
                }
                const folder = await legacyTree()
                if (content === 'untracked file') fs.writeFileSync(path.join(folder, 'draft.txt'), 'draft')
                else {
                    git(folder, 'submodule', 'update', '--init')
                    expect(fs.readFileSync(path.join(folder, 'child', 'a.txt'), 'utf8')).toBe('one\n')
                    expect(git(folder, 'status', '--porcelain')).toBe('')
                }
                if (synced) {
                    await sync()
                    const marker = fs.lstatSync(path.join(folder, '.git'), { bigint: true })
                    expect(rows().find(w => w.id === 'old')?.worktreeFileId).toBe(`${marker.ino}:${marker.birthtimeNs}`)
                }
                expect(await remove('old')).toBe(true)
                expect(fs.existsSync(folder)).toBe(false)
                expect(git(repo, 'branch', '--list', 'topic')).toBe('')
                expect(rows().some(w => w.id === 'old')).toBe(false)
            })
        }

        test(`a legacy row never adopts a replacement on the same branch (synced first: ${synced})`, async () => {
            const folder = await legacyTree()
            if (synced) await sync()
            const savedId = rows().find(w => w.id === 'old')?.worktreeFileId
            if (synced) expect(savedId).toBeTruthy()
            git(repo, 'worktree', 'remove', folder)
            git(repo, 'worktree', 'add', '-q', folder, 'topic')
            const draft = path.join(folder, 'draft.txt')
            fs.writeFileSync(draft, 'new tree')
            await sync()
            expect(rows().find(w => w.id === 'old')?.worktreeFileId).toBe(savedId)
            expect(await remove('old')).toMatchObject({ notice: expect.stringContaining(folder) })
            expect(fs.readFileSync(draft, 'utf8')).toBe('new tree')
            expect(git(repo, 'branch', '--list', 'topic')).toContain('topic')
            expect(rows().some(w => w.id === 'old')).toBe(false)
        })
    }

    test('a null file ID stays null when the worktree becomes available', async () => {
        await launch()
        const folder = path.join(root, 'locked')
        git(repo, 'worktree', 'add', '-q', '-b', 'topic', folder)
        git(repo, 'worktree', 'lock', folder)
        await sync()
        const tree = rows().find(w => w.path === folder)!
        expect(tree.worktreeFileId).toBeNull()
        git(repo, 'worktree', 'unlock', folder)
        await sync()
        expect(rows().find(w => w.id === tree.id)?.worktreeFileId).toBeNull()
        expect(await remove(tree.id)).toMatchObject({ notice: expect.stringContaining(folder) })
        expect(fs.existsSync(folder)).toBe(true)
    })

    test('detaching the original tree does not authorize discarding edits or deleting its branch', async () => {
        await launch()
        const tree = await create()
        git(tree.path, 'switch', '-q', '--detach')
        const file = path.join(tree.path, 'a.txt')
        fs.writeFileSync(file, 'local change')
        const result = await remove(tree.id)
        expect.soft(fs.existsSync(file) && fs.readFileSync(file, 'utf8')).toBe('local change')
        expect.soft(result).toMatchObject({ error: 'Kept uncommitted changes. Move or discard them, then delete this workspace.' })
        expect.soft(git(repo, 'branch', '--list', 'topic')).toContain('topic')
        expect(rows().some(w => w.id === tree.id)).toBe(true)
        git(tree.path, 'restore', 'a.txt')
        expect(await remove(tree.id)).toBe(true)
        expect(fs.existsSync(tree.path)).toBe(false)
        expect(git(repo, 'branch', '--list', 'topic')).toContain('topic')
    })
})
