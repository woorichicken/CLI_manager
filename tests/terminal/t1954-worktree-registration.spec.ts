import { expect, test } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import type { Workspace } from '../../src/shared/types'
import { git, newRepo, newRoot } from './fixtures/git-shapes'
import { closeApp, launchAppWithWorkspaces } from './helpers'

test('an API registration appears immediately and Reload keeps it alongside an in-app worktree', async () => {
    const root = newRoot()
    const repo = newRepo(path.join(root, 'repo'))
    const manager = path.join(root, 'manager')
    const folder = path.join(root, 'outside')
    git(repo, 'worktree', 'add', '-q', '-b', 'outside', folder)
    const ctx = await launchAppWithWorkspaces([
        { id: 'parent', name: 'Project', path: repo, sessions: [] }
    ], {
        settings: { showHomeWorkspace: false, showWorktrees: true, controlApi: { enabled: true, port: 0 } },
        env: { HOME: root, ZDOTDIR: root, CLIMANAGER_HOME: manager },
        noTerminals: true
    })
    try {
        const { page, userDataDir } = ctx
        const rows = (): Workspace[] => JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8')).workspaces
        const { url, token } = JSON.parse(fs.readFileSync(path.join(manager, 'control-api.json'), 'utf8'))
        const opened = await fetch(url + '/v1/sessions', {
            method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: folder, command: 'echo registered', name: 'API shell' })
        })
        expect(opened.status).toBe(200)
        const { session, createdWorkspace } = await opened.json()
        expect(createdWorkspace).toBe(true)
        await expect(page.locator(`[data-session-item="${session.id}"]`)).toBeVisible()
        await page.getByText('Project', { exact: true }).first().click({ button: 'right' })
        await page.getByRole('button', { name: 'New Worktree' }).click()
        await page.getByPlaceholder('feature/my-branch').fill('inside')
        await page.getByRole('button', { name: 'Create', exact: true }).click()
        await expect(page.getByText('inside', { exact: true }).first()).toBeVisible()
        const child = rows().find(w => w.branchName === 'inside')!
        expect(child).toMatchObject({ parentWorkspaceId: 'parent', sessions: [{ name: 'Main' }] })
        const reload = await page.evaluate(() => window.api.syncWorktreeWorkspaces())
        expect(reload.data?.imported).toBe(0)
        expect(rows().filter(w => w.path === folder)).toMatchObject([{ id: session.workspaceId, sessions: [{ id: session.id }] }])
        expect(rows().filter(w => w.path === child.path)).toMatchObject([{ id: child.id }])
    } finally {
        await closeApp(ctx)
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 })
    }
})
