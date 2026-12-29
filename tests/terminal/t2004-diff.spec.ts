import { test, expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchAppWithWorkspaces, closeApp, resizeMainWindow } from './helpers'

for (const mode of ['diff.external', 'color.ui', 'subfolder']) {
    test('T2004 Review Diff reads changes with ' + mode, async () => {
        const root = mkdtempSync(join(tmpdir(), 'diff-'))
        const folder = join(root, 'src')
        mkdirSync(folder)
        const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', ...args], { cwd: root })
        git('init', '-q')
        writeFileSync(join(folder, 'sample.ts'), 'const oldValue = 1\n')
        if (mode === 'subfolder') writeFileSync(join(root, 'outside.txt'), 'old')
        git('add', '.')
        git('commit', '-qm', 'base')
        if (mode !== 'subfolder') git('config', mode, mode === 'color.ui' ? 'always' : 'true')
        writeFileSync(join(folder, 'sample.ts'), 'const newValue = 2\n')
        writeFileSync(join(folder, 'untracked.ts'), 'const added = 3\n')
        if (mode === 'subfolder') {
            writeFileSync(join(root, 'outside.txt'), 'new')
            writeFileSync(join(root, 'new.txt'), 'added')
        }
        const ctx = await launchAppWithWorkspaces([{ id: 'project', name: 'Project', path: mode === 'subfolder' ? folder : root, sessions: [{ id: 's', name: 'Shell' }] }])
        try {
            const { page } = ctx
            const files = await page.evaluate(async () => {
                const result = await window.api.getDiffSummary('project', 'head')
                return Promise.all(result.data!.files.map(async ({ path }) => {
                    const diff = await window.api.getFileDiff('project', path, 'head')
                    return diff.data?.hunks.flatMap(h => h.lines.map(line => line.content))
                }))
            })
            if (mode === 'subfolder' || process.env.BUG_SHOTS) {
                await page.locator('[data-session-item="s"]').first().click()
                await page.getByTitle('Review Diff').click()
                await page.getByText('sample.ts', { exact: false }).first().waitFor()
                if (process.env.BUG_SHOTS) for (const width of [1280, 900]) {
                    await resizeMainWindow(ctx.app, width, 800)
                    await page.waitForTimeout(350)
                    await page.screenshot({ path: join(process.env.BUG_SHOTS, mode + '-' + width + '.png') })
                }
                if (mode === 'subfolder') {
                    const outside = page.getByText(/changes? outside this folder/)
                    await expect(outside).toHaveText('2 changes outside this folder', { timeout: 2000 })
                    git('restore', 'outside.txt')
                    await page.getByTitle('Refresh', { exact: true }).last().click()
                    await expect(outside).toHaveText('1 change outside this folder', { timeout: 2000 })
                    rmSync(join(root, 'new.txt'))
                    await page.getByTitle('Refresh', { exact: true }).last().click()
                    await expect(outside).toHaveCount(0, { timeout: 2000 })
                }
            }
            expect(files).toHaveLength(2)
            expect(files.flat()).toEqual(expect.arrayContaining(['const newValue = 2', 'const oldValue = 1', 'const added = 3']))
        } finally {
            await closeApp(ctx)
            rmSync(root, { recursive: true, force: true })
        }
    })
}

test('T2004 Review Diff keeps the files and patch when Git cannot count outside changes', async () => {
    const root = mkdtempSync(join(tmpdir(), 'diff-count-'))
    const folder = join(root, 'src')
    mkdirSync(folder)
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', ...args], { cwd: root })
    git('init', '-q')
    writeFileSync(join(folder, 'inside.ts'), 'before\n')
    git('add', '.')
    git('commit', '-qm', 'base')
    writeFileSync(join(folder, 'inside.ts'), 'after\n')
    const bin = join(root, 'bin')
    mkdirSync(bin)
    const realGit = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
    writeFileSync(join(bin, 'git'), `#!/bin/sh\nfor arg do [ "$arg" = "--no-relative" ] && exit 1; done\nexec "${realGit}" "$@"\n`, { mode: 0o755 })
    const ctx = await launchAppWithWorkspaces([{ id: 'project', name: 'Project', path: folder, sessions: [{ id: 's', name: 'Shell' }] }])
    try {
        const { page } = ctx
        await ctx.app.evaluate((_, path) => { process.env.PATH = path + ':' + process.env.PATH }, bin)
        await page.locator('[data-session-item="s"]').first().click()
        await page.getByTitle('Review Diff').click()
        await expect(page.getByText('Loading changes…')).toHaveCount(0)
        if (process.env.BUG_SHOTS) {
            for (const width of [1280, 900]) {
                await resizeMainWindow(ctx.app, width, 800)
                await page.waitForTimeout(350)
                await page.screenshot({ path: join(process.env.BUG_SHOTS, 'outside-unknown-' + width + '.png') })
            }
        }
        await expect(page.getByText('inside.ts', { exact: true })).toBeVisible({ timeout: 2000 })
        await expect(page.getByText('after', { exact: true })).toBeVisible({ timeout: 2000 })
        await expect(page.getByText('Could not count changes outside this folder.')).toBeVisible({ timeout: 2000 })
    } finally {
        await closeApp(ctx)
        rmSync(root, { recursive: true, force: true })
    }
})
