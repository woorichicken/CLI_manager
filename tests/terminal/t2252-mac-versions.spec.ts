import { expect, test } from '@playwright/test'
import os from 'os'
import path from 'path'
import { openComponentPage } from './fixtures/component-page'
import { closeApp, launchAppWithWorkspaces } from './helpers'

/**
 * T2252 — the System Monitor says which CLI Manager each Mac runs, and which one is behind the others. The row is the
 * app's own in a window without the app; the app itself answers for this Mac.
 */

const ENTRY = `
import { createRoot } from 'react-dom/client'
import '@r/design/tokens.css'
import { SystemMonitorPage } from '@r/components/SystemMonitorPage'

const GB = 1000 ** 3
const base = Date.now()
const recording = { state: 'on', since: base - 3_600_000, sizeBytes: 1, keepDays: 7 }
const now = (mac) => ({
    mac, recording, status: 'ok', corePercents: null, sessions: { count: 4, agents: 3, working: 1, waiting: 0, unseen: 0, memoryBytes: GB },
    now: { at: base, cpuPercent: 12, cores: 8, memory: { totalBytes: 32 * GB, inUseBytes: 16 * GB, compressedBytes: 0, movedToDiskBytes: 0, pressure: 'normal' }, disk: { freeBytes: 200 * GB, totalBytes: 1000 * GB } }
})
const mac = (id, name) => ({ id, name, hostIds: [id], direct: true, reachable: true, older: false, asOf: null })
const world = window.world = {
    versions: { here: '1.73.0', mini: '1.72.0', studio: '1.73.0', quiet: null },
    others: [mac('mini', 'Mini'), mac('studio', 'The studio Mac with a rather long name'), mac('quiet', 'Quiet')],
    asked: [], changed: () => {}, noNumbers: [], holdVersion: null, holdList: null
}
window.api = {
    getResourceMacs: async () => { await world.holdList; return { here: 'Desk', others: world.others } },
    getResourcesNow: async (id) => (world.noNumbers.includes(id) || world.others.find((one) => one.id === id)?.reachable === false ? { ok: false, message: 'Mini can not be reached.' } : { ok: true, value: now(id ?? 'Desk') }),
    getMacAppVersion: async (id) => { world.asked.push(id); if (id === 'mini' && world.holdVersion) { const old = world.holdVersion; world.holdVersion = null; await old; return '1.60.0' } return world.others.find((one) => one.id === id)?.reachable === false ? null : world.versions[id ?? 'here'] },
    getResourceHistory: async () => ({ ok: false, message: 'none' }),
    getResourcesAt: async () => ({ ok: false, message: 'none' }),
    getSystemInfo: async () => null,
    getStatusReport: async () => ({ configured: false }),
    onHostCatalog: (fn) => { world.changed = fn; return () => {} }
}
const root = createRoot(document.getElementById('root'))
world.close = () => root.render(null)
world.open = () => root.render(
    <div className="bg-ds-page" style={{ position: 'fixed', inset: 0 }}><SystemMonitorPage active onBack={() => {}} openSessions={new Set()} onShowSession={() => {}} /></div>
)
world.open()
`

interface World { versions: Record<string, string | null>; others: Array<{ id: string; reachable: boolean; asOf: number | null }>; asked: unknown[]; changed: () => void; noNumbers: string[]; holdVersion: Promise<void> | null; holdList: Promise<void> | null; close: () => void; open: () => void }

test('T2252 each Mac shows its version, the one behind says so, and one that never said shows none', async () => {
    const view = await openComponentPage(ENTRY, { appStyles: true })
    try {
        const { page, app } = view
        const row = (id: string) => page.locator(`[data-resource-mac="${id}"]`)
        const version = (id: string) => row(id).locator('[data-mac-version]')
        const change = (edit: (world: World) => void) => page.evaluate(`(${edit})(window.world); window.world.changed()`)
        const refresh = () => page.locator('[data-system-monitor-refresh]').click()

        const sized = async (width: number, label: string): Promise<void> => {
            await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(size, 800), width)
            await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width)
            if (process.env.T2252_SHOTS) await page.screenshot({ path: path.join(process.env.T2252_SHOTS, `${label}-versions-${width}.png`) })
        }
        if (process.env.T2252_BEFORE) {
            await expect(row('mini')).toContainText('OK')
            for (const width of [1200, 640]) await sized(width, 'before')
            return
        }

        await expect(version('here')).toHaveText('v1.73.0')
        await expect(version('mini')).toHaveText('v1.72.0 · older')
        await expect(version('mini')).toHaveAttribute('data-mac-version', 'behind')
        await expect(row('mini')).toHaveAttribute('title', /CLI Manager 1\.72\.0 — another Mac here runs 1\.73\.0/)
        await expect(version('studio')).toHaveText('v1.73.0')
        await expect(row('quiet')).toContainText('OK')
        await expect(version('quiet')).toHaveCount(0)

        for (const width of [1200, 640]) {
            await sized(width, 'after')
            const out = await page.locator('[data-resource-mac]').evaluateAll((nodes) => nodes.filter((node) => node.getBoundingClientRect().right > innerWidth || node.scrollWidth > node.clientWidth || node.getBoundingClientRect().height > 29).length)
            expect(out, `whole at ${width}`).toBe(0)
        }

        await change((world) => { world.others = world.others.map((one) => (one.id === 'mini' ? { ...one, reachable: false, asOf: Date.now() - 60_000 } : one)) })
        await refresh()
        await expect(row('mini')).toContainText('as of')
        await expect(version('mini'), 'it may have been updated since').toHaveText('v1.72.0')
        await expect(row('mini')).toHaveAttribute('title', /CLI Manager 1\.72\.0 when it last answered/)

        await change((world) => {
            world.others = world.others.map((one) => ({ ...one, reachable: true, asOf: null }))
            world.versions = { here: '1.73.0', mini: '1.73.1', studio: '1.73.0', quiet: null }
        })
        await refresh()
        await expect(version('mini')).toHaveText('v1.73.1')
        await expect(version('here'), 'this Mac can be the one behind').toHaveText('v1.73.0 · older')
    } finally {
        await view.close()
    }
})

test('T2252 an app too old to give its numbers still says it is older; one that does not say its version is not compared', async () => {
    const view = await openComponentPage(ENTRY, { appStyles: true })
    try {
        const { page } = view
        const row = (id: string) => page.locator(`[data-resource-mac="${id}"]`)
        const version = (id: string) => row(id).locator('[data-mac-version]')
        const change = (edit: (world: World) => void) => page.evaluate(`(${edit})(window.world)`)
        const refresh = () => page.locator('[data-system-monitor-refresh]').click()
        await expect(version('mini')).toHaveText('v1.72.0 · older')
        await change((world) => { world.noNumbers = ['mini']; world.versions.mini = '1.62.0' })
        await refresh()
        await expect(row('mini')).toContainText('no answer')
        await expect(version('mini')).toHaveText('v1.62.0 · older')
        await expect(row('mini')).toHaveAttribute('title', /CLI Manager 1\.62\.0 — another Mac here runs 1\.73\.0/)

        // its numbers come, its version does not: the newest one is not known to be running any more
        await change((world) => { world.noNumbers = []; world.versions = { here: '1.73.0', mini: '1.74.0', studio: '1.73.0', quiet: null } })
        await refresh()
        await expect(version('here')).toHaveText('v1.73.0 · older')
        await change((world) => { world.versions.mini = null })
        await refresh()
        await expect(version('here')).toHaveText('v1.73.0')
        await expect(version('mini')).toHaveText('v1.74.0')
        await expect(row('mini')).toHaveAttribute('title', /1\.74\.0 when it last answered/)
    } finally {
        await view.close()
    }
})

test('T2252 an answer that comes after the page closed is dropped, and a closed page asks nothing more', async () => {
    const view = await openComponentPage(ENTRY, { appStyles: true })
    try {
        const { page } = view
        const version = page.locator('[data-resource-mac="mini"] [data-mac-version]')
        const change = (edit: (world: World) => void) => page.evaluate(`(${edit})(window.world)`)
        await expect(version).toHaveText('v1.72.0 · older')
        await change((world) => { world.holdVersion = new Promise((done) => { Object.assign(window, { letVersion: done }) }) })
        await page.locator('[data-system-monitor-refresh]').click()
        await expect.poll(() => page.evaluate('window.world.holdVersion === null')).toBe(true)
        await change((world) => { world.close(); world.versions.mini = '1.73.0' })
        await expect(version).toHaveCount(0)
        await change((world) => world.open())
        await expect(version).toHaveText('v1.73.0')
        await page.evaluate('window.world.close()')
        await page.evaluate('window.letVersion()')
        await page.evaluate("window.world.versions.mini = null; window.world.open()")
        await expect(version, 'not the old answer').toHaveText('v1.73.0')

        await change((world) => { world.holdList = new Promise((done) => { Object.assign(window, { letList: done }) }); world.close() })
        await page.evaluate('window.world.open()')
        await page.evaluate('new Promise(requestAnimationFrame)')
        await page.evaluate('window.world.close()')
        await page.evaluate('new Promise(requestAnimationFrame)')
        await page.evaluate('window.world.asked.length = 0; window.letList()')
        await page.waitForTimeout(200)
        expect(await page.evaluate('window.world.asked')).toEqual([])
    } finally {
        await view.close()
    }
})

test('T2252 the app says its own version for this Mac', async () => {
    const ctx = await launchAppWithWorkspaces([{ id: 'studio', name: 'Studio', path: os.tmpdir(), sessions: [] }])
    try {
        const own = await ctx.app.evaluate(({ app }) => app.getVersion())
        await ctx.page.locator('button[title="System Monitor"]').click()
        await expect(ctx.page.locator('[data-resource-mac="here"] [data-mac-version]')).toHaveText(`v${own}`)
    } finally {
        await closeApp(ctx)
    }
})
