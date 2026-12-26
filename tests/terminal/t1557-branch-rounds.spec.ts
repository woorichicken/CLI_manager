import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1557 — the sidebar reads its folders' branches again whenever the workspace list changes: one round at a time, the
 * newest answer stays, and a round that fails leaves the names that were shown. Both ways of asking (every folder in
 * one call, or a call per folder as 1.63.0 did) are answered here, so the older hook runs against the same page.
 */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { useWorkspaceBranches } from '@r/hooks/useWorkspaceBranches'

const folders = ['/one', '/two', '/three']
const probe = { on: 'main', calls: 0, open: 0, mostOpen: 0, waitMs: 0, fail: false, change: () => {} }
Object.assign(window, { probe })
const answer = async (value) => {
    probe.calls++
    probe.open++
    probe.mostOpen = Math.max(probe.mostOpen, probe.open)
    const { waitMs, fail } = probe
    await new Promise((done) => setTimeout(done, waitMs))
    probe.open--
    if (fail) throw new Error('main is away')
    return value
}
const api = {
    gitCurrentBranches: (paths) => answer(paths.map(() => probe.on)),
    gitListBranches: () => answer({ current: probe.on, all: [probe.on], branches: {}, worktreeBranches: [] })
}
Object.assign(window, { api })

function Page() {
    const [workspaces, setWorkspaces] = useState(() => folders.map((path) => ({ id: path, name: path, path, sessions: [], createdAt: 0 })))
    probe.change = () => setWorkspaces((list) => list.map((workspace) => ({ ...workspace })))
    const read = useWorkspaceBranches(workspaces)
    const names = read.branchNames ?? new Map([...read.workspaceBranches].map(([id, info]) => [id, info.current]))
    return <ul>{workspaces.map(({ id }) => <li key={id}>{names.get(id) ?? '-'}</li>)}</ul>
}
createRoot(document.getElementById('root')).render(<Page />)
`

interface Probe { on: string; calls: number; open: number; mostOpen: number; waitMs: number; fail: boolean; change: () => void }
type PageWindow = Window & { probe: Probe }

let view: ComponentPage
test.beforeAll(async () => { view = await openComponentPage(ENTRY) })
test.afterAll(async () => view.close())
test.beforeEach(async () => {
    await view.page.reload()
    await shows('main')
    await set({ calls: 0, mostOpen: 0 })
})

const set = (values: Partial<Probe>): Promise<void> => view.page.evaluate((v) => { Object.assign((window as unknown as PageWindow).probe, v) }, values)
const probe = (): Promise<Probe> => view.page.evaluate(() => ({ ...(window as unknown as PageWindow).probe, change: undefined as never }))
const change = (): Promise<void> => view.page.evaluate(() => (window as unknown as PageWindow).probe.change())
const shown = (): Promise<string[]> => view.page.locator('li').allTextContents()
const shows = (branch: string): Promise<void> => expect.poll(shown).toEqual([branch, branch, branch])
const settled = (): Promise<void> => expect.poll(async () => (await probe()).open).toBe(0)

test('a switch shows after the list changes', async () => {
    await set({ on: 'next' })
    await change()
    await shows('next')
})

test('changes during a round wait for one more round, not a round each', async () => {
    await set({ waitMs: 100 })
    for (let i = 0; i < 20; i++) await change()
    await settled()
    await view.page.waitForTimeout(300)
    const { mostOpen, calls } = await probe()
    expect(mostOpen).toBe(1)
    expect(calls).toBeLessThanOrEqual(3)
})

test('an older round that ends late does not bring the old name back', async () => {
    await set({ waitMs: 400 })
    await change()
    await view.page.waitForTimeout(50)
    await set({ on: 'next', waitMs: 0 })
    await change()
    await shows('next')
    await view.page.waitForTimeout(1500)
    expect(await shown()).toEqual(['next', 'next', 'next'])
})

test('a round that fails keeps the names, and the next one reads again', async () => {
    await set({ fail: true, on: 'next' })
    await change()
    await settled()
    await view.page.waitForTimeout(100)
    expect(await shown()).toEqual(['main', 'main', 'main'])
    await set({ fail: false })
    await change()
    await shows('next')
})
