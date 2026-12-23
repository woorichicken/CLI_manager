import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { activateSession, chooseSidebarView, closeApp, launchAppWithWorkspaces, openMapAround, resizeMainWindow, type LaunchResult } from './helpers'

/**
 * T975 — 516830ad: the header shows the session folder a session sits in, before its name — in the main header,
 * in split panes and in the grid window; when the row is narrow the workspace folder and the project go first.
 * Taking the session out of the folder in the sidebar takes it off the header at once.
 *
 * T975_SHOTS=<dir> + T975_LABEL save captures; T975_BEFORE=1 only takes them (the old build).
 */

const LABEL = process.env.T975_LABEL ?? 'run'
const BEFORE = process.env.T975_BEFORE === '1'
const FILED = 't975-filed-4000-8000-000000000001'
const LOOSE = 't975-loose-4000-8000-000000000002'

let result: LaunchResult | null = null
let dir = ''
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
})

async function shot(page: Page, name: string): Promise<void> {
    const out = process.env.T975_SHOTS
    if (!out) return
    fs.mkdirSync(out, { recursive: true })
    await page.mouse.move(600, 500)
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(out, `${name}-${LABEL}.png`) })
}

const crumbs = (page: Page, root = ''): Promise<string[]> =>
    page.locator(`${root} [data-session-breadcrumb]:visible [data-crumb]`).evaluateAll((els) => els.map((el) => `${el.getAttribute('data-crumb')}:${el.textContent}`))

test('T975 516830ad: the header names the session folder', async () => {
    test.setTimeout(150_000)
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t975-'))
    fs.writeFileSync(path.join(dir, '.zshrc'), '')
    result = await launchAppWithWorkspaces(
        [{ id: 'w-t975', name: 'content-ops-platform', path: dir, folderId: 'wf', sessions: [
            { id: FILED, name: '틱톡 등록·추적', sessionFolderId: 'sf', role: 'talk' },
            { id: LOOSE, name: '콘텐츠 팀장', role: 'lead' }
        ] }],
        {
            env: { HOME: dir, CLIMANAGER_HOME: path.join(dir, '.climanager'), CLAUDE_CONFIG_DIR: path.join(dir, '.claude'), CODEX_HOME: path.join(dir, '.codex') },
            folders: [{ id: 'wf', name: 'AI Work', isExpanded: true, createdAt: 1 }],
            config: {
                sessionFolders: [{ id: 'sf', name: '콘텐츠 구체화', isExpanded: true, createdAt: 1 }],
                sessionRelations: [{ from: LOOSE, to: FILED, kind: 'opened', at: 1 }]
            }
        }
    )
    const { app, page } = result
    await resizeMainWindow(app, 1280, 800)
    await chooseSidebarView(page, 'list')
    await activateSession(page, '틱톡 등록·추적')
    await shot(page, '1-main-1280')
    if (!BEFORE) {
        await expect.poll(() => crumbs(page)).toEqual(['folder:AI Work', 'project:content-ops-platform', 'sessionFolder:콘텐츠 구체화', 'session:틱톡 등록·추적'])
        await expect(page.locator('[data-crumb="sessionFolder"]')).toHaveAttribute('title', 'Session folder: 콘텐츠 구체화')
    }

    await resizeMainWindow(app, 900, 800)
    await page.waitForTimeout(300)
    await shot(page, '2-main-900')
    if (!BEFORE) {
        const narrow = await crumbs(page)
        expect(narrow.at(-1)).toBe('session:틱톡 등록·추적')
        expect(narrow, 'the workspace folder goes before the session folder does').not.toContain('folder:AI Work')
        const more = page.locator('[data-session-breadcrumb]:visible [data-crumb-more]')
        await expect(more, 'the dropped folder leaves its icon').toHaveAttribute('data-crumb-more', 'sessionFolder')
        await expect(more.locator('svg')).toBeVisible()
        await expect(more).toHaveAttribute('title', 'AI Work > content-ops-platform > 콘텐츠 구체화 > 틱톡 등록·추적')
        const nav = await page.locator('[data-session-breadcrumb]:visible').evaluate((el) => [el.scrollWidth, el.clientWidth])
        expect(nav[0]).toBeLessThanOrEqual(nav[1])
    }
    await resizeMainWindow(app, 1280, 800)

    await activateSession(page, '콘텐츠 팀장')
    if (!BEFORE) await expect.poll(() => crumbs(page)).toEqual(['folder:AI Work', 'project:content-ops-platform', 'session:콘텐츠 팀장'])

    await openMapAround(page, LOOSE)
    const related = page.locator('[data-map-page] [data-related-list]')
    await related.locator(`[data-related-select="${FILED}"]`).check()
    await related.locator('[data-related-open-split]').click()
    await expect(page.locator(`[data-pane-header="${FILED}"]`)).toBeVisible()
    await shot(page, '3-split-1280')
    if (!BEFORE) await expect.poll(() => crumbs(page, `[data-pane-header="${FILED}"]`)).toContainEqual('sessionFolder:콘텐츠 구체화')

    const opened = app.waitForEvent('window', { timeout: 30_000 })
    await page.evaluate((ids) => (window as unknown as { api: { openFullscreenTerminal: (ids: string[]) => Promise<boolean> } }).api.openFullscreenTerminal(ids), [LOOSE, FILED])
    const grid = await opened
    await expect(grid.locator('[data-pane-header]')).toHaveCount(2, { timeout: 30_000 })
    if (!BEFORE) await expect.poll(() => crumbs(grid, `[data-pane-header="${FILED}"]`)).toContainEqual('sessionFolder:콘텐츠 구체화')
    await grid.close()
    if (BEFORE) return

    const row = page.locator(`[data-session-item="${FILED}"]`).first()
    const from = (await row.boundingBox())!
    const to = (await page.getByTestId('session-folder-none').boundingBox())!
    await page.mouse.move(from.x + 60, from.y + from.height / 2)
    await page.mouse.down()
    await page.mouse.move(to.x + 60, to.y + 4, { steps: 8 })
    await page.mouse.move(to.x + 64, to.y + to.height / 2, { steps: 4 })
    await page.mouse.up()
    await expect.poll(() => crumbs(page, `[data-pane-header="${FILED}"]`), { message: 'out of the folder' }).not.toContainEqual('sessionFolder:콘텐츠 구체화')
})
