import { test, expect } from '@playwright/test'
import { execFileSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, saveMetrics, type LaunchResult } from './helpers'
import { git, newRepo, newRoot } from './fixtures/git-shapes'

const LIST_CHANGES = 20
const TREES_PER_REPO = 2

for (const count of [1, 5, 20]) {
    test(`startup and list changes with ${count} repositories leave external worktrees out`, async () => {
        const root = newRoot()
        let ctx: LaunchResult | undefined
        try {
            const dir = path.join(root, 'folders.noindex')
            const bin = path.join(root, 'bin')
            const log = path.join(root, 'starts')
            const real = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
            fs.mkdirSync(dir)
            fs.mkdirSync(bin)
            fs.writeFileSync(log, '')
            fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh
printf '%s\\n' "$*" >> "$STARTS_LOG"
exec "$REAL_GIT" "$@"
`, { mode: 0o755 })
            const starts = () => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean)
            const settled = async () => {
                let previous = -1
                await expect.poll(() => {
                    const current = starts().length
                    const stable = current === previous
                    previous = current
                    return stable
                }, { intervals: [1500], timeout: 15_000 }).toBe(true)
            }
            const workspaces = Array.from({ length: count }, (_, index) => {
                const id = `repo-${index}`
                const repo = newRepo(path.join(dir, id))
                for (let n = 0; n < TREES_PER_REPO; n++) {
                    const branch = `tree-${index}-${n}`
                    git(repo, 'worktree', 'add', '-q', '-b', branch, path.join(dir, branch))
                }
                const sessions = index ? [] : [{ id: 'shell', name: 'Shell', cwd: repo, type: 'regular' }]
                return { id, name: `Repo ${index}`, path: repo, sessions }
            })
            ctx = await launchAppWithWorkspaces(workspaces, {
                settings: { showHomeWorkspace: false, showWorktrees: true },
                env: { HOME: root, CLIMANAGER_HOME: path.join(root, 'manager'), REAL_GIT: real, STARTS_LOG: log, PATH: `${bin}:${process.env.PATH}:/usr/local/bin` }
            })
            const { app, page, userDataDir } = ctx
            expect(await app.evaluate(() => process.env.PATH?.split(':')[0])).toBe(bin)
            const last = workspaces[count - 1]
            const branch = page.locator(`[data-workspace-item="${last.id}"] .lucide-git-branch + span`).first()
            await expect(branch).toHaveText('main', { timeout: 15_000 })
            await settled()
            const startup = starts()
            const savedRows = (): string[] => JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8'))
                .workspaces.filter((w: { path: string }) => w.path.startsWith(dir + path.sep)).map((w: { path: string }) => w.path).sort()
            const initial = savedRows()

            git(last.path, 'checkout', '-q', '-b', 'changed')
            for (let i = 0; i < LIST_CHANGES; i++) {
                const name = `Shell update ${i}`
                await app.evaluate(({ BrowserWindow }, event) => {
                    BrowserWindow.getAllWindows()[0].webContents.send('control-api-session', event)
                }, { type: 'updated', workspaceId: workspaces[0].id, session: { ...workspaces[0].sessions[0], name } })
                await expect(page.locator('[data-session-item="shell"]')).toContainText(name)
            }
            await expect(branch).toHaveText('changed', { timeout: 15_000 })
            await settled()
            const changes = starts().length - startup.length
            saveMetrics(`t1955-workspace-starts-${count}`, {
                repositories: count, externalTrees: count * TREES_PER_REPO, rows: initial.length,
                startup: startup.length, probes: startup.filter(s => s.endsWith('rev-parse --is-inside-work-tree')).length,
                listings: startup.filter(s => s.endsWith('worktree list --porcelain')).length,
                listChanges: LIST_CHANGES, gitOnChanges: changes
            })
            expect(changes).toBe(0)
            const expected = workspaces.map(w => w.path).sort()
            expect(initial).toEqual(expected)
            expect(savedRows()).toEqual(expected)
        } finally {
            if (ctx) await closeApp(ctx)
            fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
        }
    })
}
