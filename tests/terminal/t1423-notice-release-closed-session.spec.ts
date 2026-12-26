import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/** T1423 — a notice can be ended though a session that was ticked to be told has closed meanwhile. */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { NoticeCard } from '@r/components/Notices/NoticeCard'

const row = (sessionId: string) => ({ sessionId, name: sessionId, workspaceName: 'Work', state: 'sent', at: 1, sentAt: 1 })
const released: string[][] = []
function Page() {
    const [open, setOpen] = useState(['one', 'two'])
    Object.assign(window, { close: (id: string) => setOpen((now) => now.filter((entry) => entry !== id)), released })
    const notice = { id: 'n1', text: 'Use the work account', target: { all: true }, targetLabel: 'All sessions', until: null, prefix: '[Notice]', status: 'active', createdAt: 1, updatedAt: 1, client: 'app', createdBy: null, createdByName: null, releasedAt: null, releaseText: null, sessions: open.map(row), from: null, macs: [] }
    return <NoticeCard selected notice={notice as never} editForm={() => <i />} onForm={() => {}} onShowSession={() => {}} onStopHere={async () => null} onRemove={async () => null}
        // as main does: one id it does not know refuses the whole release
        onRelease={async (ids) => {
            released.push(ids)
            const gone = ids.find((id) => !open.includes(id))
            return gone ? 'No session "' + gone + '".' : null
        }} />
}
createRoot(document.getElementById('root')!).render(<Page />)
`

type Probe = { close: (id: string) => void; released: string[][] }
let view: ComponentPage

test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => {
    await view.page.reload()
    await view.page.locator('[data-notice-release-open]').click()
})
test.afterAll(async () => view.close())

const released = (): Promise<string[][]> => view.page.evaluate(() => (window as unknown as Probe).released)

test('T1423 the closed one is left out, and the others are told', async () => {
    for (const id of ['one', 'two']) await view.page.locator(`[data-notice-release-choice="${id}"] input`).check()
    await view.page.evaluate(() => (window as unknown as Probe).close('two'))
    await expect(view.page.locator('[data-notice-release-choice]')).toHaveCount(1)
    await expect(view.page.locator('[data-notice-release-confirm]')).toHaveText('Release and tell 1')
    await view.page.locator('[data-notice-release-confirm]').click()
    await expect.poll(released).toEqual([['one']])
    await expect(view.page.getByText('No session')).toHaveCount(0)
})

test('T1423 the only one ticked closed: it is released, and nobody is told', async () => {
    await view.page.locator('[data-notice-release-choice="two"] input').check()
    await view.page.evaluate(() => (window as unknown as Probe).close('two'))
    await expect(view.page.locator('[data-notice-release-choice]')).toHaveCount(1)
    await expect(view.page.locator('[data-notice-release-confirm]')).toHaveText('Release')
    await view.page.locator('[data-notice-release-confirm]').click()
    await expect.poll(released).toEqual([[]])
})

test('T1423 with everyone still open the ticked ones are told, as before', async () => {
    await view.page.locator('[data-notice-release-choice="one"] input').check()
    await view.page.locator('[data-notice-release-confirm]').click()
    await expect.poll(released).toEqual([['one']])
})
