import { test, expect } from '@playwright/test'
import { SHARED_ITEMS_MAX, type SharedCron, type SharedItem } from '../../src/shared/sharedWork'
import { readSharedBatch } from '../../src/main/sharedItemStore'
import { maskSecretLines } from '../../src/main/maskSecrets'
import { saveMetrics } from './helpers'
import { CatalogNet, sessionRows, sharedItems, type SimMac } from './fixtures/host-catalog-net'

/**
 * T883 — decision 0034 slice 1 load beside its table of 2026-12-23. Opt-in: SHARED_WORK_PERF=1, about half a minute.
 * Macs that all list each other, in one process, with as many jobs and items as the three real Macs hold (in turn).
 * «items» counts the JSON of the items alone; «all» is the whole exchange, 20 sessions a Mac included.
 */

const REAL = [{ crons: 15, items: 172 }, { crons: 6, items: 198 }, { crons: 1, items: 0 }]
const ROUNDS = 6
const median = (values: number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0
const kb = (bytes: number): number => Math.round((bytes / 1024) * 10) / 10

const itemBytes = (net: CatalogNet): number => net.wire.reduce((sum, call) => {
    for (const items of [call.asked.shared?.items, call.answered.shared?.items]) if (items?.length) sum += Buffer.byteLength(JSON.stringify(items))
    return sum
}, 0)

/** One edit of about 1 KB: two jobs renamed. */
function edit(mac: SimMac, stamp: number): void {
    let left = 2
    mac.items = mac.items.map((item): SharedItem => (item.kind === 'cron' && left-- > 0 ? { ...(item as SharedCron), name: `renamed ${stamp}` } : item))
}

test('T883 what sharing costs at 2, 5 and 10 Macs', async () => {
    test.skip(process.env.SHARED_WORK_PERF !== '1', 'opt-in: SHARED_WORK_PERF=1')
    test.setTimeout(120_000)
    const result: Record<string, unknown>[] = []
    for (const macs of [2, 5, 10]) {
        for (const shared of [false, true]) {
            const net = new CatalogNet()
            const names = Array.from({ length: macs }, (_, i) => `m${i}`)
            names.forEach((name, i) => net.add(name, { rows: sessionRows(name, 20), items: shared ? sharedItems(name, REAL[i % REAL.length]) : [] }))
            for (const from of names) for (const to of names) if (from !== to) net.link(from, to)
            for (let i = 0; i < 4; i += 1) await net.round()
            const start = { all: kb(net.stats.bytesUp + net.stats.bytesDown), items: kb(itemBytes(net)) }

            const minute = async (change: boolean): Promise<Record<string, number>> => {
                net.resetStats()
                const cpu: number[] = []
                for (let i = 0; i < ROUNDS; i += 1) {
                    if (change && shared) for (const mac of net.macs.values()) edit(mac, i)
                    const before = process.cpuUsage()
                    await net.round()
                    const used = process.cpuUsage(before)
                    cpu.push((used.user + used.system) / 1000 / macs)
                }
                return {
                    requests: net.stats.requests / ROUNDS, allKb: kb((net.stats.bytesUp + net.stats.bytesDown) / ROUNDS), itemsKb: kb(itemBytes(net) / ROUNDS),
                    cpuMsPerMac: Math.round(median(cpu) * 100) / 100
                }
            }
            const quiet = await minute(false)
            const busy = await minute(true)
            net.close()
            result.push({ macs, shared, startKb: start, quietRound: quiet, busyRound: busy })
            if (shared) expect(quiet.itemsKb, 'nothing changed, nothing travels').toBe(0)
        }
        const [without, withItems] = result.slice(-2) as Array<{ quietRound: { requests: number } }>
        expect(withItems.quietRound.requests, 'no request more').toBe(without.quietRound.requests)
    }

    // the most one exchange may bring from one Mac, read and masked on arrival
    const full = JSON.parse(JSON.stringify(sharedItems('x', { crons: 100, items: SHARED_ITEMS_MAX - 101 }))).map((item: SharedItem) => ({ ...item, owner: 'mac-x', version: 1 }))
    const times: number[] = []
    for (let i = 0; i < 5; i += 1) {
        const at = performance.now()
        expect(readSharedBatch({ items: full }, (text) => maskSecretLines([text], { joinLines: false }).lines[0]).items).toHaveLength(SHARED_ITEMS_MAX)
        times.push(performance.now() - at)
    }
    const arrival = { items: SHARED_ITEMS_MAX, kb: kb(Buffer.byteLength(JSON.stringify(full))), readMs: Math.round(median(times) * 10) / 10 }
    saveMetrics('t883-shared-work-load', { result, arrival })
    console.log(`[T883] ${JSON.stringify({ result, arrival })}`)
})
