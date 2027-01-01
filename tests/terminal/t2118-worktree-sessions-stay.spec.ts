import { expect, test, type Page } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import type { Workspace } from '../../src/shared/types'
import { git, newRepo, newRoot } from './fixtures/git-shapes'
import { chooseSidebarView, closeApp, launchAppWithWorkspaces, waitForBufferText, writeToTerminal, type LaunchResult, type SeedWorkspace } from './helpers'

let root = ''
let ctx: LaunchResult | undefined

test.beforeEach(() => { root = newRoot() })
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = undefined
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 })
})

const at = (name: string): string => path.join(root, name)
const saved = (): Workspace[] => JSON.parse(fs.readFileSync(path.join(ctx!.userDataDir, 'config.json'), 'utf8')).workspaces
const row = (id: string): Workspace | undefined => saved().find((w) => w.id === id)
const listTrees = (page: Page) => page.evaluate(() => window.api.syncWorktreeWorkspaces())
const tree = (repo: string, name: string, sessions: SeedWorkspace['sessions']): SeedWorkspace => {
    git(repo, 'worktree', 'add', '-q', '-b', name, at(name))
    return { id: name, name, path: at(name), parentWorkspaceId: 'repo', branchName: name, sessions }
}

async function start(workspaces: SeedWorkspace[], settings: object = {}) {
    ctx = await launchAppWithWorkspaces(workspaces, {
        settings: { showHomeWorkspace: false, ...settings },
        env: { HOME: root, ZDOTDIR: root, CLIMANAGER_HOME: at('manager'), CODEX_HOME: at('codex'), CLAUDE_CONFIG_DIR: at('claude') }
    })
    return ctx.page
}

async function deleteProject(page: Page): Promise<void> {
    await page.getByText('Project', { exact: true }).first().hover()
    await page.locator('[data-workspace-item="repo"] [title="Delete Workspace"]').first().click()
    await page.getByRole('button', { name: 'Delete', exact: true }).click()
    await expect(page.locator('[data-workspace-item="repo"]')).toHaveCount(0)
}

test('T2118 a project is deleted in the window: its worktree with a session becomes a row of its own, an empty one stays', async () => {
    const repo = newRepo(at('repo'))
    const page = await start([
        { id: 'repo', name: 'Project', path: repo, sessions: [{ id: 'main', name: 'Main work' }] },
        tree(repo, 'topic', [{ id: 'feature', name: 'Feature work', memo: 'a memo' }]),
        tree(repo, 'idle', [])
    ])
    const feature = page.getByText('Feature work', { exact: true })
    await expect(feature.first()).toBeVisible()
    await writeToTerminal(page, 'feature', 'KEPT=yes\r')

    await deleteProject(page)
    await expect(feature.first(), 'in the folders').toBeVisible()
    await expect.poll(() => saved().map((w) => [w.id, w.parentWorkspaceId])).toEqual([['topic', undefined], ['idle', undefined]])
    expect(row('topic')?.sessions[0]).toMatchObject({ id: 'feature', memo: 'a memo' })
    expect([fs.existsSync(at('topic')), fs.existsSync(at('idle'))], 'no folder is touched').toEqual([true, true])
    await writeToTerminal(page, 'feature', 'echo "still-$KEPT"\r')
    await waitForBufferText(page, 'feature', 'still-yes', 10_000)

    await page.reload()
    await expect(feature.first(), 'after a reload').toBeVisible({ timeout: 15_000 })
    await listTrees(page)
    expect(saved().map((w) => w.id), 'the deleted project does not come back under it').toEqual(['topic', 'idle'])
    expect(await page.evaluate(() => window.api.addWorktreeWorkspace('topic', 'second'))).toMatchObject({ success: true })
    await listTrees(page)
    expect(saved().map((w) => w.name), 'nor beside a worktree made there').toEqual(['topic', 'idle', 'second'])
    await chooseSidebarView(page, 'list')
    await expect(feature.first(), 'in the list').toBeVisible()

    await page.evaluate(() => window.api.removeWorkspace('topic'))
    expect(row('topic')).toBeUndefined()
    expect(fs.existsSync(at('topic')), 'a row of its own leaves the folder').toBe(true)
})
