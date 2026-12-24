import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1362 — Work begun in Source Control ends in the folder it was begun in, also when the person is looking at another one
 * by then: what was sent is not in the boxes any more, and a failure says why when they come back. Nothing of it shows in
 * the other folder. What was written since it was sent stays.
 */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { GitPanel } from '@r/components/GitPanel'

const status = (branch: string, staged: string[]) => ({ branch, modified: staged, staged, untracked: [], conflicted: [], deleted: [], renamed: [], created: [], ahead: 0, behind: 0, isMerging: false })
const repos: Record<string, unknown> = { '/a': status('branch-a', ['a.txt']), '/b': status('branch-b', ['b.txt']) }
const did: string[] = []
const held = new Map<string, { go: () => void; fail: (error: Error) => void }>()
const hold = (name: string) => new Promise<void>((go, fail) => held.set(name, { go, fail }))
const statusHeld = new Set<string>()
let pushFails = false
let head = 1
Object.assign(window, {
    did, failPush: () => { pushFails = true },
    end: (name: string) => held.get(name)!.go(), fail: (name: string) => held.get(name)!.fail(new Error(name + ' failed: lint')), waits: (name: string) => held.has(name), holdStatus: (path: string) => statusHeld.add(path),
    api: {
        getGitStatus: async (path: string) => { const answer = repos[path]; if (statusHeld.has(path)) await hold('status ' + path); return answer },
        gitLog: async () => [{ hash: String(head).padStart(40, '0'), message: 'x', author: 'x', date: '2026-12-24' }],
        ghCheckAuth: async () => ({ authenticated: true }), ghRepoView: async () => ({ url: 'https://example.com', name: 'x', owner: { login: 'x' } }), ghListPRs: async () => [], ghWorkflowStatus: async () => ({ success: true, data: [] }),
        ghCreatePR: async (path: string, title: string) => { did.push('pr ' + path + ' ' + title); await hold('pr'); return { success: true } },
        gitCommit: async (path: string, message: string) => { did.push('commit ' + path + ' ' + message); await hold('commit'); head++; repos[path] = status('branch-a', []) },
        gitPush: async () => { if (pushFails) throw new Error('rejected: fetch first') }
    }
})
function Page() {
    const [path, setPath] = useState('/a')
    const [open, setOpen] = useState(true)
    Object.assign(window, { folder: setPath, open: setOpen })
    return <GitPanel workspacePath={path} isOpen={open} onClose={() => setOpen(false)} />
}
createRoot(document.getElementById('root')!).render(<Page />)
`

type Probe = Record<'end' | 'fail' | 'holdStatus' | 'folder', (name: string) => void> & { did: string[]; waits: (name: string) => boolean; open: (on: boolean) => void }
let view: ComponentPage

test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => {
    await view.page.reload()
    await expect(view.page.getByText('branch-a')).toBeVisible()
})
test.afterAll(async () => view.close())

const call = (name: 'end' | 'fail' | 'holdStatus' | 'folder', value: string): Promise<void> => view.page.evaluate(([key, given]) => (window as unknown as Probe)[key as 'end'](given), [name, value])
const waitsFor = async (name: string): Promise<void> => {
    await expect.poll(() => view.page.evaluate((key) => (window as unknown as Probe).waits(key), name)).toBe(true)
}
/** As a person leaves for another project: the panel is closed, the other one's session shown, the panel opened there. */
const goTo = async (folder: '/a' | '/b'): Promise<void> => {
    await view.page.evaluate(() => (window as unknown as Probe).open(false))
    await call('folder', folder)
    await view.page.evaluate(() => (window as unknown as Probe).open(true))
    await expect(view.page.getByText(folder === '/a' ? 'branch-a' : 'branch-b')).toBeVisible()
}
const message = () => view.page.getByPlaceholder(/Commit message/)
const beginCommit = async (): Promise<void> => {
    await message().fill('fix: the parser')
    await view.page.getByRole('button', { name: /^Commit \(/ }).click()
    await waitsFor('commit')
}
const did = (): Promise<string[]> => view.page.evaluate(() => (window as unknown as Probe).did)

test('a pull request made meanwhile leaves its boxes empty', async () => {
    await view.page.getByTitle('GitHub').click()
    await view.page.getByPlaceholder('PR title').fill('Parser')
    await view.page.getByPlaceholder(/PR description/).fill('Fixes it')
    await view.page.getByRole('button', { name: 'Create PR' }).click()
    await waitsFor('pr')
    await goTo('/b')
    await call('end', 'pr')
    await view.page.waitForTimeout(200)
    await goTo('/a')
    const title = view.page.getByPlaceholder('PR title')
    if (!(await title.isVisible())) await view.page.getByTitle('GitHub').click()
    await expect(title).toHaveValue('')
    await expect(view.page.getByPlaceholder(/PR description/)).toHaveValue('')
    expect(await did()).toEqual(['pr /a Parser'])
})

test('a title and a description written while a pull request is made are kept', async () => {
    const title = view.page.getByPlaceholder('PR title')
    const description = view.page.getByPlaceholder(/PR description/)
    await view.page.getByTitle('GitHub').click()
    await title.fill('Parser')
    await description.fill('Fixes it')
    await view.page.getByRole('button', { name: 'Create PR' }).click()
    await waitsFor('pr')
    await title.fill('Printer')
    await description.fill('Next one')
    await call('end', 'pr')
    await expect(view.page.getByRole('button', { name: 'Create PR' })).toBeEnabled()
    await expect(title).toHaveValue('Printer')
    await expect(description).toHaveValue('Next one')
    expect(await did()).toEqual(['pr /a Parser'])
})

test('a commit that ends after the person came back is shown as done', async () => {
    await beginCommit()
    await goTo('/b')
    await expect(message()).toHaveValue('')
    await goTo('/a')
    await call('end', 'commit')
    await expect(message()).toHaveValue('')
    await expect(view.page.getByText('a.txt')).toHaveCount(0)
})

test('a commit that ends while they are away is done when they come back', async () => {
    await beginCommit()
    await goTo('/b')
    await call('end', 'commit')
    await view.page.waitForTimeout(200)
    await goTo('/a')
    await expect(message()).toHaveValue('')
    await expect(view.page.getByText('a.txt')).toHaveCount(0)
})

for (const [when, back] of [['while they are away', false], ['after they came back', true]] as const) {
    test(`a commit that fails ${when} says why there, and keeps its message`, async () => {
        await beginCommit()
        await goTo('/b')
        if (back) await goTo('/a')
        await call('fail', 'commit')
        await view.page.waitForTimeout(200)
        if (!back) {
            await expect(view.page.getByText(/commit failed/)).toHaveCount(0)
            await goTo('/a')
        }
        await expect(view.page.getByText(/commit failed: lint/)).toBeVisible()
        await expect(message()).toHaveValue('fix: the parser')
    })
}

test('a commit that fails again with the same words while they are away says so again', async () => {
    await beginCommit()
    await call('fail', 'commit')
    await expect(view.page.getByText(/commit failed: lint/)).toBeVisible()
    await view.page.getByRole('button', { name: /^Commit \(/ }).click()
    await expect.poll(did).toHaveLength(2)
    await goTo('/b')
    await call('fail', 'commit')
    await view.page.waitForTimeout(200)
    await goTo('/a')
    await expect(view.page.getByText(/commit failed: lint/)).toBeVisible()
    await expect(message()).toHaveValue('fix: the parser')
})

test('a push that fails after its commit while they are away: the commit is done, and it says the push failed', async () => {
    await view.page.evaluate(() => (window as unknown as { failPush: () => void }).failPush())
    await message().fill('fix: the parser')
    await view.page.getByRole('button', { name: /Commit & Push/ }).click()
    await waitsFor('commit')
    await goTo('/b')
    await call('end', 'commit')
    await view.page.waitForTimeout(200)
    await goTo('/a')
    await expect(view.page.getByText(/Committed, but the push failed: rejected/)).toBeVisible()
    await expect(message()).toHaveValue('')
})

test('the last folder answering after the next one was drawn changes nothing', async () => {
    await call('holdStatus', '/a')
    await view.page.getByTitle('Refresh').first().click()
    await waitsFor('status /a')
    await goTo('/b')
    await call('end', 'status /a')
    await view.page.waitForTimeout(200)
    await expect(view.page.getByText('branch-b')).toBeVisible()
    await expect(view.page.getByText('branch-a')).toHaveCount(0)
})
