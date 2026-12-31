import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { runInNewContext } from 'node:vm'
import { simpleGit } from 'simple-git'
import ts from 'typescript'
import { listWorktrees, WorkspaceReads } from '../../src/main/workspaceReads'
import { WorktreeEdits } from '../../src/main/worktreeEdits'
import { withoutWorkspace } from '../../src/shared/worktreeRows'
import { git, newRepo, newRoot } from './fixtures/git-shapes'

const KEPT = 'Git could not remove the worktree. Its workspace and branch were kept.'
const leftAt = (tree: string) => `Git removed the worktree’s registration but could not delete all of its folder at ${tree}. The branch was kept.`

const HELPERS = ['parseWorktreeListPorcelain', 'eachWorkspace', 'folderIdentity', 'worktreeFile', 'worktreeMatch']
const source = ts.createSourceFile('index.ts', fs.readFileSync(path.resolve(__dirname, '../../src/main/index.ts'), 'utf8'), ts.ScriptTarget.Latest)
const handlers: string[] = []
const find = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && node.expression.getText(source) === 'ipcMain.handle' && node.arguments[0].getText(source) === "'remove-workspace'") handlers.push(node.getText(source))
    ts.forEachChild(node, find)
}
find(source)
const helpers = source.statements.filter((node) => ts.isFunctionDeclaration(node) && HELPERS.includes(node.name?.text ?? '')).map((node) => node.getText(source))
const script = ts.transpileModule([...helpers, ...handlers].join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText

type Raw = (args: string[]) => Promise<string>

test.describe('T2125 what a worktree removal that Git could not finish says', () => {
    test.setTimeout(15_000)
    let root: string
    let repo: string
    let tree: string

    test.beforeEach(() => {
        root = newRoot()
        repo = newRepo(path.join(root, 'repo'))
        fs.writeFileSync(path.join(repo, '.gitignore'), 'dist/\n')
        git(repo, 'add', '.')
        git(repo, 'commit', '-qm', 'ignore dist')
        tree = path.join(root, 'tree')
        git(repo, 'worktree', 'add', '-q', '-b', 'topic', tree)
    })
    test.afterEach(() => {
        for (const stuck of [path.join(tree, 'dist'), registration()]) if (fs.existsSync(stuck)) fs.chmodSync(stuck, 0o755)
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 })
    })

    const registration = () => path.join(repo, '.git', 'worktrees', 'tree')

    /** An ignored folder Git may not empty, as when a build is still writing into it. */
    function blockRemoval(): void {
        fs.mkdirSync(path.join(tree, 'dist'))
        fs.writeFileSync(path.join(tree, 'dist', 'out'), 'built')
        fs.chmodSync(path.join(tree, 'dist'), 0o555)
    }

    async function remove(around: (args: string[], run: Raw) => Promise<string> = (args, run) => run(args), saved = tree) {
        let workspaces: unknown[] = [
            { id: 'parent', name: 'Repo', path: repo, createdAt: 1, sessions: [] },
            { id: 'topic', name: 'topic', path: saved, parentWorkspaceId: 'parent', branchName: 'topic', createdAt: Date.now() + 1_000, sessions: [{ id: 'worker', name: 'worker' }] }
        ]
        const ended: string[] = []
        const store = { get: () => workspaces, set: (_key: string, value: unknown[]) => { workspaces = value } }
        const calls = new Map<string, (event: unknown, id?: string) => Promise<unknown>>()
        let removals = 0
        runInNewContext(script, {
            store, storedWorkspaces: () => workspaces, path, process,
            withoutWorkspace,
            realpath: fs.promises.realpath,
            lstat: fs.promises.lstat,
            ipcMain: { handle: (channel: string, fn: (event: unknown, id?: string) => Promise<unknown>) => calls.set(channel, fn) },
            simpleGit: (folder: string) => {
                const real = simpleGit(folder)
                const raw: Raw = async (args) => real.raw(args)
                return { env: () => undefined, branch: (args: string[]) => real.branch(args), raw: (args: string[]) => {
                    if (args[1] === 'remove') removals++
                    return around(args, raw)
                } }
            },
            workspaceReads: new WorkspaceReads(() => undefined), worktreeEdits: new WorktreeEdits(() => undefined),
            endedSessions: { finishWhere: () => undefined }, checklists: { forgetWorkspace: () => undefined },
            terminalManager: { killTerminal: (id: string) => ended.push(id) }, controlApiService: { forgetSession: () => undefined },
            listWorktrees, AbortSignal, setTimeout, clearTimeout, console: { log: () => undefined, error: () => undefined }
        })
        const answer = await calls.get('remove-workspace')!({}, 'topic')
        return { answer: JSON.parse(JSON.stringify(answer)), ended, removals, rows: (workspaces as { id: string }[]).map((row) => row.id) }
    }

    const registered = () => git(repo, 'worktree', 'list', '--porcelain').includes(`${tree}\n`)

    test('a removal that dropped the registration says so, and keeps the branch, row and terminal', async () => {
        blockRemoval()
        expect(await remove()).toEqual({ answer: { error: leftAt(tree) }, ended: [], removals: 1, rows: ['parent', 'topic'] })
        expect(registered()).toBe(false)
        expect(fs.existsSync(path.join(tree, 'dist', 'out'))).toBe(true)
        expect(git(repo, 'branch', '--list', 'topic')).toContain('topic')
    })

    for (const stuck of [false, true]) {
        test(`a folder named like the words of Git does not count as a second failure${stuck ? ', and a real one does' : ''}`, async () => {
            const named = path.join(root, 'failed to delete staging')
            git(repo, 'worktree', 'move', tree, named)
            tree = named
            blockRemoval()
            if (stuck) fs.chmodSync(registration(), 0o555)
            expect((await remove()).answer).toEqual({ error: stuck ? KEPT : leftAt(tree) })
            expect(registered()).toBe(stuck)
        })
    }

    test('a repository kept beside the folder, under its name and more, is not taken for the folder', async () => {
        const kept = `${tree}' metadata`
        git(repo, 'init', '-q', '--separate-git-dir', kept)
        const entry = path.join(kept, 'worktrees', 'tree')
        fs.chmodSync(entry, 0o555)
        try {
            expect((await remove()).answer).toEqual({ error: KEPT })
            expect(fs.existsSync(tree)).toBe(false)
            expect(registered()).toBe(true)
        } finally {
            fs.chmodSync(entry, 0o755)
        }
    })

    test('a bare repository, whose list is then empty of worktrees, says so too', async () => {
        git(repo, 'config', 'core.bare', 'true')
        blockRemoval()
        expect((await remove()).answer).toEqual({ error: leftAt(tree) })
        expect(registered()).toBe(false)
    })

    test('a removal Git refused outright still says the workspace was kept', async () => {
        git(repo, 'worktree', 'lock', tree)
        expect((await remove()).answer).toEqual({ error: KEPT })
        expect(registered()).toBe(true)
    })

    test('a reason for a lock that quotes such a failure is not taken for one', async () => {
        git(repo, 'worktree', 'lock', '--reason', `error: failed to delete '${tree}': Permission denied`, tree)
        expect((await remove()).answer).toEqual({ error: KEPT })
        expect(registered()).toBe(true)
    })

    test('a registration Git could not delete either is not said to be removed', async () => {
        blockRemoval()
        fs.chmodSync(registration(), 0o555)
        expect((await remove()).answer).toEqual({ error: KEPT })
        expect(registered()).toBe(true)
    })

    test('a registration Git could not delete, with its folder gone, is not said to be removed', async () => {
        fs.chmodSync(registration(), 0o555)
        expect((await remove()).answer).toEqual({ error: KEPT })
        expect(fs.existsSync(tree)).toBe(false)
        expect(registered()).toBe(true)
    })

    test('words of Git the app cannot read leave its own as they were', async () => {
        blockRemoval()
        const { answer } = await remove(async (args, run) => {
            if (args[1] !== 'remove') return run(args)
            return run(args).catch(() => { throw new Error(`error: '${tree}' 삭제에 실패했습니다: Permission denied`) })
        })
        expect(answer).toEqual({ error: KEPT })
    })

    test('what happens to the folder or the list right after the failure does not change what is said', async () => {
        blockRemoval()
        const { answer } = await remove(async (args, run) => {
            if (args[1] !== 'remove') return run(args)
            return run(args).catch((error) => {
                fs.renameSync(tree, `${tree}-moved`)
                fs.chmodSync(path.join(`${tree}-moved`, 'dist'), 0o755)
                git(repo, 'worktree', 'add', '-q', '-f', tree, 'topic')
                throw error
            })
        })
        expect(answer).toEqual({ error: leftAt(tree) })
    })

    test('a folder something else removed first is answered as before', async () => {
        const { answer } = await remove(async (args, run) => {
            if (args[1] === 'remove') {
                git(repo, 'worktree', 'remove', '--force', tree)
                fs.mkdirSync(tree)
            }
            return run(args)
        })
        expect(answer).toEqual({ error: KEPT })
    })

    test('a row that names the folder by a link is told where the folder is, also when the link moved', async () => {
        blockRemoval()
        const link = path.join(root, 'link')
        fs.symlinkSync(tree, link)
        const { answer } = await remove(async (args, run) => {
            if (args[1] === 'remove') {
                fs.unlinkSync(link)
                fs.mkdirSync(path.join(root, 'elsewhere'))
                fs.symlinkSync(path.join(root, 'elsewhere'), link)
            }
            return run(args)
        }, link)
        expect(answer).toEqual({ error: leftAt(tree) })
    })

    test('a removal that works answers as before', async () => {
        expect(await remove()).toEqual({ answer: true, ended: ['worker'], removals: 1, rows: ['parent'] })
        expect(git(repo, 'branch', '--list', 'topic')).toBe('')
    })
})
