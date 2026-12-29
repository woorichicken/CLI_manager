import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/** T1360 — The same for a memo typed on its card in the Memos page: the window closes, or reloads, before its save. */

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { MemosPage } from '@r/components/Memos/MemosPage'

const workspaces = [{ id: 'w1', name: 'W', path: '/w', sessions: [{ id: 's1', name: 'One', memo: 'A' }, { id: 's2', name: 'Two', memo: 'Z' }] }]
Object.assign(window, { api: {
    updateSessionMemo: (...call: unknown[]) => (window as never as { toMain: (...call: unknown[]) => Promise<void> }).toMain(...call),
    onSessionScreenStatus: () => () => {}, onYourTurn: () => () => {}, getYourTurn: async () => ({}), getSessionScreenStatuses: async () => ({ enabled: false, running: true, statuses: [] }),
    getWorkspaces: async () => workspaces, onClosedMemosChanged: () => () => {}, listClosedMemos: async () => []
} })
createRoot(document.getElementById('root')!).render(<MemosPage active workspaces={workspaces as never} folders={[]} paper={'yellow' as never} onShowSession={() => {}} onBack={() => {}} />)
`

let view: ComponentPage

test.beforeEach(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
    await view.page.locator('[data-memo-card="s1"]').hover()
    await view.page.locator('[data-memo-card="s1"] [data-memo-edit]').click({ force: true })
    await view.page.locator('[data-memo-box]').fill('A and B')
})

test.afterEach(async () => view.close())

const saved = async (): Promise<unknown[]> => (await view.received()).map((call) => [call[1], call[2]])

test('the window closes', async () => {
    await view.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
    await expect.poll(saved).toEqual([['s1', 'A and B']])
})

test('the window reloads', async () => {
    await view.page.reload()
    await expect.poll(saved).toEqual([['s1', 'A and B']])
    await view.page.waitForTimeout(800)
    expect(await saved()).toEqual([['s1', 'A and B']])
})

test('the typing pauses, and nothing more is saved when the window closes', async () => {
    await expect.poll(saved).toEqual([['s1', 'A and B']])
    await view.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
    await new Promise((resolve) => setTimeout(resolve, 800))
    expect(await saved()).toEqual([['s1', 'A and B']])
})
