import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1356 — Commit & Push whose push fails says so, and shows the commit as done: the message box is empty and nothing is
 * staged any more. A commit that failed keeps its message. The key commits once, also where nothing is seen to
 * commit (a merge in a worktree); when git then made no commit, it says so.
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
const held = new Map<string, () => void>()
const gates = new Set<string>()
const gate = (name: string) => gates.has(name) ? new Promise<void>((go) => held.set(name, go)) : Promise.resolve()
let head = 1
let log: 'plain' | 'signed' | 'no hash' = 'plain'
let commits: 'yes' | 'nothing' | 'unmerged' = 'yes'
Object.assign(window, {
    did, moveHead: () => { head++ }, newRepository: () => { head = 0 }, hold: (name: string) => gates.add(name), letGo: (name: string) => { gates.delete(name); held.get(name)?.() }, committedElsewhere: () => { repos['/a'] = status('branch-a', []); commits = 'nothing' }, git: (how: typeof commits) => { commits = how }, log: (how: typeof log) => { log = how }, repo: (path: string, change: object) => { repos[path] = { ...status('branch-a', []), ...change } }, slow: (path: string) => slow.add(path), release: () => { slow.clear(); waiting.splice(0).forEach((go) => go()) }, failPush: () => { pushFails = true },
    api: {
        getGitStatus: (path: string) => answer(path, repos[path]),
        gitLog: async (path: string) => { if (!repos[path]) throw new Error('not a git repository'); if (head === 0) throw new Error('your current branch does not have any commits yet'); return answer(path, [...(log === 'plain' ? [] : [{ hash: 'Good "git" signature for a@example.com with ED25519 key SHA256:x\\n', message: '', author: '', date: '' }]), ...(log === 'no hash' ? [] : [{ hash: String(head).padStart(40, '0'), message: 'commit in ' + path, author: 'x', date: '2026-12-24' }])]) },
        ghCheckAuth: async () => ({ authenticated: false }),
        gitCommit: async (path: string, message: string) => { await gate('commit'); if (commits === 'unmerged') throw new Error('you have unmerged files'); if (commits === 'nothing') return; did.push('commit ' + path + ' ' + message); head++; repos[path] = status('branch', []) },
        gitPush: async (path: string) => { did.push('push ' + path); await gate('push'); if (pushFails) throw new Error('rejected: fetch first') }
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

type Probe = { did: string[]; hold: (name: string) => void; letGo: (name: string) => void; committedElsewhere: () => void; newRepository: () => void; slow: (path: string) => void; release: () => void; failPush: () => void; log: (how: string) => void; folder: (path: string) => void; open: (on: boolean) => void }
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

test('the commit key pressed again while the commit runs does not commit twice', async () => {
    await view.page.evaluate(() => {
        const page = window as unknown as { did: string[]; moveHead: () => void; api: { gitCommit: unknown } }
        page.api.gitCommit = async (path: string) => { page.did.push('commit ' + path); await new Promise((resolve) => setTimeout(resolve, 400)); page.moveHead() }
    })
    await message().fill('fix: the parser')
    for (let press = 0; press < 3; press++) await message().press('ControlOrMeta+Enter')
    await expect(message()).toHaveValue('')
    await view.page.waitForTimeout(600)
    expect(await probe('did')).toEqual(['commit /a'])
})

const repo = async (change: { isMerging?: boolean; conflicted?: string[] }): Promise<void> => {
    await view.page.evaluate((given) => (window as unknown as { repo: (path: string, change: object) => void }).repo('/a', given), change)
    await view.page.getByTitle('Refresh').first().click()
    await expect(view.page.getByRole('button', { name: /^Commit \(0\)/ })).toBeVisible()
    await message().fill('Merge branch other')
}

for (const how of ['the key', 'the button']) {
    test(`a merge settled all for this side, with nothing staged, is committed by ${how}`, async () => {
        await repo({ isMerging: true })
        if (how === 'the key') await message().press('ControlOrMeta+Enter')
        else await view.page.getByRole('button', { name: /^Commit \(0\)/ }).click()
        await expect.poll(() => probe('did')).toEqual(['commit /a Merge branch other'])
    })
}

/** Closed on screen before it is opened: on a busy Mac the two would be drawn as one, and nothing be read again. */
const reopen = async (): Promise<void> => {
    await probe('open', false)
    await expect(message()).toHaveCount(0)
    await probe('open', true)
    await expect(view.page.getByTitle('Refresh').first()).toBeEnabled()
}

const git = (how: string): Promise<void> => view.page.evaluate((given) => (window as unknown as { git: (how: string) => void }).git(given), how)

test('the key commits a merge the status does not know of', async () => {
    await repo({})
    await message().press('ControlOrMeta+Enter')
    await expect(message()).toHaveValue('')
    expect(await probe('did')).toEqual(['commit /a Merge branch other'])
})

for (const [how, said, change] of [
    ['nothing', /made no commit/, {}],
    ['unmerged', /you have unmerged files/, { isMerging: true, conflicted: ['a.txt'] }]
] as const) {
    test(`the key says why there is no commit, and the message stays: ${how}`, async () => {
        await repo(change as { isMerging?: boolean; conflicted?: string[] })
        await git(how)
        await message().press('ControlOrMeta+Enter')
        await expect(view.page.getByText(said)).toBeVisible()
        await expect(message()).toHaveValue('Merge branch other')
        await expect(view.page.getByRole('button', { name: /^Commit \(0\)/ })).toBeDisabled()
    })
}

test('the panel closed and opened again while the commit runs does not commit twice', async () => {
    await view.page.evaluate(() => {
        const page = window as unknown as { did: string[]; moveHead: () => void; api: { gitCommit: unknown } }
        page.api.gitCommit = async (path: string) => { page.did.push('commit ' + path); await new Promise((resolve) => setTimeout(resolve, 1200)); page.moveHead() }
    })
    await message().fill('fix: the parser')
    await message().press('ControlOrMeta+Enter')
    await reopen()
    await view.page.waitForTimeout(300)
    await message().press('ControlOrMeta+Enter')
    await expect(message()).toHaveValue('')
    await view.page.waitForTimeout(300)
    expect(await probe('did')).toEqual(['commit /a'])
})

test('a message typed while the push of the last commit runs is not lost to the key', async () => {
    await probe('hold', 'commit')
    await probe('hold', 'push')
    await message().fill('fix: the parser')
    await view.page.getByRole('button', { name: /Commit & Push/ }).click()
    await reopen()
    // read while the commit runs: it still lists what that commit takes
    await expect(view.page.getByRole('button', { name: /^Commit \(1\)/ })).toBeVisible()
    await probe('letGo', 'commit')
    await expect(message()).toHaveValue('')
    await git('nothing')
    await message().fill('the next one')
    await message().press('ControlOrMeta+Enter')
    await expect(view.page.getByText(/made no commit/)).toBeVisible()
    await probe('letGo', 'push')
    await view.page.waitForTimeout(300)
    await expect(message()).toHaveValue('the next one')
    expect(await probe('did')).toEqual(['commit /a fix: the parser', 'push /a'])
})

for (const how of ['Commit (1)', 'Commit & Push']) {
    test(`what an agent committed first is said, and the message stays: ${how}`, async () => {
        await message().fill('fix: the parser')
        await probe('committedElsewhere')
        await view.page.getByRole('button', { name: how }).click()
        await expect(view.page.getByText(/made no commit/)).toBeVisible()
        await expect(message()).toHaveValue('fix: the parser')
        await expect(view.page.getByRole('button', { name: /^Commit \(0\)/ })).toBeVisible()
        expect(await probe('did')).toEqual([])
    })
}

for (const how of ['signed', 'no hash']) {
    test(`a commit is taken as made, and pushed, when the log does not begin with a hash: ${how}`, async () => {
        await probe('log', how)
        await message().fill('fix: the parser')
        await view.page.getByRole('button', { name: /Commit & Push/ }).click()
        await expect(message()).toHaveValue('')
        await expect.poll(() => probe('did')).toEqual(['commit /a fix: the parser', 'push /a'])
        await expect(view.page.getByText(/made no commit/)).toHaveCount(0)
    })
}

test('no commit is still seen where the log begins with a signature', async () => {
    await probe('log', 'signed')
    await probe('committedElsewhere')
    await message().fill('fix: the parser')
    await view.page.getByRole('button', { name: /Commit & Push/ }).click()
    await expect(view.page.getByText(/made no commit: nothing is staged/)).toBeVisible()
    await expect(message()).toHaveValue('fix: the parser')
    expect(await probe('did')).toEqual([])
})

test('a commit stopped without a word while files are staged is not called «nothing is staged»', async () => {
    await git('nothing')
    await message().fill('fix: the parser')
    await view.page.getByRole('button', { name: /Commit & Push/ }).click()
    await expect(view.page.getByText(/made no commit\. A hook may have stopped it/)).toBeVisible()
    await expect(message()).toHaveValue('fix: the parser')
    await expect(view.page.getByRole('button', { name: /^Commit \(1\)/ })).toBeVisible()
    expect(await probe('did')).toEqual([])
})

for (const [how, hooked] of [['a hook stops it', true], ['it is made', false]] as const) {
    test(`the first commit of a new repository: ${how}`, async () => {
        await probe('newRepository')
        if (hooked) await git('nothing')
        await message().fill('first')
        await view.page.getByRole('button', { name: /Commit & Push/ }).click()
        if (hooked) await expect(view.page.getByText(/made no commit\. A hook may have stopped it/)).toBeVisible()
        await expect(message()).toHaveValue(hooked ? 'first' : '')
        await expect.poll(() => probe('did')).toEqual(hooked ? [] : ['commit /a first', 'push /a'])
    })
}

test('the next message written while a commit runs stays', async () => {
    await probe('hold', 'commit')
    await message().fill('fix: the parser')
    await message().press('ControlOrMeta+Enter')
    await message().fill('the next one')
    await probe('letGo', 'commit')
    await expect(view.page.getByRole('button', { name: /^Commit \(0\)/ })).toBeVisible()
    await expect(message()).toHaveValue('the next one')
    expect(await probe('did')).toEqual(['commit /a fix: the parser'])
})

test('the key commits while a push runs, in a panel left open', async () => {
    await probe('hold', 'push')
    await message().fill('fix: the parser')
    await view.page.getByRole('button', { name: /Commit & Push/ }).click()
    await expect(message()).toHaveValue('')
    await message().fill('the next one')
    await message().press('ControlOrMeta+Enter')
    await expect(message()).toHaveValue('')
    expect(await probe('did')).toEqual(['commit /a fix: the parser', 'push /a', 'commit /a the next one'])
})
