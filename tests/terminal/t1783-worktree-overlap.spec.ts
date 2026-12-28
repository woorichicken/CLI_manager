import { expect, test } from '@playwright/test'
import { execFileSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import type { Workspace } from '../../src/shared/types'
import { git, newRepo, newRoot } from './fixtures/git-shapes'
import { closeApp, launchAppWithWorkspaces, type LaunchResult, type SeedWorkspace } from './helpers'

function controlledGit(root: string) {
    const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
    fs.writeFileSync(path.join(root, 'git'), `#!/bin/sh
set -eu
gate="${root}"
wait_for() {
    i=0
    while [ ! -e "$gate/$1" ]; do
        i=$((i+1))
        [ "$i" -lt 600 ] || exit 124
        sleep 0.025
    done
}
if [ "$1" = worktree ] && [ "$2" = remove ]; then
    echo "$*" >> "$gate/removals"
fi
if [ "$1" = -C ] && [ "$3" = rev-parse ] && [ -f "$2/hang-git" ]; then
    echo "$2" >> "$gate/blocked"
    exec sleep 30
fi
if [ "$1" = -C ] && [ "$2" = "$gate/repo" ] && [ "$3" = worktree ] && [ "$4" = list ] && mkdir "$gate/requested" 2>/dev/null; then
    wait_for capture
    "${real}" "$@" > "$gate/list"
    touch "$gate/captured"
    wait_for deliver
    cat "$gate/list"
elif [ "$1" = worktree ] && [ "$2" = add ] && [ -e "$gate/hold-add" ]; then
    "${real}" "$@"
    touch "$gate/added"
    wait_for finish-add
else
    exec "${real}" "$@"
fi
`, { mode: 0o755 })
    return {
        signal: (name: string) => fs.writeFileSync(path.join(root, name), ''),
        wait: (name: string) => expect.poll(() => fs.existsSync(path.join(root, name)), { message: name, intervals: [25, 50, 100] }).toBe(true)
    }
}

async function withRepo(run: (f: ReturnType<typeof fixture>) => Promise<void>) {
    const repo = fixture()
    try {
        await run(repo)
    } finally {
        await repo.close()
    }
}

function fixture() {
    const root = newRoot()
    const repo = newRepo(path.join(root, 'repo'))
    const gate = controlledGit(root)
    const outside = (name: string) => {
        const tree = path.join(root, name)
        git(repo, 'worktree', 'add', '-q', '-b', name, tree)
        return { name, path: tree, id: name, createdAt: Date.now(), branchName: name, parentWorkspaceId: 'repo', sessions: [] }
    }
    let ctx: LaunchResult | undefined
    return {
        ...gate,
        outside,
        root,
        repo,
        async start(children: SeedWorkspace[] = [], showWorktrees = true, deadline = 8000) {
            ctx = await launchAppWithWorkspaces([
                { id: 'repo', name: 'Parent', path: repo, sessions: [] }, ...children
            ], {
                noTerminals: true,
                settings: { showWorktrees, showHomeWorkspace: false },
                env: {
                    HOME: root, ZDOTDIR: root, PATH: `${root}:${process.env.PATH}:/usr/local/bin`,
                    CLIMANAGER_HOME: path.join(root, 'manager'), CODEX_HOME: path.join(root, 'codex'),
                    CLAUDE_CONFIG_DIR: path.join(root, 'claude'), CLIMANAGER_TEST_FOLDER_TIMEOUT_MS: String(deadline)
                }
            })
            const config = path.join(ctx.userDataDir, 'config.json')
            const rows = (): Workspace[] => JSON.parse(fs.readFileSync(config, 'utf8')).workspaces
            const at = (folder: string) => rows().filter(w => w.path === folder)
            return { app: ctx.app, page: ctx.page, rows, at }
        },
        async close() {
            for (const name of ['capture', 'deliver', 'finish-add']) gate.signal(name)
            if (ctx) await closeApp(ctx)
            fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 })
        }
    }
}

test('a worktree being created belongs to its original session exactly once', async () => {
    await withRepo(async ({ start, signal, wait }) => {
        signal('hold-add')
        const { page, at } = await start()
        const scan = page.evaluate(() => window.api.syncWorktreeWorkspaces())
        await wait('requested')
        const adding = page.evaluate(() => window.api.addWorktreeWorkspace('repo', 'topic'))
        await wait('added')
        signal('capture')
        await wait('captured')
        signal('deliver')
        await scan
        signal('finish-add')
        const added = await adding
        expect(added.success, added.error).toBe(true)
        const tree = added.data!
        expect(at(tree.path)).toMatchObject([{ id: tree.id, baseBranch: 'main', sessions: [{ id: tree.sessions[0].id }] }])
    })
})

test('a delayed startup scan respects the current set of worktrees', async () => {
    await withRepo(async ({ start, outside, signal, wait }) => {
        const old = outside('old-tree')
        const witness = outside('witness')
        signal('capture')
        const { page, at } = await start([old, witness])
        await wait('captured')
        const row = page.getByRole('button', { name: /^old-tree/ }).filter({ has: page.getByRole('button', { name: 'Delete worktree' }) })
        await row.hover()
        await row.getByRole('button', { name: 'Delete worktree' }).click()
        await page.getByRole('button', { name: 'Delete', exact: true }).click()
        await expect.poll(() => at(old.path)).toEqual([])
        expect(fs.existsSync(old.path)).toBe(false)
        const fresh = outside('fresh')
        git(witness.path, 'switch', '-qc', 'updated')
        signal('deliver')
        await expect.poll(() => at(witness.path)[0]?.branchName).toBe('updated')
        expect(at(old.path)).toEqual([])
        await expect(page.getByText('fresh', { exact: true })).toHaveCount(0)
        await expect(page.getByText('old-tree', { exact: true })).toHaveCount(0)
        expect(at(fresh.path)).toHaveLength(0)
    })
})

test('a new worktree retains its identity and base branch without an open session', async () => {
    await withRepo(async ({ start, outside, signal, wait }) => {
        const witness = outside('witness')
        signal('capture')
        const { page, at } = await start([witness])
        await wait('captured')
        const added = await page.evaluate(() => window.api.addWorktreeWorkspace('repo', 'topic'))
        expect(added.success, added.error).toBe(true)
        const tree = added.data!
        expect(await page.evaluate(w => window.api.removeSession(w.id, w.sessions[0].id), tree)).toBe(true)
        const fresh = outside('fresh')
        git(witness.path, 'switch', '-qc', 'updated')
        signal('deliver')
        await expect.poll(() => at(witness.path)[0]?.branchName).toBe('updated')
        expect(at(tree.path)).toMatchObject([{ id: tree.id, name: 'topic', baseBranch: 'main', sessions: [] }])
        expect(at(fresh.path)).toHaveLength(0)
    })
})

for (const linked of [false, true]) {
    test(`local edits and session metadata survive a shared worktree path (${linked ? 'link' : 'direct'})`, async () => {
        await withRepo(async ({ start, outside, repo, root }) => {
            const tree = outside('topic')
            const folder = linked ? path.join(root, 'alias') : tree.path
            if (linked) fs.symlinkSync(tree.path, folder, 'dir')
            const other = { ...tree, id: 'other', path: folder, sessions: [{ id: 'shell', name: 'Live' }] }
            const { page, rows, at } = await start([tree, other], false)
            const draft = path.join(tree.path, 'draft.txt')
            fs.writeFileSync(draft, 'local edit')
            expect(await page.evaluate(id => window.api.removeWorkspace(id), tree.id)).toBeTruthy()
            expect(rows().some(w => w.id === tree.id)).toBe(false)
            expect(at(folder)).toMatchObject([{ id: other.id, sessions: [{ id: 'shell' }] }])
            expect(fs.existsSync(draft)).toBe(true)
            expect(fs.readFileSync(draft, 'utf8')).toBe('local edit')
            expect(git(repo, 'worktree', 'list', '--porcelain')).toContain(`worktree ${tree.path}\n`)
            expect(git(repo, 'branch', '--list', 'topic')).toContain('topic')
        })
    })
}

test('Reload preserves a linked worktree and its identity with or without sessions', async () => {
    await withRepo(async ({ start, signal, root }) => {
        const target = path.join(root, 'trees')
        const link = path.join(root, 'linked')
        fs.mkdirSync(target)
        fs.symlinkSync(target, link, 'dir')
        const { page, rows } = await start([], false)
        await page.evaluate(async folder => window.api.saveSettings({ ...await window.api.getSettings(), worktreePath: folder }), link)
        const added = await page.evaluate(() => window.api.addWorktreeWorkspace('repo', 'topic'))
        expect(added.success, added.error).toBe(true)
        const tree = added.data!
        expect(tree.path).toBe(path.join(link, 'Parent', 'topic'))
        expect(fs.realpathSync(tree.path)).toBe(path.join(target, 'Parent', 'topic'))
        signal('capture')
        signal('deliver')
        for (const open of [true, false]) {
            if (!open) expect(await page.evaluate(w => window.api.removeSession(w.id, w.sessions[0].id), tree)).toBe(true)
            const reload = await page.evaluate(() => window.api.syncWorktreeWorkspaces())
            expect(reload.success, reload.error).toBe(true)
            expect(rows().filter(w => w.parentWorkspaceId === 'repo')).toMatchObject([{
                id: tree.id, path: tree.path, baseBranch: 'main', sessions: open ? [{ id: tree.sessions[0].id }] : []
            }])
        }
    })
})

test('Reload still discovers worktrees when a different parent is absent', async () => {
    await withRepo(async ({ start, outside, signal, root }) => {
        const gone = { id: 'gone', name: 'Gone', path: path.join(root, 'gone'), sessions: [] }
        const saved = { id: 'saved', name: 'Saved', path: path.join(root, 'saved'), parentWorkspaceId: gone.id, branchName: 'saved', sessions: [] }
        const { page, at } = await start([gone, saved], false)
        const fresh = outside('fresh')
        signal('capture')
        signal('deliver')
        const reload = await page.evaluate(() => window.api.syncWorktreeWorkspaces())
        expect(reload.success, reload.error).toBe(true)
        expect(at(fresh.path)).toMatchObject([{ parentWorkspaceId: 'repo', branchName: 'fresh' }])
        expect(at(saved.path)).toMatchObject([{ id: saved.id }])
    })
})

async function failRealpath(app: LaunchResult['app'], folder: string) {
    await app.evaluate((_, target) => {
        const files = process.getBuiltinModule('fs/promises')
        const resolve = files.realpath
        files.realpath = (async (...args: Parameters<typeof resolve>) => {
            if (String(args[0]) === target) {
                process.env.T1783_REFUSED = target
                throw Object.assign(new Error('Path unavailable'), { code: 'EIO' })
            }
            return resolve(...args)
        }) as typeof files.realpath
    }, folder)
}

test('unconfirmed worktree paths preserve local edits', async () => {
    await withRepo(async ({ start, outside, repo }) => {
        const tree = outside('topic')
        const { app, page } = await start([tree], false)
        const draft = path.join(tree.path, 'draft.txt')
        fs.writeFileSync(draft, 'local edit')
        await failRealpath(app, tree.path)
        await page.evaluate(id => window.api.removeWorkspace(id), tree.id)
        expect(fs.existsSync(draft)).toBe(true)
        expect(await app.evaluate(() => process.env.T1783_REFUSED)).toBe(tree.path)
        expect(fs.readFileSync(draft, 'utf8')).toBe('local edit')
        expect(git(repo, 'worktree', 'list', '--porcelain')).toContain(`worktree ${tree.path}\n`)
        expect(git(repo, 'branch', '--list', 'topic')).toContain('topic')
    })
})

for (const blocked of ['realpath', 'git']) {
    test(`worktree outcomes with unrelated ${blocked} delays or errors`, async () => {
        await withRepo(async ({ start, outside, repo, root, signal }) => {
            const stalled = blocked === 'git'
            const others = Array.from({ length: stalled ? 12 : 1 }, (_, i) => {
                const name = `offline-${i}`
                const folder = path.join(root, name)
                fs.mkdirSync(folder)
                if (stalled) fs.writeFileSync(path.join(folder, 'hang-git'), '')
                return { id: name, name, path: folder, sessions: [] }
            })
            const clean = outside('clean')
            const edited = outside('edited')
            const fresh = outside('new-file')
            fs.writeFileSync(path.join(edited.path, 'a.txt'), 'modified')
            fs.writeFileSync(path.join(fresh.path, 'draft.txt'), 'new')
            signal('capture')
            signal('deliver')
            const { app, page, at } = await start([clean, edited, fresh, ...others], !stalled, 4000)
            if (!stalled) await failRealpath(app, others[0].path)
            const remove = (id: string) => page.evaluate(key => window.api.removeWorkspace(key), id)
            const started = Date.now()
            const result = await remove(clean.id)
            if (stalled) {
                expect.soft(Date.now() - started).toBeLessThan(6500)
                const attempts = fs.readFileSync(path.join(root, 'blocked'), 'utf8').trim().split('\n')
                expect(new Set(attempts).size).toBeGreaterThan(1)
            } else {
                expect(await app.evaluate(() => process.env.T1783_REFUSED)).toBe(others[0].path)
            }
            expect.soft(result).toBe(true)
            expect.soft(at(clean.path)).toEqual([])
            expect.soft(fs.existsSync(clean.path)).toBe(false)
            expect.soft(git(repo, 'branch', '--list', clean.name)).toBe('')

            const reason = /(?=.*uncommitted)(?=.*workspace)/i
            if (stalled) {
                expect.soft(await remove(edited.id)).toMatchObject({ error: expect.stringMatching(reason) })
            } else {
                const row = page.getByRole('button', { name: /^edited/ }).filter({ has: page.getByRole('button', { name: 'Delete worktree' }) })
                await row.hover()
                await row.getByRole('button', { name: 'Delete worktree' }).click()
                await page.getByRole('button', { name: 'Delete', exact: true }).click()
                await expect.soft(page.getByTestId('session-link-notice')).toContainText(reason)
                await expect.soft(row).toBeVisible()
            }
            expect.soft(await remove(fresh.id)).toMatchObject({ error: expect.stringMatching(reason) })
            for (const tree of [edited, fresh]) {
                expect.soft(at(tree.path)).toMatchObject([tree])
                expect.soft(git(repo, 'branch', '--list', tree.name)).toContain(tree.name)
            }
            const log = path.join(root, 'removals')
            const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []
            expect.soft(calls).toEqual([clean, edited, fresh].map(tree => `worktree remove ${tree.path}`))
            expect(fs.readFileSync(path.join(edited.path, 'a.txt'), 'utf8')).toBe('modified')
            expect(fs.readFileSync(path.join(fresh.path, 'draft.txt'), 'utf8')).toBe('new')
        })
    })
}

test('a slow answer is applied after the other parent, and Reload reports an unfinished check', async () => {
    await withRepo(async ({ start, outside, repo, signal, wait }) => {
        const slow = outside('unhurried')
        const fast = newRepo(path.join(path.dirname(repo), 'fast'))
        const other = path.join(path.dirname(repo), 'prompt')
        git(fast, 'worktree', 'add', '-q', '-b', 'prompt', other)
        signal('capture')
        const { page, at } = await start([{ id: 'fast', name: 'Fast', path: fast, sessions: [] }], true, 4000)
        const pending = page.evaluate(() => window.api.syncWorktreeWorkspaces())
        await wait('captured')
        await expect(page.getByText('prompt', { exact: true }).first()).toBeVisible({ timeout: 3000 })
        expect(at(other)).toHaveLength(1)
        expect((await pending).success).toBe(false)
        expect(at(slow.path)).toHaveLength(0)
        signal('deliver')
        await expect(page.getByText('unhurried', { exact: true }).first()).toBeVisible()
        expect(at(slow.path)).toHaveLength(1)
    })
})

test('an edit to a saved row invalidates the listing even if the row changes back', async () => {
    await withRepo(async ({ start, outside, signal, wait }) => {
        const tree = outside('topic')
        signal('capture')
        const { page, at } = await start([tree])
        await wait('captured')
        const opened = await page.evaluate(id => window.api.addSession(id, 'regular'), tree.id)
        expect(opened?.success).toBe(true)
        await page.evaluate(([id, session]) => window.api.removeSession(id, session), [tree.id, opened!.data!.id])
        const fresh = outside('fresh')
        git(tree.path, 'switch', '-qc', 'updated')
        signal('deliver')
        await expect.poll(() => at(tree.path)[0]?.branchName).toBe('updated')
        expect(at(fresh.path)).toHaveLength(0)
        expect(at(tree.path)).toMatchObject([{ id: tree.id, sessions: [] }])
    })
})

test('Reload during startup still imports the external worktrees once', async () => {
    await withRepo(async ({ start, outside, signal, wait }) => {
        const saved = outside('saved')
        const fresh = outside('fresh')
        signal('capture')
        const { page, at } = await start([saved])
        await wait('captured')
        const reload = page.evaluate(() => window.api.syncWorktreeWorkspaces())
        await page.evaluate(() => window.api.getWorkspaces())
        signal('deliver')
        expect((await reload).success).toBe(true)
        expect(at(fresh.path)).toMatchObject([{ branchName: 'fresh', sessions: [] }])
        expect(at(saved.path)).toMatchObject([{ id: saved.id }])
    })
})

test('Reload asks the user to try again when a session changes the row during the scan', async () => {
    await withRepo(async ({ start, outside, signal, wait }) => {
        const fresh = outside('fresh')
        const { app, page, at } = await start()
        await app.evaluate(({ dialog }) => {
            dialog.showMessageBox = (async (options: { message: string }) => {
                process.env.T1783_ALERT = options.message
                return { response: 0, checkboxChecked: false }
            }) as never
        })
        const reload = async () => {
            await page.getByText('Parent', { exact: true }).first().click({ button: 'right' })
            await page.getByRole('button', { name: 'Reload Worktrees' }).click()
        }
        signal('capture')
        await reload()
        await wait('captured')
        const opened = await page.evaluate(() => window.api.addSession('repo', 'regular'))
        expect(opened?.success).toBe(true)
        signal('deliver')
        await expect(page.locator('[data-sidebar-menu="workspace"]')).toHaveCount(0)
        expect(await app.evaluate(() => process.env.T1783_ALERT)).toContain('Try Reload Worktrees again.')
        expect(at(fresh.path)).toHaveLength(0)
        await reload()
        await expect.poll(() => at(fresh.path)).toMatchObject([{ parentWorkspaceId: 'repo', branchName: 'fresh' }])
    })
})
