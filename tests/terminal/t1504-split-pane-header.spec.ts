import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1504 — a split pane's header: a press on it, its name and its Terminal | Chat too, makes the pane the active one; a control that chooses the pane itself
 * (Remove from split, the session above, ‹ ›) is not answered by the header as well, which put the active pane back on this one.
 */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { SplitTerminalHeader } from '@r/components/SplitTerminalHeader'
import { splitAfterRemoveAll } from '@r/utils/docPanes'

const session = (id: string) => ({ id, name: 'Session ' + id, cwd: '/tmp', type: 'regular', createdAt: 1, cliToolName: 'claude' })
const history = { canGoBack: true, canGoForward: true, goBack: () => 'a', goForward: () => 'a' }
function Page() {
    const [panes, setPanes] = useState(['a', 'b', 'c'])
    const [active, setActive] = useState(0)
    const show = (id: string) => setActive(panes.indexOf(id))
    const remove = (id: string) => {
        const next = splitAfterRemoveAll(panes, active, [id], null)
        if (next.kind !== 'layout') return
        setPanes(next.sessionIds)
        setActive(next.activeIndex)
    }
    return <div data-active-pane={panes[active] ?? 'none'}>{panes.map((id, index) => (
        <SplitTerminalHeader key={id} session={session(id) as never} breadcrumb={[{ kind: 'session', label: 'Session ' + id }] as never} isActive={index === active} wide
            onPaneClick={() => setActive(index)} onRemove={remove} onShowSession={show} history={history as never}
            parents={(id === 'b' ? [{ session: session('a') }] : []) as never} />
    ))}</div>
}
createRoot(document.getElementById('root')!).render(<Page />)
`

let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => {
    await view.page.reload()
    await expect(header('c')).toBeVisible()
})
test.afterAll(async () => view.close())

const header = (id: string) => view.page.locator(`[data-pane-header="${id}"]`)
const active = () => view.page.locator('[data-active-pane]').getAttribute('data-active-pane')

test('T1504 a press on the pane\'s name makes it the active one', async () => {
    await header('b').getByText('Session b', { exact: true }).click()
    await expect.poll(active).toBe('b')
})

test('T1504 a pane taken out of the split leaves the one in use active', async () => {
    await header('b').getByTitle('Remove from split').click()
    await expect(header('b')).toHaveCount(0)
    expect(await active()).toBe('a')
})

test('T1504 the pane\'s own Terminal | Chat makes it the active one: its Chat takes the keyboard', async () => {
    await header('b').getByTestId('view-toggle-chat').click()
    await expect.poll(active).toBe('b')
})

test('T1504 the way to another session goes there, not back to this pane', async () => {
    await header('b').getByText('Session b', { exact: true }).click()
    await expect.poll(active).toBe('b')
    await header('b').locator('[data-parent-session]').click()
    await expect.poll(active, { message: 'the session above' }).toBe('a')
    await header('c').getByText('Session c', { exact: true }).click()
    await expect.poll(active).toBe('c')
    await header('c').locator('[data-session-back]').click()
    await expect.poll(active, { message: '‹' }).toBe('a')
})
