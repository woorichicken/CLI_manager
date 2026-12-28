import { expect, test } from '@playwright/test'
import { openComponentPage } from './fixtures/component-page'

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { OtherMacBotHooks } from '@r/components/Bots/BotHooksSection'
const hook = (id, extra = {}) => ({
    id, name: id, ownerId: 'studio', macs: 'group', groupId: 'family', enabled: true,
    target: { bots: ['cli'] }, when: ['compact'], text: 'Check the release notes.',
    change: { what: 'added', via: 'api', by: 'reviewer', at: 1 }, ...extra
})
const group = { id: 'family', me: 'book', macs: [{ id: 'studio', name: 'Studio' }, { id: 'book', name: 'Book' }] }
window.local = {
    group, hooks: [
        hook('Received', { muted: true, files: [{ path: '~/notes', problem: 'missing here' }], added: { week: 50 }, sessions: 12 }),
        hook('Selected', { ownerId: 'book', macs: ['studio'], target: { all: true }, enabled: false }),
        hook('Wrong group', { groupId: 'old' }),
        hook('Different bot', { target: { bots: ['other'] } }),
        hook('Book only', { macs: ['book'] }),
        hook('Local', { macs: 'local' }),
        hook('Deleted', { change: { what: 'removed' } }),
        hook('By role', { target: { roles: ['lead'] } })
    ]
}
window.api = {
    getTextHooks: async () => window.local,
    onTextHooksChanged: (cb) => { window.refresh = cb; return () => {} },
    getResourceMacs: async () => ({ others: [{ id: 'studio', name: 'Studio', reachable: true, hostIds: ['alias'] }] }),
    onHostCatalog: () => () => {},
    onSharedWork: () => () => {},
    getOtherMacTextHooks: async () => ({ ok: true, unread: 0, hooks: [] })
}
createRoot(document.getElementById('root')).render(<OtherMacBotHooks bot="cli" hostId="alias" active />)
`

test('T1903 remote bot shows known group hooks without attributing local mute, files or usage to the other Mac', async () => {
    const { page, close } = await openComponentPage(ENTRY, { appStyles: true })
    try {
        const section = page.locator('[data-bot-section="hooks"]')
        await expect(section).toContainText('Received')
        await expect(section.locator('[data-bot-hooks-empty]')).toHaveCount(0)
        await expect(section.locator('[data-bot-group-hook]')).toHaveCount(2)
        const received = section.locator('[data-bot-group-hook="Received"]')
        await expect(received).toContainText('reviewer')
        await expect(received).toContainText('Studio')
        await expect(received).not.toContainText(/Off|missing here|open sessions/)
        await received.locator('summary').click()
        await expect(received).toContainText('Check the release notes.')
        await expect(section.locator('[data-bot-group-hook="Selected"]')).toContainText('Off for all')
        await expect(section.locator('[data-bot-hooks-others]')).toContainText('1 more hook')
        await expect(section).toContainText('Check Studio')
        await page.evaluate('window.local = { group: local.group, hooks: [], receiving: false }; refresh()')
        await expect(section.locator('[data-bot-group-hook]')).toHaveCount(0)
        await expect(section).toContainText('Check Studio')
        await expect(section).not.toContainText('No hook on Studio')
        await page.evaluate('window.local = { hooks: [], group: { ...local.group, macs: [] } }; refresh()')
        await expect(section).not.toContainText('Check Studio')
    } finally {
        await close()
    }
})
