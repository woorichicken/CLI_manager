import { test, expect } from '@playwright/test'
import { resourcesForAgent, zonedIso } from '../../src/renderer/src/components/SystemMonitor/forAgent'
import { openComponentPage } from './fixtures/component-page'

test('T1774 agent instructions use the selected Mac and time', () => {
    const at = Date.now()
    const record = { mac: 'Mini', asked: at, at, grewSince: null, totals: null, users: [], usersTotal: 0 }
    const remote = resourcesForAgent(record, [], true)
    expect(remote).not.toContain('get_resources_at')
    expect(remote).toContain('host_api')
    expect(remote).toContain('Mini')
    expect(remote).toContain('/v1/resources/at?time=' + encodeURIComponent(zonedIso(at)))
    const local = resourcesForAgent({ ...record, mac: 'Here' }, [], false)
    expect(local).toContain('get_resources_at')
    expect(local).not.toContain('host_api')
})

test('T1774 the local monitor follows now by default', async () => {
    const view = await openComponentPage(`
        import { createRoot } from 'react-dom/client'
        import { SystemMonitorPage } from '@r/components/SystemMonitorPage'
        const now = Date.now()
        const stepMs = 60000
        const at = now - stepMs
        const calls = []
        let others = [{ id: 'mini', name: 'Mini', reachable: true }]
        const recording = { state: 'on', since: at, sizeBytes: 1, keepDays: 7 }
        const points = [{ at, busiestAt: at, cpuPercent: 1, cpuPeakPercent: 1, inUseBytes: 1, movedToDiskBytes: 0, movedToDiskPeakBytes: 0, pressure: 'normal', diskFreeBytes: 1 }]
        window.api = {
            getResourceMacs: async () => ({here: 'Here', others}),
            onHostCatalog: (fn) => { window.localOnly = () => { others = []; fn() }; return () => {} },
            getResourcesNow: async () => ({ok: true, value: {recording, now: null, corePercents: null}}),
            getResourceHistory: async (mac) => ({ok: true, value: {
                mac, from: at, to: now, stepMs, memoryTotalBytes: 100, points, gaps: [], recording,
                events: [{ at, kind: 'macos-memory-report', title: mac ?? 'Here', detail: 'Sample', severe: false }]
            }}),
            getResourcesAt: async (mac, {time}) => {
                calls.push([mac, time ?? null])
                return {ok: true, value: {mac, asked: time ?? now, at: null, totals: null, users: [], usersTotal: 0}}
            },
            getStatusReport: async () => ({configured: false}), getSystemInfo: async () => null
        }
        Object.assign(window, {calls, at})
        createRoot(document.getElementById('root')).render(<SystemMonitorPage active onBack={() => {}} openSessions={new Set()} onShowSession={() => {}} />)
    `)
    try {
        const {page} = view
        const calls = () => page.evaluate(() => (window as any).calls)
        const at = await page.evaluate(() => (window as any).at)
        await page.locator('[data-resource-mac="mini"]').click()
        await page.locator('[data-resource-event]').filter({ hasText: 'mini' }).click()
        await expect.poll(calls).toContainEqual(['mini', at])
        await page.evaluate(() => (window as any).localOnly())
        await expect(page.locator('[data-resource-mac="here"]')).toHaveAttribute('aria-pressed', 'true')
        await expect.poll(async () => (await calls()).at(-1)[0]).toBeNull()
        expect(await calls()).not.toContainEqual([null, at])
        expect((await calls()).at(-1)).toEqual([null, null])
    } finally {
        await view.close()
    }
})
