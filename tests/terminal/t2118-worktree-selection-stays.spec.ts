import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/** T2118 — the session on screen while its project is deleted and Show Worktrees is turned off, in either order. The app's own window with a `window.api` made here. */

const ENTRY = `
import { createRoot } from 'react-dom/client'
import App from '@r/App'

const workspace = (id, name, sessionId, more = {}) => ({ id, name, path: '/' + id, createdAt: 1, sessions: [{ id: sessionId, name: sessionId, cwd: '/w', type: 'regular', notificationStatus: 'none', createdAt: 1 }], ...more })
const settings = { hasCompletedOnboarding: true, showHomeWorkspace: false, showBots: false, showWorktrees: true }
const sessionEvents = []
window.sessionClosed = (workspaceId, sessionId) => sessionEvents.forEach((tell) => tell({ type: 'closed', workspaceId, sessionId }))
const api = {
    getSettings: async () => settings,
    getWorkspaces: async () => [workspace('repo', 'Project', 'main-work'), workspace('topic', 'topic', 'feature-work', { parentWorkspaceId: 'repo', branchName: 'topic' }), workspace('other', 'Other', 'other-work')],
    getFolders: async () => [],
    getTemplates: async () => [],
    getSessionTabs: async () => ({ ids: [], activeId: null, previewIds: [] }),
    getSessionRelations: async () => [],
    getRecentSessions: async () => [],
    syncWorktreeWorkspaces: async () => ({ success: true }),
    createTerminal: async () => ({ existed: true, snapshot: '', attachToken: 1 }),
    removeWorkspace: async () => true,
    onControlApiSession: (tell) => {
        sessionEvents.push(tell)
        return () => {}
    },
    onWorktreesChanged: (tell) => {
        window.worktreeGone = (id) => tell({ added: [], removed: [id], updated: [] })
        return () => {}
    },
    onSettingsChanged: (tell) => {
        window.showWorktrees = (on) => tell({ changed: ['showWorktrees'], settings: { ...settings, showWorktrees: on } })
        return () => {}
    }
}
// what the window asks for besides: a listener is never called, a question gets no answer
const rest = (own) => new Proxy(own, { get: (_, name) => own[name] ?? (/^on[A-Z]/.test(String(name)) ? () => () => {} : rest(() => new Promise(() => {}))) })
window.api = rest(api)
createRoot(document.getElementById('root')).render(<App />)
`

let view: ComponentPage
test.beforeEach(async () => {
    view ??= await openComponentPage(ENTRY, { appStyles: true })
    view.page.setDefaultTimeout(5_000)
    await view.page.goto(view.page.url())
    await row('feature-work').click()
    await expect(onScreen()).toHaveText('feature-work')
})
test.afterAll(async () => view?.close())

const row = (session: string) => view.page.locator(`[data-session-item="${session}"]`).first()
const onScreen = () => view.page.locator('[data-crumb="session"]')
const showWorktrees = (on: boolean): Promise<void> => view.page.evaluate((shown) => (window as unknown as { showWorktrees: (on: boolean) => void }).showWorktrees(shown), on)
const deleteProject = async (): Promise<void> => {
    const project = view.page.locator('[data-workspace-item="repo"]')
    await project.hover()
    await project.locator('[title="Delete Workspace"]').first().click()
    await view.page.getByRole('button', { name: 'Delete', exact: true }).click()
    await expect(project).toHaveCount(0)
}

test('T2118 the project is deleted, then Show Worktrees goes off: the session stays on screen, as its row stays in the list', async () => {
    await deleteProject()
    await expect(onScreen()).toHaveText('feature-work')
    await showWorktrees(false)
    await expect(row('feature-work')).toBeVisible()
    await expect(onScreen()).toHaveText('feature-work')
    await showWorktrees(true)
    await showWorktrees(false)
    await expect(onScreen(), 'and again').toHaveText('feature-work')
})

test('T2118 Show Worktrees goes off first: the screen goes to the project, and after that is deleted the worktree can be opened', async () => {
    await showWorktrees(false)
    await expect(onScreen(), 'its row is hidden with the project there').toHaveText('main-work')
    await expect(row('feature-work')).toHaveCount(0)
    await deleteProject()
    await expect(onScreen()).toHaveCount(0)
    await row('feature-work').click()
    await expect(onScreen()).toHaveText('feature-work')
    await showWorktrees(true)
    await showWorktrees(false)
    await expect(onScreen()).toHaveText('feature-work')
})

test('T2118 the worktree on screen has no session left and is gone from the disk, then Show Worktrees goes off: the screen goes to its project', async () => {
    await view.page.evaluate(() => (window as unknown as { sessionClosed: (workspaceId: string, sessionId: string) => void }).sessionClosed('topic', 'feature-work'))
    await expect(row('feature-work')).toHaveCount(0)
    await view.page.evaluate(() => (window as unknown as { worktreeGone: (id: string) => void }).worktreeGone('topic'))
    await showWorktrees(false)
    await expect(onScreen()).toHaveText('main-work')
})
