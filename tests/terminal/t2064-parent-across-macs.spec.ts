import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { withTwoMacs } from './fixtures/two-macs'

test('T2064 Map follows the owner even after the viewer recorded the opener', async () => {
    await withTwoMacs(undefined, async ({ mac, miniHome, miniSession: opener, miniCall }) => {
        const { page } = mac
        const { url, token } = JSON.parse(readFileSync(join(miniHome, '.climanager', 'control-api.json'), 'utf8'))
        const response = await fetch(url + '/v1/sessions', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Caller-Session': opener },
            body: JSON.stringify({ workspaceId: 'ws-mini', name: 'Worker' })
        })
        expect(response.status).toBe(200)
        const child: string = (await response.json()).session.id
        const stored = () => page.evaluate(() => window.api.getSessionRelations())
        await expect.poll(stored, { timeout: 30_000 }).toMatchObject([{ from: opener, to: child, source: 'other-mac' }])
        await page.getByTestId('sidebar-view-menu').click()
        await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="map"]').click()
        const edge = (id: string) => page.locator(`[data-map-edge="${id}>${child}"]`)
        await expect(page.locator(`[data-map-node="${child}"]`)).toBeVisible()
        await expect(edge(opener)).toHaveCount(1)
        for (const name of ['Lead', 'New lead']) {
            const parent: string = (await miniCall('POST', '/v1/sessions', { workspaceId: 'ws-mini', name })).json.session.id
            expect((await miniCall('POST', `/v1/sessions/${parent}/relations`, { child })).json.added).toBe(true)
            await expect.poll(async () => page.evaluate(async id => (await window.api.retryHostCatalog()).hosts
                .flatMap(host => host.placed).find(item => item.id === id)?.under, child), { timeout: 30_000 }).toBe(parent)
            await expect(edge(parent)).toHaveCount(1)
            await expect(page.locator(`[data-map-edge$=">${child}"]`)).toHaveCount(1)
            expect(await stored()).toMatchObject([{ from: opener, to: child, source: 'other-mac' }])
        }
    })
})
