import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1355 — Source Control says what is in the folder it acts on: another folder's branch, files and half-written
 * commit message are not shown for this one, also when an answer comes late. What was written for a folder is
 * there again when the person comes back to it.
 */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { GitPanel } from '@r/components/GitPanel'

const status = (branch: string, staged: string[]) => ({ branch, modified: staged, staged, untracked: [], conflicted: [], deleted: [], renamed: [], created: [], ahead: 0, behind: 0, isMerging: false })
const repos: Record<string, unknown> = { '/a': status('branch-a', ['a.txt']), '/b': status('branch-b', ['b.txt']), '/plain': null }
const slow = new Set<string>()
const waiting: Array<() => void> = []
const did: string[] = []
let head = 1
const answer = async (path: string, value: unknown) => {
    if (slow.has(path)) await new Promise<void>((go) => waiting.push(go))
    return value
}
let pushFails = false
Object.assign(window, {
    did, slow: (path: string) => slow.add(path), release: () => { slow.clear(); waiting.splice(0).forEach((go) => go()) }, failPush: () => { pushFails = true },
    api: {
        getGitStatus: (path: string) => answer(path, repos[path]),
        gitLog: async (path: string) => { if (!repos[path]) throw new Error('not a git repository'); return answer(path, [{ hash: String(head).padStart(40, '0'), message: 'commit in ' + path, author: 'x', date: '2026-12-24' }]) },
        ghCheckAuth: async () => ({ authenticated: false }),
        gitCommit: async (path: string, message: string) => { did.push('commit ' + path + ' ' + message); head++; repos[path] = status('branch', []) },
        gitPush: async (path: string) => { did.push('push ' + path); if (pushFails) throw new Error('rejected: fetch first') }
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

type Probe = { did: string[]; slow: (path: string) => void; release: () => void; failPush: () => void; folder: (path: string) => void; open: (on: boolean) => void }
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

const probe = <K extends keyof Probe>(name: K, value?: unknown): Promise<unknown> =>
    view.page.evaluate(([key, given]) => {
        const found = (window as unknown as Record<string, unknown>)[key as string]
        return typeof found === 'function' ? void found(given) : found
    }, [name, value] as const)
const message = () => view.page.getByPlaceholder(/Commit message/)

test('a folder without a repository does not show the last one', async () => {
    await message().fill('for a')
    await probe('open', false)
    await probe('folder', '/plain')
    await probe('open', true)
    await expect(view.page.getByText('Source Control')).toBeVisible()
    await view.page.waitForTimeout(300)
    await expect(view.page.getByText('branch-a')).toHaveCount(0)
    await expect(view.page.getByText('a.txt')).toHaveCount(0)
    await expect(message()).toHaveValue('')
})

test('while the next folder loads, and when the last one answers late, only the next one is shown', async () => {
    await probe('slow', '/a')
    await view.page.getByTitle('Refresh').first().click()
    await probe('slow', '/b')
    await probe('folder', '/b')
    await view.page.waitForTimeout(100)
    await expect(view.page.getByText('branch-a')).toHaveCount(0)
    await probe('release')
    await expect(view.page.getByText('branch-b')).toBeVisible()
    await view.page.waitForTimeout(200)
    await expect(view.page.getByText('branch-a')).toHaveCount(0)
})

test('what was written for a folder waits there while another folder is on screen', async () => {
    await message().fill('for a')
    await probe('folder', '/b')
    await expect(view.page.getByText('branch-b')).toBeVisible()
    await expect(message()).toHaveValue('')
    await message().fill('for b')
    await probe('folder', '/a')
    await expect(message()).toHaveValue('for a')
    await probe('folder', '/b')
    await expect(message()).toHaveValue('for b')
})

test('a message half written is still there after the panel was closed and opened on the same folder', async () => {
    await message().fill('fix: the parser')
    await probe('open', false)
    await probe('open', true)
    await expect(message()).toHaveValue('fix: the parser')
    await expect(view.page.getByText('branch-a')).toBeVisible()
})
