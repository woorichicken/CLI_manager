import { expect, test } from '@playwright/test'
import { openComponentPage } from './fixtures/component-page'

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { MacPicker } from '@r/components/SystemMonitor/MacPicker'
import { useMacs } from '@r/components/SystemMonitor/useResources'

const others = [
    { id: 'custom', name: 'West', displayName: 'Workshop', hostIds: ['h1'], direct: true, reachable: true, older: false, asOf: null },
    { id: 'display-only', name: '', displayName: 'Studio', hostIds: ['h2'], direct: true, reachable: true, older: false, asOf: null },
    { id: 'empty-display', name: 'Hidden', displayName: '', hostIds: [], direct: false, reachable: true, older: false, asOf: null },
    { id: 'empty-both', name: '', hostIds: [], direct: false, reachable: true, older: false, asOf: null },
    { id: 'own-name', name: 'East', hostIds: [], direct: false, reachable: true, older: false, asOf: null }
]

Object.assign(window, {
    api: {
        getResourceMacs: async () => ({ here: 'Here', others }),
        getResourcesNow: async () => ({ ok: true, value: { recording: { state: 'on', since: 1, sizeBytes: 1, keepDays: 7 }, now: null, corePercents: null } }),
        onHostCatalog: () => () => {}
    }
})

function Page() {
    const { macs, now } = useMacs(0)
    return <MacPicker macs={macs} now={now} chosen={null} onChoose={() => {}} />
}

createRoot(document.getElementById('root')!).render(<Page />)
`

test('T1941 MacPicker uses ownerMacName and falls back to Another Mac when empty', async () => {
    const view = await openComponentPage(ENTRY)
    try {
        const { page } = view
        await expect(page.locator('[data-resource-mac="here"]')).toHaveText('Here')
        await expect(page.locator('[data-resource-mac="custom"]')).toHaveText('Workshop')
        await expect(page.locator('[data-resource-mac="display-only"]')).toHaveText('Studio')
        await expect(page.locator('[data-resource-mac="empty-display"]')).toHaveText('Another Mac')
        await expect(page.locator('[data-resource-mac="empty-both"]')).toHaveText('Another Mac')
        await expect(page.locator('[data-resource-mac="own-name"]')).toHaveText('East')
    } finally {
        await view.close()
    }
})
