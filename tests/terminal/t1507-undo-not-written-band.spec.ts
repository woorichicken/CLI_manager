import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/** T1507 — the band of ended sessions says when an Undo could not be written, and Undo can be pressed again. */

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { EndedSessionsBand } from '@r/components/EndedSessionsBand'

let tell = () => {}
const row = (more) => ({ sessionId: 's1', name: 'Night build', endsAt: Date.now() + 15000, ...more })
Object.assign(window, {
    pressed: 0,
    api: {
        onEndedSessionsChanged: (heard) => { tell = heard; return () => {} },
        getEndedSessions: async () => [row({})],
        undoSessionEnd: async () => { window.pressed += 1; tell([row({ undoFailed: true })]); return false }
    }
})
createRoot(document.getElementById('root')).render(<main><EndedSessionsBand /></main>)
`

let view: ComponentPage
test.beforeAll(async () => { view = await openComponentPage(ENTRY) })
test.afterAll(async () => view.close())

test('T1507 a failed Undo: what the session is now and what to do, no time running out, and Undo again', async () => {
    const line = view.page.locator('[data-ended-session="s1"]')
    await expect(line).toContainText('Ended Night build')
    await expect(line.locator('svg circle')).toHaveCount(2)
    await line.getByTestId('undo-session-end').click()
    await expect(line).toContainText('Night build could not be put back in the list. It has not been ended. Press Undo to try again.')
    await expect(line.locator('svg circle')).toHaveCount(0)
    await line.getByTestId('undo-session-end').click()
    expect(await view.page.evaluate(() => (window as unknown as { pressed: number }).pressed)).toBe(2)
})
