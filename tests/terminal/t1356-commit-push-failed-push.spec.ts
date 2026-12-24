import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1356 — Commit & Push whose push fails says so, and shows the commit as done: the message box is empty and nothing is
 * staged any more. A commit that failed keeps its message.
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
const answer = async (path: string, value: unknown) => {
    if (slow.has(path)) await new Promise<void>((go) => waiting.push(go))
    return value
}
let pushFails = false
Object.assign(window, {
    did, slow: (path: string) => slow.add(path), release: () => { slow.clear(); waiting.splice(0).forEach((go) => go()) }, failPush: () => { pushFails = true },
    api: {
        getGitStatus: (path: string) => answer(path, repos[path]),
        gitLog: async (path: string) => { if (!repos[path]) throw new Error('not a git repository'); return answer(path, [{ hash: path + '1234567', message: 'commit in ' + path, author: 'x', date: '2026-12-24' }]) },
        ghCheckAuth: async () => ({ authenticated: false }),
        gitCommit: async (path: string, message: string) => { did.push('commit ' + path + ' ' + message); repos[path] = status('branch', []) },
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

test('a push that failed after the commit leaves nothing to commit again', async () => {
    await probe('failPush')
    await message().fill('fix: the parser')
    await view.page.getByRole('button', { name: /Commit & Push/ }).click()
    await expect(view.page.getByText(/rejected: fetch first/)).toBeVisible()
    await expect(message()).toHaveValue('')
    await expect(view.page.getByText('a.txt')).toHaveCount(0)
    expect(await probe('did')).toEqual(['commit /a fix: the parser', 'push /a'])
})

test('a commit that failed keeps its message', async () => {
    await view.page.evaluate(() => { (window as unknown as { api: { gitCommit: unknown } }).api.gitCommit = async () => { throw new Error('lint failed') } })
    await message().fill('fix: the parser')
    await view.page.getByRole('button', { name: /Commit & Push/ }).click()
    await expect(view.page.getByText(/lint failed/)).toBeVisible()
    await expect(message()).toHaveValue('fix: the parser')
    expect(await probe('did')).toEqual([])
})
