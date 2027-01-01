import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/** T2140 — The whole phone page: files attached and not sent go when their session leaves the list; those of the others stay. */

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { PhoneApp } from '@r/phone/PhoneApp'
import * as attachments from '@r/components/ChatView/attachmentStore'

const row = (id) => ({ id, name: 'Session ' + id, workspaceId: 'w', workspaceName: 'Shop', agent: 'claude', state: 'idle' })
Object.assign(window, {
    attachments,
    list: { sessions: [row('a'), row('b')], sessionFolders: [] },
    end: (id) => { window.list = { ...window.list, sessions: window.list.sessions.filter((session) => session.id !== id) } }
})
window.fetch = async (url) => {
    const path = String(url)
    return new Response(JSON.stringify(path.includes('/sessions') ? window.list : path.includes('/me') ? { access: 'full', role: 'drive', via: 'device' } : {}), { status: 200 })
}
createRoot(document.getElementById('root')).render(<PhoneApp />)
`

type Page = Window & { end: (id: string) => void; attachments: { updateAttachments: (id: string, change: () => unknown[]) => void; readAttachments: (id: string) => unknown[] } }
const IDS = ['a', 'b', 'not-listed-yet']
let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(6_000)
    await view.page.setViewportSize({ width: 390, height: 844 })
})
test.afterAll(async () => view.close())

test('T2140 the phone lets go of the files of a session that ended, and of no other', async () => {
    await expect(view.page.getByTestId('phone-session-row')).toHaveCount(2)
    await view.page.evaluate((ids) => {
        const page = window as unknown as Page
        for (const id of ids) page.attachments.updateAttachments(id, () => [{ id: 1, name: 'x', size: 1, previewUrl: null, state: 'ready' }])
        page.end('a')
    }, IDS)
    await expect.poll(() => view.page.evaluate((ids) => ids.map((id) => (window as unknown as Page).attachments.readAttachments(id).length), IDS), { timeout: 15_000 }).toEqual([0, 1, 1])
})
