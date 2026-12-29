import { test, expect } from '@playwright/test'
import { applyHostMetadata, type IncomingHostMetadata } from '../../src/main/HostSessions'
import type { TerminalSession } from '../../src/shared/types'
import { openComponentPage } from './fixtures/component-page'

test('T2011 an unrecognized role is not an explicit removal', () => {
    const session = { name: 'Project', role: 'work' } as TerminalSession
    const row = { name: session.name, role: 'new-role', tags: ['next'], aiControlled: false } as IncomingHostMetadata
    applyHostMetadata(session, row)
    expect(session).toMatchObject({ role: 'work', tags: ['next'] })
    applyHostMetadata(session, { ...row, role: null })
    expect(session.role).toBeUndefined()
})

test('T2011 editing only tags leaves the host role alone, choosing None clears it', async () => {
    const view = await openComponentPage(`
        import { createRoot } from 'react-dom/client'
        import { SessionLabelsHost, requestEditSessionLabels } from '@r/components/Sidebar/SessionLabelsDialog'
        window.changes = []
        createRoot(document.getElementById('root')).render(<>
            <button onClick={() => requestEditSessionLabels('s')}>Edit</button>
            <SessionLabelsHost sessions={[{ id: 's', name: 'Project' }]} onSave={async (_, change) => { window.changes.push(change); return null }} />
        </>)
    `)
    try {
        const { page } = view
        for (const clear of [false, true]) {
            await page.getByText('Edit', { exact: true }).click()
            await page.locator('[data-labels-tag-input]').fill('next')
            if (clear) await page.locator('[data-labels-role="none"]').click()
            await page.locator('[data-labels-save]').click()
            await expect(page.locator('[data-session-labels-dialog]')).toHaveCount(0)
        }
        expect(await page.evaluate(() => (window as any).changes)).toEqual([{ tags: ['next'] }, { role: null, tags: ['next'] }])
    } finally {
        await view.close()
    }
})
