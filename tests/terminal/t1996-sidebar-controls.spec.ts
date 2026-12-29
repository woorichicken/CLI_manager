import { expect, test, type Locator } from '@playwright/test'
import path from 'path'
import { chooseSidebarView, closeApp, launchAppWithWorkspaces, resizeMainWindow, type LaunchResult } from './helpers'
import { openComponentPage } from './fixtures/component-page'

const shots = process.env.T1996_SHOTS

async function capture({ app, page }: Pick<LaunchResult, 'app' | 'page'>, name: string) {
    if (!shots) return
    for (const width of [1280, 900]) {
        await resizeMainWindow(app, width, 800)
        await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width)
        await page.mouse.move(width - 20, 720)
        await page.screenshot({ path: path.join(shots, `${name}-${width}.png`), animations: 'disabled' })
    }
}

const height = (field: Locator) => field.evaluate(el => el.getBoundingClientRect().height)

test('T1996 workspace and session folder renames fit the largest sidebar font', async ({}, info) => {
    const folder = { id: 'plan', name: '한글 Ö Planning', isExpanded: true, createdAt: 1000 }
    const ctx = await launchAppWithWorkspaces([{
        id: 'studio', name: 'Studio', folderId: folder.id,
        sessions: [{ id: 'docs', name: 'Release notes', sessionFolderId: folder.id }]
    }], {
        settings: { showHomeWorkspace: false, showBots: false, fontSize: 18 },
        env: { CLIMANAGER_HOME: info.outputPath('home') },
        folders: [folder],
        config: { sessionFolders: [folder] }
    })
    try {
        const { page } = ctx
        for (const [view, header] of [['folders', 'folder-header-plan'], ['list', 'session-folder-header-plan']] as const) {
            await chooseSidebarView(page, view)
            const row = page.getByTestId(header)
            await row.click({ button: 'right' })
            await page.getByRole('button', { name: /^Rename\b/ }).click()
            const input = row.locator('input')
            await expect(input).toBeFocused()
            await expect(input).toHaveCSS('font-size', '18px')
            await input.press('End')
            await capture(ctx, `rename-${view}-18`)
            const { actual, natural } = await input.evaluate((el: HTMLInputElement) => {
                const probe = el.cloneNode() as HTMLInputElement
                probe.style.setProperty('height', 'auto', 'important')
                probe.style.position = 'absolute'
                el.after(probe)
                const measured = probe.offsetHeight
                probe.remove()
                return { actual: el.offsetHeight, natural: measured }
            })
            expect.soft(actual, header).toBe(natural)
            await input.press('Escape')
        }
    } finally {
        await closeApp(ctx)
    }
})

test.describe('Sidebar controls', () => {
    let ctx: LaunchResult

    test.beforeEach(async ({}, info) => {
        ctx = await launchAppWithWorkspaces([{
            id: 'studio', name: 'Studio', sessions: [
                { id: 'docs', name: 'Release notes', sessionFolderId: 'plan' },
                { id: 'design', name: 'Review toolbar', role: 'work' }
            ]
        }], {
            settings: { showHomeWorkspace: false, showBots: false },
            env: { CLIMANAGER_HOME: info.outputPath('home') },
            config: { sessionFolders: [{ id: 'plan', name: 'Planning', isExpanded: true, createdAt: 1000 }] }
        })
        await chooseSidebarView(ctx.page, 'list')
    })

    test.afterEach(async () => { if (ctx) await closeApp(ctx) })

    test('T1996 compact toolbar and search preserve selection, clear and dismiss', async () => {
        const { page } = ctx
        const bar = page.getByTestId('all-sessions-toolbar')
        const buttons = bar.getByRole('button')
        await expect(page.getByTestId('all-sessions-new-session')).toBeVisible()
        await capture(ctx, 'toolbar')
        expect(await height(bar)).toBe(28.5)
        expect(await height(page.locator('[data-session-item="docs"]'))).toBe(28)
        await expect(buttons).toHaveCount(5)
        for (const button of await buttons.all()) {
            await expect.soft(button).toHaveCSS('border-radius', '5px')
        }
        for (const id of ['docs', 'design']) {
            await page.locator(`[data-session-item="${id}"]`).hover()
            await page.locator(`[data-session-select="${id}"]`).click()
        }
        const split = page.getByTestId('session-selection-split')
        await expect(split).toBeEnabled()
        await capture(ctx, 'selection')
        await expect.soft(split).toHaveCSS('border-radius', '5px')
        await split.press('Escape')
        await page.getByTestId('sidebar-search-toggle').click()
        const search = page.getByTestId('sidebar-search-input')
        await search.fill('Release')
        await expect(page.getByTestId('sidebar-search-session-results')).toContainText('Release notes')
        await capture(ctx, 'search')
        await expect.soft(search).toHaveAttribute('aria-label', 'Search projects and sessions')
        await page.getByRole('button', { name: 'Clear search' }).click()
        await expect(search).toHaveValue('')
        await expect(search).toBeFocused()
        await search.fill('Release')
        await search.press('Escape')
        await expect(search).toHaveCount(0)
    })

    test('T1997 folder creation and inline rename keep Enter and Escape', async () => {
        const { page } = ctx
        await page.getByTestId('sidebar-more').click()
        await page.getByTestId('sidebar-new-session-folder').click()
        const name = page.getByPlaceholder('Folder name')
        await name.fill('Review')
        await capture(ctx, 'folder')
        expect.soft(await height(name)).toBe(28)
        await name.press('Enter')
        await expect(page.locator('[data-testid^="session-folder-header-"]').filter({ hasText: 'Review' })).toBeVisible()
        const folder = page.getByTestId('session-folder-header-plan')
        const session = page.locator('[data-session-item="docs"]')
        for (const [row, field, label, rowHeight] of [
            [folder, page.getByTestId('session-folder-rename'), 'Planning', 26],
            [session, page.locator('[data-rename-session="docs"]'), 'Release notes', 30]
        ] as const) {
            await row.click({ button: 'right' })
            await page.getByRole('button', { name: /^Rename\b/ }).click()
            await expect(field).toBeFocused()
            await capture(ctx, row === folder ? 'folder-rename' : 'rename')
            await expect.soft(field).toHaveCSS('border-radius', '5px')
            await expect.poll(() => height(row)).toBe(rowHeight)
            await field.fill('Discard')
            await field.press('Escape')
            await expect(row).toContainText(label)
        }
    })

    test('T1998 the tag editor keeps the draft and the selected role on Save', async () => {
        const { page } = ctx
        const row = page.locator('[data-session-item="docs"]')
        await row.click({ button: 'right' })
        await page.getByTestId('session-menu-edit-tags').click()
        const input = page.locator('[data-labels-tag-input]')
        await page.locator('[data-labels-role="work"]').click()
        await input.fill('release,review')
        await capture(ctx, 'tags')
        const save = page.locator('[data-labels-save]')
        expect.soft(await height(save)).toBe(28)
        expect.soft(await height(input)).toBe(28)
        await save.click()
        await expect(row).toHaveAttribute('data-work-role', 'work')
        await expect(row.locator('[data-session-tags-text]')).toContainText('#release +1')
        await row.click({ button: 'right' })
        await page.getByTestId('session-menu-edit-tags').click()
        await expect(page.locator('[data-labels-tag]')).toHaveText(['release', 'review'])
        await input.fill('one,two,three,four,five,six,')
        await expect(input).toBeDisabled()
        await capture(ctx, 'tags-full')
        await expect(input).toHaveCSS('opacity', '0.4')
    })
})

test('T1999 branch form submits on Enter and confirmation opens on Cancel', async () => {
    const view = await openComponentPage(`
        import { createRoot } from 'react-dom/client'
        import { useState } from 'react'
        import { BranchPromptModal, ConfirmationModal } from '@r/components/Sidebar/Modals'
        import '@r/design/tokens.css'
        function Page() {
            const [name, setName] = useState('')
            return <main>{name ? <ConfirmationModal title="Remove branch?" message={name} dismissible isDangerous
                testId="remove" onConfirm={() => setName('removed')} onCancel={() => setName('')} />
                : <BranchPromptModal onSubmit={setName} onCancel={() => setName('')} />}</main>
        }
        createRoot(document.getElementById('root')).render(<Page />)
    `, { appStyles: true })
    try {
        const { page } = view
        const input = page.getByPlaceholder('feature/my-branch')
        await expect(page.getByRole('button', { name: 'Create' })).toBeDisabled()
        await input.fill('feature/sidebar')
        await capture(view, 'branch')
        expect.soft(await height(input)).toBe(28)
        await input.press('Enter')
        await expect(page.getByRole('alertdialog')).toContainText('feature/sidebar')
        await expect(page.getByTestId('remove-cancel')).toBeFocused()
        await capture(view, 'confirm')
        expect.soft(await height(page.getByTestId('remove-confirm'))).toBe(28)
        await page.keyboard.press('Escape')
        await expect(input).toBeFocused()
    } finally {
        await view.close()
    }
})
