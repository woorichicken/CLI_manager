import { expect, test, type Locator, type Page } from '@playwright/test'
import { openComponentPage } from './fixtures/component-page'

const entry = `
    import { useState } from 'react'
    import { createRoot } from 'react-dom/client'
    import { NewSessionDialog } from '@r/components/NewSessionDialog'
    import { PRPromptModal } from '@r/components/Sidebar/Modals'
    import '@r/design/tokens.css'

    window.api = {
        agentCliStatus: async () => ({}),
        listRemoteHosts: async () => [{ id: 'mini', name: 'Mini', enabled: true, target: 'mini', defaultCwd: '~/work' }],
        onRemoteHostsChanged: () => () => {},
        listRemoteTmuxSessions: async () => ({ sessions: [{ socket: 'default', name: 'docs', attached: 0 }] })
    }

    function Example() {
        const [open, show] = useState('')
        const [revision, update] = useState(0)
        const cancel = () => show('')
        const related = open === 'Related'
        return <main style={{ position: 'relative', height: '100vh' }} data-revision={revision}
            onKeyDown={e => { if (e.key === 'F2') update(revision + 1) }}>
            {['Sessions', 'Related', 'PR'].map(place => <button key={place} onClick={() => show(place)}>{place}</button>)}
            {open === 'PR' ? <PRPromptModal onCancel={cancel} onSubmit={(title, body) => window.toMain(title, body)} />
                : open && <NewSessionDialog defaultWorkspaceId="shop"
                    source={related ? 'related' : 'all-sessions'} overlay={related ? 'parent' : 'window'} allowRemote={!related}
                    workspaces={[{ id: 'shop', name: 'Shop', path: '/shop' }, { id: 'books', name: '서점', path: '/books' }]}
                    templates={[{ id: 'docs', name: 'Docs', command: 'docs' }]}
                    onCancel={cancel} note="Opens it in the chosen project."
                    onCreate={async (id, template, name, remote) => {
                        await window.toMain(id, template.id, name, remote)
                        return false
                    }} />}
        </main>
    }
    createRoot(document.getElementById('root')).render(<Example />)
`

async function composeAndPressEnter(field: Locator, text: string): Promise<void> {
    const page = field.page()
    const keys = await page.context().newCDPSession(page)
    try {
        await field.fill('')
        await keys.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
        await expect(field).toHaveValue(text)
        await page.evaluate(() => {
            delete document.body.dataset.composing
            document.addEventListener('keydown', e => {
                document.body.dataset.composing = String(e.isComposing)
            }, { once: true, capture: true })
        })
        await page.keyboard.press('Enter')
        await expect(page.locator('body')).toHaveAttribute('data-composing', 'true')
        await keys.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 })
    } finally {
        await keys.detach()
    }
}

async function expectClosed(page: Page, field: Locator): Promise<void> {
    await expect(field).toHaveCount(0)
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true)
}

test('T1801 New session keeps edits across choices and failed starts, Where restores the host default', async () => {
    const { page, received, close } = await openComponentPage(entry, { appStyles: true })
    try {
        const open = page.getByRole('button', { name: 'Sessions' })
        await open.click()
        const name = page.getByLabel('Name', { exact: true })
        const project = page.getByLabel('Project', { exact: true })
        const where = page.getByLabel('Where')
        const folder = page.getByLabel('Folder on host')
        const run = page.getByLabel('Run')
        await expect(name).toBeFocused()
        await name.fill('Draft')
        await project.click()
        await composeAndPressEnter(project, '서')
        await expect(page.getByRole('listbox')).toBeVisible()
        await project.fill('books')
        await project.press('Enter')
        await expect(project).toHaveValue('서점')
        await run.selectOption('docs')
        await where.selectOption('mini')
        await folder.fill('~/draft')
        const session = page.locator('#new-session-attach')
        await session.selectOption('default:docs')
        await expect(folder).toHaveCount(0)
        await expect(name).toHaveValue('Draft')
        await session.selectOption('')
        await name.press('F2')
        await expect(page.locator('main')).toHaveAttribute('data-revision', '1')
        await expect(folder).toHaveValue('~/draft')
        await expect(run).toHaveValue('docs')
        await expect(name).toHaveValue('Draft')
        await name.press('Enter')
        await expect(page.getByRole('alert')).toBeVisible()
        expect(await received()).toEqual([['books', 'docs', 'Draft', { hostId: 'mini', cwd: '~/draft' }]])
        await expect(name).toHaveValue('Draft')
        await expect(folder).toHaveValue('~/draft')
        await where.selectOption('')
        await where.selectOption('mini')
        await expect(folder).toHaveValue('~/work')
        await expect(name).toHaveValue('Draft')
        await composeAndPressEnter(folder, '작업')
        await expect.poll(received).toHaveLength(2)
        expect((await received())[1]).toEqual(['books', 'docs', 'Draft', { hostId: 'mini', cwd: '작업' }])
        await folder.fill('~/work')
        await composeAndPressEnter(name, '이름')
        await expect.poll(received).toHaveLength(3)
        expect((await received())[2]).toEqual(['books', 'docs', '이름', { hostId: 'mini', cwd: '~/work' }])
        await page.keyboard.press('Escape')
        await expectClosed(page, name)
        await open.click()
        await expect(name).toBeFocused()
        await page.mouse.click(8, 8)
        await expectClosed(page, name)
    } finally {
        await close()
    }
})

test('T1801 Related leaves Escape to its parent after the project list closes', async () => {
    const { page, close } = await openComponentPage(entry, { appStyles: true })
    try {
        await page.getByRole('button', { name: 'Related' }).click()
        const name = page.getByLabel('Name', { exact: true })
        await expect(name).toBeFocused()
        await name.fill('Draft')
        await page.getByLabel('Project', { exact: true }).click()
        await expect(page.getByRole('listbox')).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(page.getByRole('listbox')).toHaveCount(0)
        await page.keyboard.press('Escape')
        await expect(name).toHaveValue('Draft')
        await page.mouse.click(8, 8)
        await expectClosed(page, name)
    } finally {
        await close()
    }
})

test('T1801 PR keeps both fields through Escape, outside clicks and redraw, then clears both on submit', async () => {
    const { page, received, close } = await openComponentPage(entry, { appStyles: true })
    try {
        await page.getByRole('button', { name: 'PR', exact: true }).click()
        const title = page.getByPlaceholder('PR title')
        const description = page.getByPlaceholder('PR description')
        await expect(title).toBeFocused()
        await expect(page.getByRole('button', { name: 'Create PR' })).toBeDisabled()
        await title.fill('Draft')
        await description.fill('Notes')
        await description.press('End')
        await description.press('Enter')
        await page.keyboard.type('More')
        await page.keyboard.press('Escape')
        await page.mouse.click(8, 8)
        await title.press('F2')
        await expect(page.locator('main')).toHaveAttribute('data-revision', '1')
        await expect(title).toHaveValue('Draft')
        await expect(description).toHaveValue('Notes\nMore')
        expect(await received()).toEqual([])
        await title.press('Enter')
        await expect.poll(received).toEqual([['Draft', 'Notes\nMore']])
        await expect(title).toHaveValue('')
        await expect(description).toHaveValue('')
        await composeAndPressEnter(description, '본문')
        expect(await received()).toHaveLength(1)
        await description.fill('')
        await composeAndPressEnter(title, '제목')
        await expect.poll(received).toEqual([['Draft', 'Notes\nMore'], ['제목', '']])
        await page.getByRole('button', { name: 'Cancel' }).click()
        await expectClosed(page, title)
    } finally {
        await close()
    }
})

test('T1801 the project menu and its last option fit both overlays in a short window', async () => {
    const { page, close } = await openComponentPage(entry, { appStyles: true })
    try {
        const cdp = await page.context().newCDPSession(page)
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 200, deviceScaleFactor: 1, mobile: false })
        for (const place of ['Sessions', 'Related']) {
            await page.getByRole('button', { name: place }).click()
            const form = page.locator('[data-related-new-form]')
            const project = form.getByRole('combobox', { name: 'Project' })
            await expect(form).toHaveCSS('width', '358px')
            await expect(project).toHaveCSS('height', '28px')
            await project.click()
            await project.press('ArrowUp')
            const menu = form.getByRole('listbox')
            const last = menu.getByRole('option').last()
            await expect(last).toHaveAttribute('aria-selected', 'true')
            await expect(menu).toBeInViewport({ ratio: 1 })
            await expect(last).toBeInViewport({ ratio: 1 })
            await last.click()
            await expect(project).toHaveValue('서점')
            await page.mouse.click(8, 8)
            await expect(form).toHaveCount(0)
        }
    } finally {
        await close()
    }
})
