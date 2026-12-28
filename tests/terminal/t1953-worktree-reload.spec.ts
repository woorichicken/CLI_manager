import { expect, test } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import type { Workspace } from '../../src/shared/types'
import { git, newRepo, newRoot } from './fixtures/git-shapes'
import { closeApp, launchAppWithWorkspaces } from './helpers'

test('startup updates saved worktrees and Reload Worktrees adds the others', async () => {
    const root = newRoot()
    const repo = newRepo(path.join(root, 'repo'))
    const saved = path.join(root, 'saved')
    const external = path.join(root, 'external')
    git(repo, 'worktree', 'add', '-q', '-b', 'renamed', saved)
    git(repo, 'worktree', 'add', '-q', '-b', 'outside', external)
    const ctx = await launchAppWithWorkspaces([
        { id: 'parent', path: repo, name: 'Parent', sessions: [] },
        { id: 'saved', parentWorkspaceId: 'parent', name: 'Saved', path: saved, branchName: 'previous', sessions: [] },
        { id: 'gone', parentWorkspaceId: 'parent', name: 'Gone', path: path.join(root, 'gone'), branchName: 'gone', sessions: [] }
    ], {
        settings: { showHomeWorkspace: false, showWorktrees: true }, noTerminals: true,
        env: { HOME: root, ZDOTDIR: root, CLIMANAGER_HOME: path.join(root, 'manager') }
    })
    try {
        const { page, userDataDir } = ctx
        const rows = (): Workspace[] => JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8')).workspaces
        await expect.poll(() => rows().find(w => w.id === 'saved')?.branchName).toBe('renamed')
        expect(rows().map(w => w.id)).toEqual(['parent', 'saved'])
        await page.getByText('Parent', { exact: true }).first().click({ button: 'right' })
        await page.getByRole('button', { name: 'Reload Worktrees' }).click()
        await expect(page.getByText('outside', { exact: true }).first()).toBeVisible()
        expect(rows().filter(w => w.path === external)).toMatchObject([{ branchName: 'outside', parentWorkspaceId: 'parent', sessions: [] }])
    } finally {
        await closeApp(ctx)
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 })
    }
})

test('Reload from a folder or its worktree only imports that repository out of three', async () => {
    const root = newRoot()
    const parents = ['alpha', 'beta', 'gamma'].map(id => {
        const repo = newRepo(path.join(root, id))
        const branch = `outside-${id}`
        git(repo, 'worktree', 'add', '-q', '-b', branch, path.join(root, branch))
        return { id, name: `Project ${id}`, path: repo, sessions: [] }
    })
    const ctx = await launchAppWithWorkspaces(parents, {
        settings: { showHomeWorkspace: false, showWorktrees: true }, noTerminals: true,
        env: { HOME: root, ZDOTDIR: root, CLIMANAGER_HOME: path.join(root, 'manager') }
    })
    try {
        const { page, userDataDir } = ctx
        const children = () => {
            const rows: Workspace[] = JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8')).workspaces
            return rows.filter(w => w.parentWorkspaceId).map(w => [w.parentWorkspaceId, w.branchName]).sort()
        }
        const reload = async (name: string, menu: string) => {
            await page.getByText(name, { exact: true }).first().click({ button: 'right' })
            const popup = page.locator(`[data-sidebar-menu="${menu}"]`)
            await popup.getByRole('button', { name: 'Reload Worktrees' }).click()
            await expect(popup).toHaveCount(0)
        }
        await reload('Project beta', 'workspace')
        expect(children()).toEqual([['beta', 'outside-beta']])
        git(parents[1].path, 'worktree', 'add', '-q', '-b', 'sibling', path.join(root, 'sibling'))
        await reload('outside-beta', 'worktree')
        await expect(page.getByText('sibling', { exact: true }).first()).toBeVisible()
        expect(children()).toEqual([['beta', 'outside-beta'], ['beta', 'sibling']])
    } finally {
        await closeApp(ctx)
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 })
    }
})

test('Home and Playground keep New Worktree but omit Reload Worktrees', async () => {
    const root = newRoot()
    const playground = path.join(root, 'playground')
    fs.mkdirSync(playground)
    const ctx = await launchAppWithWorkspaces([
        { id: 'home', name: 'Home', path: root, isHome: true, sessions: [] },
        { id: 'play', name: 'Playground', path: playground, isPlayground: true, sessions: [] }
    ], {
        settings: { showHomeWorkspace: true, showPlayground: true, showWorktrees: true }, noTerminals: true,
        env: { HOME: root, ZDOTDIR: root, CLIMANAGER_HOME: path.join(root, 'manager') }
    })
    try {
        const { page } = ctx
        const menu = page.locator('[data-sidebar-menu="workspace"]')
        for (const id of ['home', 'play']) {
            await page.locator(`[data-workspace-item="${id}"] > [role="button"]`).click({ button: 'right' })
            await menu.getByRole('button', { name: 'New Worktree' }).waitFor()
            expect.soft(await menu.getByRole('button', { name: 'Reload Worktrees' }).count(), id).toBe(0)
            await page.keyboard.press('Escape')
        }
    } finally {
        await closeApp(ctx)
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 })
    }
})
