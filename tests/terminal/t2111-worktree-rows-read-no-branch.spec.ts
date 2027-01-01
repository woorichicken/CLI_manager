import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T2111 — a worktree's row shows no branch, so its folder is not read: with 400 of them every change of a session cost
 * 171 ms of main's CPU, and one `branch -D` started git twice for each that was detached.
 */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { useWorkspaceBranches } from '@r/hooks/useWorkspaceBranches'

const row = (id, more) => ({ id, name: id, path: '/' + id, sessions: [], createdAt: 0, ...more })
const rows = [row('home', { isHome: true }), row('repo'), row('task-1', { parentWorkspaceId: 'repo', branchName: 'task-1' }), row('other'), row('task-2', { parentWorkspaceId: 'other' })]
const probe = { asked: [], change: () => {} }
Object.assign(window, { probe, api: { gitCurrentBranches: async (paths) => { probe.asked.push(paths); return paths.map((path) => 'on ' + path) } } })

function Page() {
    const [workspaces, setWorkspaces] = useState(rows)
    probe.change = () => setWorkspaces((list) => list.map((workspace) => ({ ...workspace })))
    const { branchNames } = useWorkspaceBranches(workspaces)
    return <ul>{workspaces.map(({ id }) => <li key={id}>{branchNames.get(id) ?? '-'}</li>)}</ul>
}
createRoot(document.getElementById('root')).render(<Page />)
`

interface PageWindow { probe: { asked: string[][]; change: () => void } }

let view: ComponentPage
test.beforeAll(async () => { view = await openComponentPage(ENTRY) })
test.afterAll(async () => view.close())

test('only the rows that show a branch are read, and each keeps its own', async () => {
    const shown = (): Promise<string[]> => view.page.locator('li').allTextContents()
    const asked = (): Promise<string[][]> => view.page.evaluate(() => (window as unknown as PageWindow).probe.asked)
    await expect.poll(async () => (await shown())[3]).toBe('on /other')
    expect(await shown()).toEqual(['on /home', 'on /repo', '-', 'on /other', '-'])

    const before = (await asked()).length
    await view.page.evaluate(() => (window as unknown as PageWindow).probe.change())
    await expect.poll(async () => (await asked()).length).toBeGreaterThan(before)
    for (const paths of await asked()) expect(paths).toEqual(['/home', '/repo', '/other'])
})
