import { expect, test } from '@playwright/test'
import { openComponentPage } from './fixtures/component-page'
import { wholeApp } from './fixtures/whole-app'

/** T2237 — The Mac's sidebar line about a session closed from a phone says whether it goes on. */

test('T2237 the Mac says «Closed from phone» of a session that goes on, «Ended» of one that stopped', async () => {
    const view = await openComponentPage(wholeApp({
        workspaces: `[workspace('w', 'Work', [session('Shell')])]`,
        own: `{ onPhoneEndedSession: (listener) => { window.phoneEnded = listener; return () => {} } }`
    }), { appStyles: true })
    try {
        view.page.setDefaultTimeout(5_000)
        const notice = view.page.getByTestId('sidebar-drop-notice')
        const tell = (more: object): Promise<void> => view.page.evaluate((ended) => (window as unknown as { phoneEnded: (one: object) => void }).phoneEnded(ended), { sessionId: 's', name: 'build', by: 'Galaxy', ...more })
        await view.page.waitForFunction(() => 'phoneEnded' in window)
        await tell({ runsOn: true })
        await expect.soft(notice).toHaveText('Closed from phone (Galaxy): build')
        await tell({})
        await expect(notice).toHaveText('Ended from phone (Galaxy): build')
    } finally {
        await view.close()
    }
})
