import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1463 — A name being changed in the phone's list is not taken away by a list read: with the list filtered to one state, the row
 * stays while its box is open. A box whose row did go does not open again by itself and take the keyboard.
 */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { SessionList } from '@r/phone/SessionList'

const row = (id: string, state: string) => ({ id, name: 'Session ' + id, workspaceId: 'w', workspaceName: 'Work', agent: null, state })
function Page() {
    const [states, setStates] = useState<Record<string, string>>({ s: 'waiting', t: 'waiting', u: 'idle' })
    Object.assign(window, { states: setStates })
    const data = { sessions: Object.entries(states).map(([id, state]) => row(id, state)), sessionFolders: [], tree: { rows: Object.keys(states).map((id) => ({ id, depth: 0 })), unlinked: [] } }
    const layout = new URLSearchParams(location.search).get('layout') ?? 'list'
    return <><textarea data-testid="chat" /><SessionList data={data as never} layout={layout as never} activeId={null} canRename onOpen={() => {}} /></>
}
createRoot(document.getElementById('root')!).render(<Page />)
`

let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.afterAll(async () => view.close())

const states = (next: Record<string, string>): Promise<void> => view.page.evaluate((value) => (window as unknown as { states: (value: unknown) => void }).states(value), next)
const box = () => view.page.getByTestId('phone-rename-input')
const rowOf = (id: string) => view.page.locator(`[data-testid="phone-session-row"][data-session-id="${id}"]`)

async function renameUnderTheFilter(layout: string): Promise<void> {
    const url = new URL(view.page.url())
    url.search = `?layout=${layout}`
    await view.page.goto(url.href)
    await view.page.locator('[data-status-pill="waiting"]').click()
    await expect(rowOf('u')).toHaveCount(0)
    await view.page.getByLabel('More for Session s').click()
    await view.page.getByTestId('phone-row-menu-rename').click()
    await box().fill('A new name')
}

for (const layout of ['list', 'tree']) test(`T1463 the row stays while its name is changed, and goes after: ${layout}`, async () => {
    await renameUnderTheFilter(layout)
    await states({ s: 'working', t: 'waiting', u: 'idle' })
    await expect(rowOf('t')).toBeVisible()
    await expect(box()).toHaveValue('A new name')
    await view.page.getByTestId('phone-rename-cancel').click()
    await expect(rowOf('s')).toHaveCount(0)
    await expect(rowOf('t')).toBeVisible()
})

test('T1463 a session that left the list and came back does not open its box by itself', async () => {
    await renameUnderTheFilter('list')
    await states({ t: 'waiting', u: 'idle' })
    await expect(box()).toHaveCount(0)
    await view.page.getByTestId('chat').focus()
    await states({ s: 'waiting', t: 'waiting', u: 'idle' })
    await expect(rowOf('s')).toBeVisible()
    await expect(box()).toHaveCount(0)
    await expect(view.page.getByTestId('chat')).toBeFocused()
})
