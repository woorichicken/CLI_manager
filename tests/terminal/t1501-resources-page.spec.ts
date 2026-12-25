import { test, expect, type Locator } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1501 — The System Monitor says what is kept and of when its numbers are: with the recording off or stopped, with
 * another Mac that stopped answering, and with a picked moment that the range has left behind. The page is drawn with a
 * `window.api` made here: nothing of this Mac is read, and no helper runs.
 */

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const MINI_CPU = '45%'

interface Scenario {
    state: 'on' | 'off' | 'failed'
    /** How long ago the first record is; null: nothing was ever recorded. */
    firstAgo: number | null
    /** How long ago the last one is. */
    lastAgo: number
}

const entry = (scenario: Scenario): string => `
import { createRoot } from 'react-dom/client'
import { SystemMonitorPage } from '@r/components/SystemMonitorPage'

const MINUTE = 60_000
const GB = 1000 ** 3
const LENGTH = { '1h': 60 * MINUTE, '6h': 360 * MINUTE, '24h': 1440 * MINUTE, '7d': 7 * 1440 * MINUTE }
const base = Date.now()
const { state, firstAgo, lastAgo } = ${JSON.stringify(scenario)}
const test = window.test = { down: false, later: 0, asked: [] }

const recording = { state, since: firstAgo === null ? null : base - firstAgo, sizeBytes: 1, keepDays: 7 }
const memory = { totalBytes: 32 * 1024 ** 3, inUseBytes: 16 * 1024 ** 3, compressedBytes: 0, movedToDiskBytes: 0, pressure: 'normal' }
const disk = { freeBytes: 200 * GB, totalBytes: 1000 * GB }
const recorded = (at) => firstAgo !== null && at >= base - firstAgo && (state === 'on' || at < base - lastAgo)
// each minute of the last hour has a number of its own: 10 an hour ago, 70 now
const cpuAt = (at) => Math.max(0, Math.round((at - base) / MINUTE) + 70)
const events = [['early', 50], ['late', 10]].map(([title, ago]) => ({ at: base - ago * MINUTE, kind: 'macos-memory-report', title, detail: 'made up', severe: false }))

const nowOf = (mac, cpuPercent) => ({
    mac, recording, status: 'ok', now: state === 'on' ? { at: base, cpuPercent, cores: 8, memory, disk } : null, corePercents: null,
    sessions: { count: 1, agents: 0, working: 0, waiting: 0, unseen: 0, memoryBytes: 0 }
})
const historyOf = (mac, range) => {
    const to = base + test.later
    const from = to - LENGTH[range]
    const stepMs = Math.max(MINUTE, LENGTH[range] / 240)
    const points = Array.from({ length: LENGTH[range] / stepMs }, (_, index) => {
        const at = from + index * stepMs
        const known = recorded(at)
        const of = (value) => (known ? value : null)
        return { at, busiestAt: of(at + stepMs / 2), cpuPercent: of(cpuAt(at)), cpuPeakPercent: of(cpuAt(at)), inUseBytes: of(memory.inUseBytes), movedToDiskBytes: of(0), movedToDiskPeakBytes: of(0), pressure: of('normal'), diskFreeBytes: of(disk.freeBytes) }
    })
    return { mac, from, to, stepMs, memoryTotalBytes: memory.totalBytes, points, events: events.filter(({ at }) => recorded(at) && at >= from), gaps: [], recording }
}
const answer = (macId, value) => (macId !== null && test.down ? { ok: false, message: 'Mini can\\'t be reached.' } : { ok: true, value: value(macId === null ? 'Here' : 'Mini') })

window.api = {
    getResourceMacs: async () => ({ here: 'Here', others: [{ id: 'mini', name: 'Mini', hostIds: ['h'], direct: true, reachable: true, older: false, asOf: null }] }),
    getResourcesNow: async (macId) => answer(macId, (mac) => nowOf(mac, macId === null ? 12 : 45)),
    getResourceHistory: async (macId, { range }) => {
        test.asked.push((macId ?? 'here') + ' ' + range)
        return answer(macId, (mac) => historyOf(mac, range))
    },
    getResourcesAt: async (macId, { time }) => answer(macId, (mac) => ({ mac, asked: time ?? base, at: null, grewSince: null, totals: null, users: [], usersTotal: 0 })),
    getSystemInfo: async () => ({
        cpu: { model: 'made up', count: 8, usage: { user: 0, sys: 0, idle: 0, total: 12 } },
        memory: { totalGB: '32', usedGB: '16', freeGB: '16', usagePercent: 50 }, disk: { total: '1.0 TB', used: '800 GB', available: '200 GB', usagePercent: '80%' },
        battery: null, uptime: { formatted: '1d', seconds: 86400 }, terminal: { activeSessionCount: 1, workspaceCount: 1, workingCount: 0, waitingCount: 0 }
    }),
    getStatusReport: async () => ({ configured: false }),
    onHostCatalog: () => () => {}
}
createRoot(document.getElementById('root')).render(<SystemMonitorPage active onBack={() => {}} openSessions={new Set()} onShowSession={() => {}} />)
`

type Page = Window & { test: { down: boolean; later: number; asked: string[] } }

let view: ComponentPage
const open = async (scenario: Scenario): Promise<void> => { view = await openComponentPage(entry(scenario)) }
test.afterEach(async () => { await view.close() })

const at = (selector: string): Locator => view.page.locator(selector)
const chart = (): Locator => at('[data-resource-chart]')
const stale = (): Locator => at('[data-resource-stale]')
const choose = (range: string): Promise<void> => at(`[data-resource-range="${range}"]`).click()
const refresh = (): Promise<void> => at('[data-system-monitor-refresh]').click()
/** The history is there, or the words in its place: no longer «Reading…». */
const read = (): Promise<void> => expect(at('[data-resource-chart], [data-resource-empty]:not([data-resource-empty="reading"])')).toHaveCount(1)

test.describe('T1501 with the recording off or stopped', () => {
    const DAYS_OFF: Scenario = { state: 'off', firstAgo: 5 * 24 * HOUR_MS, lastAgo: 2 * 24 * HOUR_MS }

    test('what was recorded before the range is not kept quiet', async () => {
        await open(DAYS_OFF)
        await read()
        // the chart with its empty stretch, or words that name the longer range or the day it goes back to
        const told = async (): Promise<boolean> => await chart().count() > 0 || /7d|[A-Z][a-z]{2} \d{1,2}/.test(await at('[data-resource-empty]').innerText())
        await expect.poll(told).toBe(true)
    })

    test('«No history yet» is not said of a Mac that has one', async () => {
        await open({ state: 'failed', firstAgo: 5 * 24 * HOUR_MS, lastAgo: 2 * HOUR_MS })
        await choose('1h')
        await read()
        await expect(view.page.getByText('No history yet')).toHaveCount(0)
    })

    test('the range that holds it draws it, and says that the recording is off', async () => {
        await open(DAYS_OFF)
        await choose('7d')
        await expect(chart()).toBeVisible()
        await expect(at('[data-resource-recording="off"]')).toContainText('Recording is off.')
    })

    test('a Mac that never recorded anything is told how to begin', async () => {
        await open({ state: 'off', firstAgo: null, lastAgo: 0 })
        await read()
        await expect(at('[data-resource-empty="off"]')).toContainText('The resource history is off')
        await expect(at('[data-resource-empty="off"] button')).toHaveText('Settings › General')
    })
})

test.describe('T1501 another Mac stops answering', () => {
    const cpu = (): Locator => at('[data-system-monitor="cpu"] [data-system-monitor-value]')

    test.beforeEach(async () => {
        await open({ state: 'on', firstAgo: 5 * 24 * HOUR_MS, lastAgo: 0 })
        await at('[data-resource-mac="mini"]').click()
        await expect(cpu()).toHaveText(MINI_CPU)
        await expect(chart()).toBeVisible()
        await view.page.evaluate(() => { (window as unknown as Page).test.down = true })
        await refresh()
        await expect(stale()).toContainText('is shown')
    })

    test('in a range not looked at before, its old numbers are not shown without their time', async () => {
        await choose('7d')
        await expect.poll(() => view.page.evaluate(() => (window as unknown as Page).test.asked.includes('mini 7d'))).toBe(true)
        await expect(stale()).toContainText('Mini can\'t be reached.')
        const honest = async (): Promise<boolean> => !(await cpu().allInnerTexts()).includes(MINI_CPU) || /\d\d:\d\d/.test(await stale().innerText())
        await expect.poll(honest).toBe(true)
    })

    test('in the range it answered for, its last answer stays with the time of it', async () => {
        await expect(chart()).toBeVisible()
        await expect(cpu()).toHaveText(MINI_CPU)
        await expect(stale()).toContainText(/What it answered at .*\d\d:\d\d is shown\./)
    })
})

test.describe('T1501 a picked moment while the range moves on', () => {
    /** Picks what happened then, and lets twenty minutes go by. */
    const pickAndWait = async (title: 'early' | 'late', cpuThen: string): Promise<void> => {
        await open({ state: 'on', firstAgo: 5 * 24 * HOUR_MS, lastAgo: 0 })
        await choose('1h')
        await at('[data-resource-event]').filter({ hasText: title }).click()
        await expect(chart()).toHaveAttribute('aria-valuetext', new RegExp(`CPU ${cpuThen},`))
        await view.page.evaluate((ms) => { (window as unknown as Page).test.later = ms }, 20 * MINUTE_MS)
        await refresh()
        // it happened 50 minutes before: the hour shown now begins after it
        await expect(at('[data-resource-event]').filter({ hasText: 'early' })).toHaveCount(0)
    }

    test('left behind, it is not given the numbers of the first moment in sight', async () => {
        await pickAndWait('early', '20%')
        await expect(chart()).not.toHaveAttribute('aria-valuetext', /CPU/)
    })

    test('still in sight, it keeps its own', async () => {
        await pickAndWait('late', '60%')
        await expect(chart()).toHaveAttribute('aria-valuetext', /CPU 60%,/)
    })
})
