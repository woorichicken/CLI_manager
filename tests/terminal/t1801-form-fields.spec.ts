import { expect, test, type Locator, type Page } from '@playwright/test'
import { openComponentPage } from './fixtures/component-page'

const entry = `
    import { useState } from 'react'
    import { createRoot } from 'react-dom/client'
    import { NewSessionDialog } from '@r/components/NewSessionDialog'
    import '@r/design/tokens.css'

    window.api = {
        agentCliStatus: async () => ({}),
        remoteCodePreview: async () => null,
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
            {['Sessions', 'Related'].map(place => <button key={place} onClick={() => show(place)}>{place}</button>)}
            {open && <NewSessionDialog defaultWorkspaceId="shop"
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

const panelEntry = `
    import { useState } from 'react'
    import { createRoot } from 'react-dom/client'
    import { GitPanel } from '@r/components/GitPanel'

    window.api = {
        getGitStatus: async () => null,
        gitLog: async () => [],
        ghCheckAuth: async () => ({ authenticated: true }),
        ghRepoView: async () => null,
        ghListPRs: async () => [],
        ghWorkflowStatus: async () => ({ success: true, data: [] }),
        ghCreatePR: async (...args) => {
            await window.toMain(...args)
            throw new Error('No commits between branches')
        }
    }

    function Example() {
        const [folder, setFolder] = useState('/shop')
        const [open, setOpen] = useState(true)
        return <>
            {['/shop', '/books'].map(path => <button key={path} onClick={() => {
                setFolder(path)
                setOpen(true)
            }}>{path}</button>)}
            <GitPanel workspacePath={folder} isOpen={open} onClose={() => setOpen(false)} />
        </>
    }
    createRoot(document.getElementById('root')).render(<Example />)
`

test('T1801 Source Control only sends a PR on click and keeps the draft and reason on failure', async () => {
    const { page, received, close } = await openComponentPage(panelEntry)
    try {
        await page.getByTitle('GitHub').click()
        const title = page.getByLabel('Title', { exact: true })
        const description = page.getByLabel('Description (optional)', { exact: true })
        const create = page.getByRole('button', { name: 'Create PR' })
        await expect(create).toBeDisabled()
        await title.fill('   ')
        await expect(create).toBeDisabled()
        await composeAndPressEnter(title, '제목')
        await title.fill('Draft')
        await expect(create).toBeEnabled()
        await title.press('Enter')
        await description.fill('Notes')
        await description.press('End')
        await description.press('Enter')
        await page.keyboard.type('More')
        await expect(description).toHaveValue('Notes\nMore')
        expect(await received()).toEqual([])
        await create.click()
        await expect(page.getByText('No commits between branches')).toBeVisible()
        expect(await received()).toEqual([['/shop', 'Draft', 'Notes\nMore']])
        await expect(title).toHaveValue('Draft')
        await expect(description).toHaveValue('Notes\nMore')
        await expect(create).toBeEnabled()
        await page.evaluate(() => { window.api.getGitStatus = () => new Promise(() => {}) })
        await page.getByTitle('Refresh', { exact: true }).click()
        await expect(create).toBeDisabled()
    } finally {
        await close()
    }
})

test('T1801 Source Control restores both PR fields per folder after closing and reopening', async () => {
    const { page, close } = await openComponentPage(panelEntry)
    try {
        const title = page.getByLabel('Title', { exact: true })
        const description = page.getByLabel('Description (optional)', { exact: true })
        const reopen = async (folder: string) => {
            await page.getByTitle('Close', { exact: true }).click()
            await expect(title).toHaveCount(0)
            await page.getByRole('button', { name: folder }).click()
        }
        await page.getByTitle('GitHub').click()
        await title.fill('Cart')
        await description.fill('Keep items')
        await reopen('/shop')
        await expect(title).toHaveValue('Cart')
        await expect(description).toHaveValue('Keep items')
        await reopen('/books')
        await page.getByTitle('GitHub').click()
        await expect(title).toHaveValue('')
        await expect(description).toHaveValue('')
        await title.fill('Index')
        await description.fill('Sort titles')
        await reopen('/shop')
        await expect(title).toHaveValue('Cart')
        await expect(description).toHaveValue('Keep items')
        await reopen('/books')
        await expect(title).toHaveValue('Index')
        await expect(description).toHaveValue('Sort titles')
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
