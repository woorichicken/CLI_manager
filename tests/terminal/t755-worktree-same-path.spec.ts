import { test, expect } from '@playwright/test'
import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, LaunchResult } from './helpers'

/**
 * T755 — the trash button of a worktree row whose path now holds a worktree of another branch: the folder and its
 * uncommitted file stay, only the row goes, and the window says so. The row that names the branch still deletes it.
 */
const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', ['-c', 'user.name=T755', '-c', 'user.email=t755@example.com', ...args], { cwd, encoding: 'utf-8' }).trim()

test.describe('T755 deleting the old row of a reused worktree path', () => {
    let ctx: LaunchResult | undefined
    let root: string

    test.afterEach(async () => {
        if (ctx) await closeApp(ctx)
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    })

    test('keeps the new worktree and says so; its own row deletes it', async () => {
        root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t755-')))
        const repo = path.join(root, 'repo')
        fs.mkdirSync(repo)
        git(repo, 'init', '-q', '-b', 'main')
        git(repo, 'commit', '-q', '--allow-empty', '-m', 'initial')
        ctx = await launchAppWithWorkspaces([
            { id: 'ws-repo', name: 'T755REPO', path: repo, sessions: [{ id: 's-repo', name: 'T755TERM' }] }
        ], {
            settings: { showWorktrees: true, showHomeWorkspace: false },
            env: {
                HOME: root, ZDOTDIR: root, CLIMANAGER_HOME: path.join(root, 'manager'),
                CLAUDE_CONFIG_DIR: path.join(root, 'claude'), CODEX_HOME: path.join(root, 'codex')
            }
        })
        const { page } = ctx
        await page.locator('[data-session-item="s-repo"]').waitFor({ timeout: 10_000 })
        const sync = () => page.evaluate(() => window.api.syncWorktreeWorkspaces())
        const reload = async () => { await sync(); await page.reload(); await page.locator('[data-session-item="s-repo"]').waitFor({ timeout: 10_000 }) }
        const made = await page.evaluate(() => window.api.addWorktreeWorkspace('ws-repo', 'topic'))
        const tree = made.data!.path
        const savedId = made.data!.worktreeFileId
        expect(savedId).toBeTruthy()
        const fileId = () => page.evaluate(async folder =>
            (await window.api.getWorkspaces()).find(w => w.path === folder)?.worktreeFileId, tree)
        git(repo, 'worktree', 'remove', '--force', tree)
        git(repo, 'worktree', 'add', '-q', '-b', 'unrelated', tree)
        fs.writeFileSync(path.join(tree, 'draft.txt'), 'not committed')
        await reload()

        const press = async (name: string) => {
            const row = page.getByRole('button', { name: new RegExp(`^${name}`) }).filter({ has: page.getByRole('button', { name: 'Delete worktree' }) })
            await row.hover()
            await row.getByRole('button', { name: 'Delete worktree' }).click()
            await page.getByRole('button', { name: 'Delete', exact: true }).click()
        }
        expect(await fileId()).toBe(savedId)
        await press('topic')
        await expect(page.getByTestId('session-link-notice')).toContainText(`Only the row was removed: the worktree at ${tree} could not be confirmed as this row's.`)
        await expect(page.getByRole('button', { name: 'Delete worktree' })).toHaveCount(0)
        expect(fs.readFileSync(path.join(tree, 'draft.txt'), 'utf8')).toBe('not committed')
        expect(git(repo, 'branch', '--list', 'unrelated')).toContain('unrelated')

        await reload()
        expect(await fileId()).not.toBe(savedId)
        await press('unrelated')
        await expect.poll(() => fs.existsSync(tree)).toBe(false)
        await expect.poll(() => git(repo, 'branch', '--list', 'unrelated')).toBe('')
    })
})
