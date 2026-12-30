import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { closeApp, launchAppWithWorkspaces } from './helpers'

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()

for (const linked of [false, true]) for (const nested of [false, true]) {
    test(`T2109 merge in ${linked ? 'linked worktree' : 'main worktree'} ${nested ? 'subfolder' : 'root'}`, async ({}, info) => {
        const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't2109-')))
        const repo = path.join(home, 'main')
        const other = path.join(home, 'linked tree')
        git(home, 'init', '-q', '-b', 'main', repo)
        git(repo, 'config', 'user.name', 'T2109')
        git(repo, 'config', 'user.email', 't2109@example.com')
        const write = (text: string) => fs.writeFileSync(path.join(repo, 'sub/file'), text + '\n')
        fs.mkdirSync(path.join(repo, 'sub'))
        write('base')
        git(repo, 'add', '.')
        git(repo, 'commit', '-qm', 'base')
        git(repo, 'checkout', '-qb', 'topic')
        write('theirs')
        git(repo, 'commit', '-qam', 'theirs')
        git(repo, 'checkout', '-q', 'main')
        write('ours')
        git(repo, 'commit', '-qam', 'ours')
        git(repo, 'worktree', 'add', '-q', '-b', 'linked', other)

        const tree = linked ? other : repo
        const folder = nested ? path.join(tree, 'sub') : tree
        const parents = git(tree, 'rev-parse', 'HEAD', 'topic').split('\n')
        const conflict = () => {
            expect(() => git(tree, 'merge', 'topic')).toThrow()
            expect(git(tree, 'rev-parse', 'MERGE_HEAD')).toBe(parents[1])
            expect(git(tree, 'status', '--porcelain')).toBe('UU sub/file')
        }
        const ctx = await launchAppWithWorkspaces([
            { id: 'ws', name: 'Merge', path: folder, sessions: [{ id: 's', name: 'Test' }] }
        ], { env: { HOME: home, CODEX_HOME: path.join(home, '.codex'), CLIMANAGER_HOME: path.join(home, '.climanager') } })
        const { page } = ctx
        const status = (cwd = folder) => page.evaluate(dir => window.api.getGitStatus(dir), cwd)
        try {
            conflict()
            expect((await status(linked ? repo : other)).isMerging).toBe(false)
            expect(await page.evaluate(dir => window.api.gitMergeAbort(dir), folder)).toMatchObject({ success: true })
            expect(git(tree, 'status', '--porcelain')).toBe('')
            expect(git(tree, 'rev-parse', 'HEAD')).toBe(parents[0])
            expect((await status()).isMerging).toBe(false)

            conflict()
            await page.locator('[data-session-item="s"]').first().click()
            await page.getByTitle('Source Control', { exact: true }).click()
            const banner = page.getByText('Merge in Progress', { exact: true })
            const conflicts = page.getByText('Conflicts (1)', { exact: true })
            await expect(conflicts).toBeVisible()
            await page.screenshot({ path: info.outputPath('conflict.png') })
            expect.soft(await status()).toMatchObject({ isMerging: true, conflicted: ['sub/file'] })
            expect.soft(await banner.isVisible()).toBe(true)

            const clean = path.join(tree, 'sub/clean')
            fs.writeFileSync(clean, 'clean\n')
            git(tree, 'add', 'sub/clean')
            await page.getByTitle('Refresh', { exact: true }).first().click()
            await page.getByPlaceholder(/Commit message/).fill('too early')
            await expect(page.getByRole('button', { name: 'Commit (1)', exact: true })).toBeDisabled()
            git(tree, 'rm', '-q', '--cached', 'sub/clean')
            fs.rmSync(clean)

            git(tree, 'checkout', '-q', '--ours', 'sub/file')
            git(tree, 'add', 'sub/file')
            expect(git(tree, 'status', '--porcelain')).toBe('')
            await page.getByTitle('Refresh', { exact: true }).first().click()
            await expect(conflicts).toBeHidden()
            await page.getByPlaceholder(/Commit message/).fill('finish merge')
            const commit = page.getByRole('button', { name: 'Commit (0)', exact: true })
            await page.screenshot({ path: info.outputPath('resolved.png') })
            expect.soft(await status()).toMatchObject({ isMerging: true, conflicted: [], staged: [] })
            expect.soft(await banner.isVisible()).toBe(true)
            await expect(commit).toBeEnabled()
            await commit.click()
            await expect(banner).toBeHidden()
            expect(git(tree, 'log', '-1', '--format=%P').split(' ')).toEqual(parents)
            expect((await status()).isMerging).toBe(false)
        } finally {
            await closeApp(ctx)
            fs.rmSync(home, { recursive: true, force: true })
        }
    })
}
