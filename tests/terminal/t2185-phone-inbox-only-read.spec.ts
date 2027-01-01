import { test, expect } from '@playwright/test'
import { openComponentPage } from './fixtures/component-page'

/** T2185 — The phone's Inbox says «No requests.» only when there are none: with read ones below, it says none is unread. */

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { PhoneInboxPanel } from '@r/phone/PhoneInboxPanel'
const read = { id: 'r1', sessionId: 's1', sessionName: 'Release', kind: 'review', text: 'Look at the page', at: 1, readAt: 2 }
window.fetch = async () => new Response(JSON.stringify({ requests: location.search ? [read] : [], pending: [], undelivered: [] }), { status: 200 })
createRoot(document.getElementById('root')).render(<PhoneInboxPanel role="drive" bots={[]} pushKey={null} isHere={() => true} onClose={() => {}} onOpenSession={() => {}} onChanged={() => {}} />)
`

test('T2185 none at all, and only read ones', async () => {
    const view = await openComponentPage(ENTRY)
    try {
        const empty = view.page.getByTestId('phone-inbox-empty')
        await expect(empty).toContainText(/^No requests\./)
        await view.page.goto(`${view.page.url()}?read`)
        await expect(view.page.getByTestId('phone-inbox-read')).toBeVisible()
        await expect(empty).toContainText(/^No unread requests\./)
    } finally {
        await view.close()
    }
})
