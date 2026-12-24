import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1354 — A notice being written, or changed, is still there after the person looked at a session and came back to the
 * Notices tab. A tab behind with nothing written reads nothing.
 */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { NoticesPage } from '@r/components/Notices/NoticesPage'

const notice = { id: 'n1', text: 'Use the work account', status: 'active', target: { all: true }, targetLabel: 'All sessions', until: null, createdAt: 1, client: 'app', sessions: [], macs: [] }
let reads = 0
const posted: unknown[] = []
Object.assign(window, {
    reads: () => reads, posted,
    api: {
        getNotices: async () => { reads++; return [notice] }, onNoticesChanged: () => () => {}, getNoticeMacs: async () => [], getMacGroup: async () => ({ macs: null }),
        getSessionFolders: async () => [], onSessionFolders: () => () => {}, createNotice: async (draft: unknown) => { posted.push(draft); return { ok: true } }
    }
})
function Page() {
    const [active, setActive] = useState(true)
    const [workspaces, setWorkspaces] = useState([{ id: 'w', name: 'Work', path: '/tmp', sessions: [], createdAt: 1 }])
    Object.assign(window, { front: setActive, change: () => setWorkspaces((now) => [...now]) })
    return <NoticesPage active={active} workspaces={workspaces} onShowSession={() => {}} onBack={() => {}} />
}
createRoot(document.getElementById('root')!).render(<Page />)
`

type Probe = { front: (on: boolean) => void; change: () => void; reads: () => number; posted: Array<{ text: string; until: string | null }> }
let view: ComponentPage

test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => {
    await view.page.reload()
    await expect(view.page.locator('[data-notice="n1"]')).toBeVisible()
})
test.afterAll(async () => view.close())

const front = async (on: boolean): Promise<void> => {
    await view.page.evaluate((value) => (window as unknown as Probe).front(value), on)
    await expect(view.page.locator('[data-notices-page]')).toHaveAttribute('aria-hidden', String(!on))
}
const reads = (): Promise<number> => view.page.evaluate(() => (window as unknown as Probe).reads())

test('a new notice half written is kept while another tab is in front', async () => {
    await view.page.locator('[data-notice-new]').click()
    await view.page.locator('[data-notice-text]').fill('The build Mac is off until Friday')
    await view.page.locator('[data-notice-length="released"]').click()
    await front(false)
    await front(true)
    await expect(view.page.locator('[data-notice-text]')).toHaveValue('The build Mac is off until Friday')
    await expect(view.page.locator('[data-notice-length="released"]')).toHaveAttribute('aria-checked', 'true')
    await view.page.locator('[data-notice-post]').click()
    await expect.poll(() => view.page.evaluate(() => (window as unknown as Probe).posted)).toEqual([{ text: 'The build Mac is off until Friday', target: { all: true }, until: null }])
    await expect(view.page.locator('[data-notice-form]')).toHaveCount(0)
})

test('a change of a notice half made is kept too', async () => {
    await view.page.locator('[data-notice-edit]').click()
    await view.page.locator('[data-notice-text]').fill('Use the personal account')
    await front(false)
    await front(true)
    await expect(view.page.locator('[data-notice-text]')).toHaveValue('Use the personal account')
})

test('a cancelled notice is gone, and a tab behind reads nothing', async () => {
    await view.page.locator('[data-notice-new]').click()
    await view.page.locator('[data-notice-text]').fill('Never mind')
    await view.page.getByRole('button', { name: 'Cancel' }).click()
    await front(false)
    const before = await reads()
    await view.page.evaluate(() => (window as unknown as Probe).change())
    await view.page.waitForTimeout(300)
    expect(await reads()).toBe(before)
    await front(true)
    await expect(view.page.locator('[data-notice="n1"]')).toBeVisible()
    await expect(view.page.locator('[data-notice-form]')).toHaveCount(0)
})

test('behind with a notice half written it reads nothing either', async () => {
    await view.page.locator('[data-notice-new]').click()
    await view.page.locator('[data-notice-text]').fill('Half')
    await front(false)
    const before = await reads()
    await view.page.evaluate(() => (window as unknown as Probe).change())
    await view.page.waitForTimeout(300)
    expect(await reads()).toBe(before)
})
