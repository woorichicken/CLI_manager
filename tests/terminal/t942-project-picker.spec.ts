import { test, expect, type Locator, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, openMapAround, resizeMainWindow, type LaunchResult } from './helpers'

/**
 * T942 — the New session window's Project is found by typing (d7290d18): by name or folder, with the keyboard alone,
 * from All sessions and from the Related list alike. Esc shuts the list first and the window next; leaving the box
 * keeps the project that was chosen.
 *
 * T942_SHOTS · T942_LABEL save captures; T942_BEFORE=1 only takes them (CLIMANAGER_TEST_APP_ROOT = an older build).
 */

const SHOTS = process.env.T942_SHOTS ?? ''
const LABEL = process.env.T942_LABEL ?? 'after'
const BEFORE = process.env.T942_BEFORE === '1'
const PROJECTS = ['company-site', 'e-commerce', 'HRsystem', 'study', 'portfolio-2026', 'screenshot_help', 'brandmanager', 'brand-agent', 'excel-repository', 'motion-meme-mvp', 'remotion', 'notes']

let ctx: LaunchResult | null = null
let root = ''
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    if (root) fs.rmSync(root, { recursive: true, force: true })
    root = ''
})

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(300)
    await page.screenshot({ path: path.join(SHOTS, `d7290d18-${name}-${LABEL}.png`) })
}

const options = (form: Locator): Promise<string[]> => form.locator('[data-project-option]').evaluateAll((rows) => rows.map((row) => row.getAttribute('data-project-option')!))

test('T942 a project is found by typing and picked with the keyboard, in both New session windows', async () => {
    test.setTimeout(120_000)
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't942-')))
    const folder = (name: string): string => {
        const at = path.join(root, name)
        fs.mkdirSync(at, { recursive: true })
        return at
    }
    ctx = await launchAppWithWorkspaces(
        [
            ...PROJECTS.map((name) => ({ id: `ws-${name}`, name, path: folder(name), sessions: name === 'company-site' ? [{ id: 's-here', name: 'Here' }] : [] })),
            { id: 'ws-api', name: 'api', path: folder('client-work/api'), sessions: [] }
        ],
        { settings: { showHomeWorkspace: false }, env: { CLIMANAGER_HOME: folder('.clim') } }
    )
    const { page, app, userDataDir } = ctx
    await resizeMainWindow(app, 1200, 800)
    await page.locator('[data-session-item="s-here"]').first().click()
    await page.getByTestId('all-sessions-new-session').click()
    const form = page.locator('[data-new-session-dialog="all-sessions"] [data-related-new-form]')
    await expect(form).toBeVisible()
    const project = form.locator('[data-related-new-workspace]')
    if (BEFORE) {
        // the native drop-down is not in a screenshot: its rows drawn as a list
        await project.evaluate((select) => (select as HTMLSelectElement).setAttribute('size', '8'))
        await shot(page, 'open')
        return
    }

    // --- keyboard only: Shift+Tab from Name, type, ↓, Enter
    await expect(form.locator('[data-related-new-name]')).toBeFocused()
    for (let i = 0; i < 6 && !(await project.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press('Shift+Tab')
    await expect(project).toBeFocused()
    await expect(form.locator('[data-project-list]'), 'passing through opens nothing').toHaveCount(0)
    await page.keyboard.press('ArrowDown')
    await expect(form.locator('[data-project-option]')).toHaveCount(await options(form).then((ids) => ids.length))
    expect((await options(form)).length).toBeGreaterThanOrEqual(PROJECTS.length + 1)
    await expect(form.locator('[data-project-option][aria-selected="true"]')).toHaveAttribute('data-project-option', 'ws-company-site')
    await shot(page, 'open')

    await page.keyboard.type('brand')
    expect(await options(form)).toEqual(['ws-brandmanager', 'ws-brand-agent'])
    await shot(page, 'typed')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await expect(form.locator('[data-project-list]')).toHaveCount(0)
    await expect(project).toHaveValue('brand-agent')
    await expect(project).toBeFocused()

    // --- by folder; no match; emptied; Esc shuts the list, not the window
    await project.press('Meta+a')
    await page.keyboard.type('client-work')
    expect(await options(form)).toEqual(['ws-api'])
    await project.fill('zzz')
    await expect(form.locator('[data-project-none]')).toBeVisible()
    await page.keyboard.press('Enter')
    await expect(form.locator('[data-project-none]'), 'nothing to pick, nothing made').toBeVisible()
    await project.fill('')
    expect((await options(form)).length).toBeGreaterThan(PROJECTS.length)
    await page.keyboard.press('Escape')
    await expect(form.locator('[data-project-list]')).toHaveCount(0)
    await expect(form).toBeVisible()
    await expect(project).toHaveValue('brand-agent')

    // --- half typed, then on to Name: the chosen project stays
    await project.press('Meta+a')
    await page.keyboard.type('stu')
    await form.locator('[data-related-new-name]').click()
    await expect(project).toHaveValue('brand-agent')

    // --- the mouse: a click opens it, a click picks; Enter then makes it there
    await project.click()
    await form.locator('[data-project-option="ws-notes"]').click()
    await expect(project).toHaveValue('notes')
    await form.locator('[data-related-new-name]').fill('T942 made')
    await page.keyboard.press('Enter')
    await expect(form).toHaveCount(0)
    const sessionsOf = (id: string): string[] =>
        (JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8')).workspaces as Array<{ id: string; sessions: Array<{ name: string }> }>).find((w) => w.id === id)!.sessions.map((s) => s.name)
    await expect.poll(() => sessionsOf('ws-notes')).toEqual(['T942 made'])

    // --- the Related list's window is the same: Esc there leaves the window and the Map open
    await openMapAround(page, 's-here')
    await page.locator('[data-related-list]').getByRole('button', { name: /new session/i }).click()
    const related = page.locator('[data-new-session-dialog="related"] [data-related-new-form]')
    await expect(related).toBeVisible()
    await related.locator('[data-related-new-workspace]').click()
    await page.keyboard.type('remo')
    expect(await options(related)).toEqual(['ws-remotion'])
    await page.keyboard.press('Escape')
    await expect(related.locator('[data-project-list]')).toHaveCount(0)
    await expect(related).toBeVisible()
    await expect(page.locator('[data-map-page][data-active="true"]')).toBeVisible()
})
