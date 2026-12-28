import { expect, test } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import type { Workspace } from '../../src/shared/types'
import { listedSessions } from '../../src/renderer/src/phone/sessionListLines'
import { newRoot } from './fixtures/git-shapes'
import { chooseSidebarView, closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'

let ctx: LaunchResult
let root: string
test.beforeEach(() => { root = newRoot() })
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 })
})

const project = { id: 'project', name: 'Other project', sessions: [{ id: 'other', name: 'Elsewhere' }] }
const isolated = () => ({ HOME: root, ZDOTDIR: root, CLIMANAGER_HOME: path.join(root, 'manager') })

test('turning Home off keeps its sessions in the desktop and phone lists', async () => {
    const owner = 'owner@example.com'
    const file = path.join(root, 'status.json')
    fs.writeFileSync(file, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.example.com.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: owner } } }))
    ctx = await launchAppWithWorkspaces([
        { ...project, path: root },
        { id: 'home', name: 'Home', isHome: true, path: root, sessions: [
            { id: 'main', name: 'Home shell' }, { id: 'reply', name: 'Reply' }, { id: 'quiet', name: 'Hidden', putAway: 'quiet' },
            { id: 'next', name: 'Second shell' }
        ] }
    ], {
        settings: { showHomeWorkspace: true, phone: { enabled: true, port: 0 } },
        config: { sessionRelations: [{ from: 'main', to: 'reply', kind: 'opened', at: 1, anchor: { turnTs: new Date().toISOString() } }] },
        env: { ...isolated(), CLIMANAGER_PHONE_TAILSCALE_STATUS: file }
    })
    const { page, userDataDir } = ctx
    const row = page.locator('[data-session-item="main"]')
    await row.click()
    await page.locator('button[title^="Settings ("]').click()
    await page.getByTestId('settings-category-sidebar').click()
    await page.getByRole('switch', { name: 'Show Home Workspace' }).click()
    await expect(page.getByPlaceholder('Leave empty for system home directory')).toBeVisible()
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    const config = (): { settings: { showHomeWorkspace: boolean }; workspaces: Workspace[] } => JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8'))
    await expect.poll(() => config().settings.showHomeWorkspace).toBe(false)
    await page.evaluate(() => window.api.getWorkspaces())
    expect(config().workspaces.find(w => w.isHome)?.sessions.map(s => s.id)).toEqual(['main', 'reply', 'quiet', 'next'])
    await expect(row).toBeVisible()
    await row.click()
    await page.keyboard.press('Meta+]')
    await expect(page.locator('[data-session-pane="next"]')).toBeVisible()
    await page.keyboard.press('Meta+[')
    await expect(page.locator('[data-session-pane="main"]')).toBeVisible()
    for (const view of ['list', 'tree', 'folders'] as const) {
        await chooseSidebarView(page, view)
        await expect(row).toBeVisible()
        await expect(page.locator('[data-session-item="reply"], [data-session-item="quiet"]')).toHaveCount(0)
    }
    await page.getByTestId('sidebar-search-toggle').click()
    await page.keyboard.type('Home shell')
    await expect(page.getByTestId('sidebar-search-session-results').locator('[data-session-item="main"]')).toBeVisible()
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    for (const [view, target] of [['board', 'board-card'], ['map', 'map-node']]) {
        await page.getByTestId('sidebar-view-menu').click()
        await page.getByTestId('sidebar-view-menu-list').locator(`[data-view-tab="${view}"]`).click()
        await expect(page.locator(`[data-${target}="main"]`)).toBeVisible()
        await expect(page.locator(`[data-${target}="reply"], [data-${target}="quiet"]`)).toHaveCount(0)
    }
    const port = (await page.evaluate(() => window.api.getPhoneState())).port
    const response = await fetch(`http://127.0.0.1:${port}/api/phone/sessions`, {
        headers: { 'Tailscale-User-Login': owner, 'X-Forwarded-For': '100.101.102.103' }
    })
    expect(response.status).toBe(200)
    expect(listedSessions(await response.json()).map(s => s.id).sort()).toEqual(['main', 'next', 'other'])
})

for (const undo of [false, true]) {
    test(`a saved Main stays until the last close with Home off (Undo ${undo})`, async () => {
        ctx = await launchAppWithWorkspaces([
            { ...project, path: root },
            { id: 'home', name: 'Home', path: root, isHome: true, sessions: [{ id: 'main', name: 'Main' }] }
        ], { noTerminals: true, settings: { showHomeWorkspace: false, undoSessionEnd: undo },
            env: { ...isolated(), CLIMANAGER_TEST_UNDO_END_MS: '2000' } })
        const { page, userDataDir } = ctx
        const row = page.locator('[data-session-item="main"]')
        await expect(row).toBeVisible()
        const close = async () => {
            await row.click()
            await page.keyboard.press('Meta+w')
            await expect(row).toHaveCount(0)
        }
        await close()
        if (undo) {
            await page.evaluate(() => window.api.getWorkspaces())
            await page.getByTestId('undo-session-end').click()
            await expect(row).toBeVisible()
            await close()
        }
        await expect(page.locator('[data-workspace-item="home"]')).toHaveCount(0)
        await expect.poll(() => JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8')).workspaces.map((w: Workspace) => w.id)).toEqual(['project'])
        await expect(page.locator('[data-session-item="other"]')).toBeVisible()
    })
}

test('an empty disabled Home stays out of the list', async () => {
    ctx = await launchAppWithWorkspaces([
        { ...project, path: root },
        { id: 'home', name: 'Home', path: root, isHome: true, sessions: [] }
    ], { settings: { showHomeWorkspace: false }, env: isolated() })
    const { page } = ctx
    await expect(page.locator('[data-workspace-item="home"]')).toHaveCount(0)
    expect(await page.evaluate(async () => (await window.api.getWorkspaces()).some(w => w.isHome))).toBe(false)
    await page.locator('button[title^="Settings ("]').click()
    await page.getByTestId('settings-category-sidebar').click()
    await expect(page.getByPlaceholder('Leave empty for system home directory')).toHaveCount(0)
})
