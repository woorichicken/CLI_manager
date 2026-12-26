import { expect, test } from '@playwright/test'
import { UsageListReader, maskUsageList, parseUsageList } from '../../src/main/UsageListReader'
import { PluginServer } from '../../src/main/plugins/PluginServer'
import { parsePluginManifest } from '../../src/main/plugins/pluginManifest'
import { AgentSwapReader } from '../../src/main/phone/phoneUsage'
import type { UsageSnapshot } from '../../src/shared/types'
import type { PluginCallResult } from '../../src/shared/plugins'

const now = Date.UTC(2026, 11, 27)
const readAt = new Date(now).toISOString()
const resetsAt = new Date(now + 3_600_000).toISOString()
const limit = { label: '7d', usedPercent: 18, resetsAt }
const account = { label: 'team', active: true, windows: [limit] }
const service = { name: 'Claude Code', agent: 'claude', rows: [account] }
const answer = { readAt, services: [service] }
const app: UsageSnapshot = { codex: { weekly: { label: '7d', usedPercent: 41, resetsAt: null, windowMinutes: 10080 }, updatedAt: now } }
const direct = JSON.stringify({
    schemaVersion: 1,
    accounts: [{ email: 'fiction@example.invalid', active: true, usage: { sevenDay: { pct: 31, resetsAt } } }],
    otherAgents: { codex: { status: 'ok', primary: { usedPercent: 27, windowMinutes: 10080, resetsAt } } }
})

test('T1640 usage requires a server and a nonempty title', () => {
    const entry = { id: 'usage-test', name: 'Example', version: '1', usage: { title: 'Account\nlimits' } }
    const parse = (extra: object) => parsePluginManifest(JSON.stringify({ ...entry, ...extra }))
    expect(parse({})).toHaveProperty('error')
    const server = 'server.mjs'
    for (const usage of [false, 'no', {}, { title: '  ' }, { title: 42 }]) expect(parse({ server, usage })).toHaveProperty('error')
    expect(parse({ server })).toMatchObject({ manifest: { usage: { title: 'Account limits' } } })
})

test('T1640 only bounded display fields survive, including embedded addresses and phone masking', async () => {
    const dirty = { ...account, label: 'team\nfiction@example.invalid', status: 'test', ignored: 'private', windows: [
        ...[-1, Infinity, NaN, '18'].map(usedPercent => ({ ...limit, usedPercent })),
        { ...limit, resetsAt: 'no' }, { ...limit, label: '' }, limit
    ] }
    const list = parseUsageList({ readAt, services: [null, { ...service, rows: [{ windows: 'no' }, dirty] }] }, now)!
    expect(list.services[0].rows).toEqual([{ ...account, label: 'team fi…@example.invalid', status: 'test' }])
    const masked = maskUsageList({ ...list, unavailable: 'x' }, () => 'masked')
    expect(masked).toMatchObject({ unavailable: 'masked', services: [{ name: 'masked', rows: [{ label: 'masked', status: 'masked', windows: [{ ...limit, label: 'masked' }] }] }] })
    expect(list.services[0].name).toBe(service.name)
    const long = 'a'.repeat(200)
    const many = { name: long, rows: Array(50).fill({ label: long, windows: Array(30).fill({ ...limit, label: long }) }) }
    const bounded = parseUsageList({ readAt, services: Array.from({ length: 30 }, (_, i) => ({ ...many, name: i + long })) }, now)!
    expect(bounded.services).toHaveLength(16)
    const first = bounded.services[0]
    expect(first.name.length).toBeLessThanOrEqual(64)
    expect(first.rows).toHaveLength(32)
    expect(first.rows[0].label!.length).toBeLessThanOrEqual(80)
    expect(first.rows[0].windows).toHaveLength(8)
    expect(first.rows[0].windows[0].label.length).toBeLessThanOrEqual(24)
})

test('T1640 a non-ok account survives missing or expired windows in plugin and direct readings', async () => {
    const expired = { ...limit, resetsAt: readAt }
    const problem = { ...account, status: 'token_expired', windows: [] }
    const rows = [problem, { ...problem, label: 'spare', active: false, windows: [expired] }, { ...problem, status: 'ok' }]
    expect(parseUsageList({ readAt, services: [{ ...service, rows }] }, now)?.services[0]?.rows).toEqual([
        problem, { ...problem, label: 'spare', active: false }
    ])
    const swap = new AgentSwapReader(async () => JSON.stringify({ schemaVersion: 1, accounts: [
        { alias: 'team', email: 'fixture@example.invalid', active: true, usageStatus: 'token_expired', usage: null }
    ] }), () => now)
    const reader = new UsageListReader(() => null, swap, () => ({}), () => now)
    expect((await reader.read()).services).toEqual([{ ...service, rows: [problem] }])
})

test('T1640 status-only Claude accounts keep the app windows until a direct window is available', async () => {
    const fiveHour = { label: '5h', usedPercent: 54, windowMinutes: 300, resetsAt: Date.parse(resetsAt) / 1000 }
    const sevenDay = { ...fiveHour, label: '7d', usedPercent: 22, windowMinutes: 10080 }
    const snapshot = { ...app, claude: { fiveHour, sevenDay, updatedAt: now } }
    const read = (reset: string) => {
        const swap = new AgentSwapReader(async () => JSON.stringify({ schemaVersion: 1, accounts: [
            { alias: 'work', email: 'work@example.invalid', active: true, usageStatus: 'unavailable' },
            { alias: 'home', email: 'home@example.invalid', usageStatus: 'api_key', lastGoodUsage: { sevenDay: { pct: 31, resetsAt: reset } } }
        ] }), () => now)
        return new UsageListReader(() => null, swap, () => snapshot, () => now).read()
    }
    const statusOnly = await read(readAt)
    expect(statusOnly.services.map(s => s.agent)).toEqual(['claude', 'codex'])
    expect(statusOnly.services[0].rows).toEqual([
        { label: 'work', active: true, status: 'unavailable', windows: [] },
        { label: 'home', active: false, status: 'api_key', windows: [] },
        { windows: [{ label: '5h', usedPercent: 54, resetsAt }, { label: '7d', usedPercent: 22, resetsAt }] }
    ])
    const mixed = await read(resetsAt)
    expect(mixed.services[0].rows).toHaveLength(2)
    expect(mixed.services[0].rows[1].windows).toEqual([{ ...limit, usedPercent: 31 }])
})

test('T1640 finite usage above the limit is displayed at 100 percent', async () => {
    const windows = [100.4, -1, Infinity, '103', NaN].map(usedPercent => ({ ...limit, usedPercent }))
    const list = parseUsageList({ readAt, services: [{ ...service, rows: [{ ...account, windows }] }] }, now)
    expect(list?.services[0]?.rows[0]?.windows).toEqual([{ ...limit, usedPercent: 100 }])
})

test('T1640 invalid answers fail, empty and expired windows are valid empty lists', async () => {
    for (const input of [null, {}, { ...answer, readAt: '2026' }, { readAt, services: {} }, { readAt, services: [{ name: 'bad' }] }]) {
        expect(parseUsageList(input, now)).toBeNull()
    }
    expect(parseUsageList({ readAt, services: [] }, now)?.services).toEqual([])
    expect(parseUsageList({ readAt, services: [{ ...service, rows: [{ windows: [{ ...limit, resetsAt: readAt }] }] }] }, now)?.services).toEqual([])
})

test('T1640 bar never starts aswap without a plugin, list prefers direct then tracker by service, Codex once', async () => {
    let runs = 0
    const swap = new AgentSwapReader(async () => { runs++; return direct }, () => now)
    const reader = new UsageListReader(() => null, swap, () => app, () => now)
    expect(reader.bar().services[0].rows[0].windows[0].usedPercent).toBe(app.codex!.weekly!.usedPercent)
    expect(runs).toBe(0)
    const list = await reader.read()
    expect(runs).toBe(1)
    expect(list.services.map(s => s.agent)).toEqual(['claude', 'codex'])
    expect(list.services[1].rows[0].windows).toEqual([{ ...limit, usedPercent: 27 }])
    expect(list.services[0].rows[0].label).toBe('fi…@example.invalid')
    const empty = new AgentSwapReader(async () => '')
    const tracker = new UsageListReader(() => null, empty, () => app, () => now)
    expect(await tracker.read()).toEqual(reader.bar())
    const expired = { claude: { updatedAt: now, sevenDay: { ...app.codex!.weekly!, resetsAt: now / 1000 } } }
    expect(new UsageListReader(() => null, empty, () => expired, () => now).bar().services).toEqual([])
})

test('T1640 first failure falls back, valid reply stands alone, a later failure keeps it for that provider only', async () => {
    let value: PluginCallResult = { ok: false, error: 'private' }
    let provider = { id: 'one', title: 'Example', read: async () => value }
    const swap = new AgentSwapReader(async () => direct, () => now)
    const reader = new UsageListReader(() => provider, swap, () => app, () => now)
    expect(await reader.read()).toMatchObject({ unavailable: provider.title, services: [{ agent: 'claude' }, { agent: 'codex' }] })
    value = { ok: true, result: answer }
    expect(await reader.read()).toEqual(answer)
    value = { ok: true, result: { services: 'no' } }
    expect(await reader.read()).toEqual({ ...answer, unavailable: provider.title, lastGood: true })
    provider = { ...provider, id: 'two' }
    expect((await reader.read()).lastGood).toBeFalsy()
    value = { ok: true, result: { readAt, services: [] } }
    expect((await reader.read()).services).toEqual([])
})

test('T1640 only a visible bar with a provider polls every five minutes and concurrent lists share the read', async () => {
    let clock = now
    let calls = 0
    let directCalls = 0
    const source = { id: 'example', title: 'Example', read: async () => {
        calls++
        return { ok: true as const, result: answer }
    } }
    let enabled = false
    const reader = new UsageListReader(() => enabled ? source : null, new AgentSwapReader(async () => { directCalls++; return direct }), () => app, () => clock)
    const interval = 5 * 60_000
    expect(reader.poll(true)).toBeNull()
    enabled = true
    expect(reader.poll(false)).toBeNull()
    expect(calls).toBe(0)
    expect(reader.poll(true)).toBe(interval)
    expect(await reader.read()).toEqual(answer)
    expect(calls).toBe(1)
    clock += interval - 1
    expect(reader.poll(true)).toBe(1)
    clock++
    expect(reader.poll(false)).toBeNull()
    expect(calls).toBe(1)
    expect(reader.poll(true)).toBe(interval)
    await reader.read()
    expect(calls).toBe(2)
    expect(directCalls).toBe(0)
    enabled = false
    expect(reader.poll(true)).toBeNull()
    expect(reader.bar().services[0].name).toBe('Codex')
})

test('T1640 a late answer cannot replace the next provider, a timeout keeps its last numbers', async () => {
    const path = await import('path')
    const root = path.resolve(__dirname, '../fixtures/plugins/hello-todos')
    const server = new PluginServer(path.join(root, 'server.js'), root, process.env, () => {})
    let resolve!: (value: PluginCallResult) => void
    const first = { id: 'first', title: 'First', read: () => new Promise<PluginCallResult>(finish => { resolve = finish }) }
    let slow = false
    const second = { id: 'second', title: 'Second', read: async (): Promise<PluginCallResult> => ({
        ok: true, result: slow ? await server.call('slow', {}, 100) : answer
    }) }
    let provider = first
    const reader = new UsageListReader(() => provider, new AgentSwapReader(async () => ''), () => app, () => now)
    const late = reader.read()
    provider = second
    resolve({ ok: true, result: { readAt, services: [] } })
    expect(await late).toEqual(answer)
    server.start()
    try {
        slow = true
        expect(await reader.read()).toEqual({ ...answer, unavailable: 'Second', lastGood: true })
        expect(reader.bar()).toEqual({ ...answer, unavailable: 'Second', lastGood: true })
    } finally {
        server.stop(true)
    }
})

test('T1640 switching off during a background read never starts the direct reader', async () => {
    let resolve!: (value: PluginCallResult) => void
    const source = { id: 'test', title: 'Example', read: () => new Promise<PluginCallResult>(finish => { resolve = finish }) }
    let runs = 0
    let enabled = true
    const reader = new UsageListReader(() => enabled ? source : null, new AgentSwapReader(async () => { runs++; return direct }), () => app, () => now)
    reader.poll(true)
    enabled = false
    reader.poll(true)
    resolve({ ok: false, error: 'off' })
    await new Promise<void>(done => setImmediate(done))
    expect(runs).toBe(0)
    expect(reader.bar().services[0].agent).toBe('codex')
})
