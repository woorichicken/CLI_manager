import { test, expect } from '@playwright/test'
import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, LaunchResult } from './helpers'

/**
 * T755 — a worktree the app finds by itself (startup sync, Reload worktrees) is listed
 * without a shell. Before, each import opened a «Main» shell nobody asked for; on a remote
 * host those piled up under «Not in a tree» (june 2026-12-20: six at one app start).
 * A worktree the person makes in the app still gets its session.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Api = Record<string, (...args: any[]) => Promise<any>>

const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', args, { cwd, encoding: 'utf-8' }).trim()

test.describe('T755 worktree import opens no shell', () => {
    let ctx: LaunchResult
    let root: string

    test.afterEach(async () => {
        if (ctx) await closeApp(ctx)
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    })

    test('a worktree made outside the app is imported with no sessions', async () => {
        root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t755-')))
        const repo = path.join(root, 'repo')
        fs.mkdirSync(repo)
        git(repo, 'init', '-q', '-b', 'main')
        git(repo, 'config', 'user.email', 't755@example.com')
        git(repo, 'config', 'user.name', 'T755')
        fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n')
        git(repo, 'add', '.')
        git(repo, 'commit', '-q', '-m', 'initial')

        ctx = await launchAppWithWorkspaces([
            { id: 'ws-repo', name: 'T755REPO', path: repo, sessions: [{ id: 's-repo', name: 'T755TERM' }] }
        ], {
            env: {
                HOME: root, ZDOTDIR: root, CLIMANAGER_HOME: path.join(root, 'manager'),
                CLAUDE_CONFIG_DIR: path.join(root, 'claude'), CODEX_HOME: path.join(root, 'codex')
            }
        })
        const { page } = ctx
        await page.locator('[data-session-item="s-repo"]').waitFor({ timeout: 10_000 })
        const call = (name: string, ...args: unknown[]): Promise<any> => // eslint-disable-line @typescript-eslint/no-explicit-any
            page.evaluate(([fn, a]) => ((window as unknown as { api: Api }).api)[fn as string](...(a as unknown[])), [name, args])

        const outside = path.join(root, 'wt-outside')
        git(repo, 'worktree', 'add', '-q', '-b', 't755-outside', outside)

        const synced = await call('syncWorktreeWorkspaces')
        expect(synced.success).toBe(true)
        expect(synced.data.imported).toBe(1)

        const workspaces = await call('getWorkspaces')
        const imported = workspaces.find((w: { path: string }) => fs.realpathSync(w.path) === outside)
        expect(imported?.parentWorkspaceId).toBe('ws-repo')
        expect(imported?.branchName).toBe('t755-outside')
        expect(imported?.sessions).toEqual([])
        const file = fs.lstatSync(path.join(outside, '.git'), { bigint: true })
        expect(imported?.worktreeFileId).toBe(`${file.ino}:${file.birthtimeNs}`)

        const again = await call('syncWorktreeWorkspaces')
        expect(again.data.imported).toBe(0)

        const made = await call('addWorktreeWorkspace', 'ws-repo', 't755-in-app')
        expect(made.success).toBe(true)
        const after = await call('getWorkspaces')
        const inApp = after.find((w: { branchName?: string }) => w.branchName === 't755-in-app')
        expect(inApp?.sessions.length).toBeGreaterThan(0)
    })
})
