import { test, expect } from '@playwright/test'
import { createRequire } from 'module'
import { saveMetrics } from './helpers'
import { CatalogNet, sessionRows } from './fixtures/host-catalog-net'

/**
 * T802 — decision 0030 slice 5 load, before and after (the person, 2026-12-22: «with three or more Macs, doesn't this
 * grow too much?»). Opt-in: HOST_CATALOG_PERF=1. Macs in one process (fixtures/host-catalog-net.ts): every call goes
 * through JSON both ways and is counted; one call is one `ssh -W` in the app (RemoteControlApi.forward). «Before» is
 * slice 1's HostCatalog from another checkout, bundled (Playwright does not compile TypeScript outside this repo):
 *   esbuild <old checkout>/src/main/HostCatalog.ts --bundle --platform=node --format=cjs --outfile=<x>.cjs
 *   HOST_CATALOG_OLD_SRC=<x>.cjs   (without it only «after» runs)
 * Results: results/<METRICS_LABEL>/t802-host-catalog-load.json.
 *
 * Not measured here: real ssh time (each call starts an ssh -W: about 50–70 ms on the tailnet, T690's note), the
 * renderer (T801's opt-in part counts IPC and sidebar renders in the app), two real Macs.
 */

const RUN = process.env.HOST_CATALOG_PERF === '1'
const OLD_SRC = process.env.HOST_CATALOG_OLD_SRC
const REPS = 5
const WARM_ROUNDS = 3
const ROUNDS = 6 // one minute of 10 s rounds

type Kind = 'old' | 'new'
type Topology = 'mesh' | 'hub'

interface RoundNumbers {
    requests: number
    sshCalls: number
    bytesUp: number
    bytesDown: number
    ipcPerMinutePerMac: number
    cpuMsPerMac: number[]
}

const median = (values: number[]): number => {
    const sorted = [...values].sort((a, b) => a - b)
    return sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0
}
const round2 = (value: number): number => Math.round(value * 100) / 100

async function oldModule(): Promise<{ HostCatalog: new (deps: unknown) => never } | undefined> {
    if (!OLD_SRC) return undefined
    return createRequire(__filename)(OLD_SRC) as { HostCatalog: new (deps: unknown) => never }
}

/** A network of `macs` Macs with `sessions` each; mesh: every Mac lists every other; hub: every Mac lists Mac 0 only. */
async function build(kind: Kind, topology: Topology, macs: number, sessions: number): Promise<CatalogNet> {
    const net = new CatalogNet(kind, await oldModule())
    const names = Array.from({ length: macs }, (_, i) => `m${i}`)
    for (const name of names) net.add(name, { rows: sessionRows(name, sessions) })
    for (const from of names) {
        for (const to of names) {
            if (from === to) continue
            if (topology === 'mesh' || (to === 'm0')) net.link(from, to)
        }
    }
    for (let i = 0; i < WARM_ROUNDS; i += 1) await net.round()
    return net
}

/** One minute of rounds; `change`: one session on m1 prints a new last line every round. */
async function measure(net: CatalogNet, change: boolean): Promise<RoundNumbers> {
    net.resetStats()
    const cpu: number[] = []
    const changing = net.macs.get('m1') ?? net.macs.get('m0')!
    for (let i = 0; i < ROUNDS; i += 1) {
        if (change) changing.rows = changing.rows.map((row, r) => (r === 0 ? { ...row, lastLine: `new output ${i}`, lastOutputAt: net.now } : row))
        const before = process.cpuUsage()
        await net.round()
        const used = process.cpuUsage(before)
        cpu.push((used.user + used.system) / 1000 / net.macs.size)
    }
    const links = [...net.macs.values()].reduce((sum, mac) => sum + mac.hosts.length, 0)
    const sent = [...net.macs.values()].reduce((sum, mac) => sum + mac.sent.length, 0)
    return {
        requests: net.stats.requests / ROUNDS,
        // each catalog call is one ssh -W; the daemon look (0024 3b) is one more per listed host, the same before and after
        sshCalls: net.stats.requests / ROUNDS + links,
        bytesUp: Math.round(net.stats.bytesUp / ROUNDS),
        bytesDown: Math.round(net.stats.bytesDown / ROUNDS),
        ipcPerMinutePerMac: round2(sent / net.macs.size),
        cpuMsPerMac: cpu
    }
}

test.describe('T802 catalog load, before and after', () => {
    test.skip(!RUN, 'opt-in: HOST_CATALOG_PERF=1')
    test.setTimeout(20 * 60_000)

    test('wire, main time, IPC and how long a stopped Mac takes to show', async () => {
        const kinds: Kind[] = OLD_SRC ? ['old', 'new'] : ['new']
        const result: Record<string, unknown> = { reps: REPS, roundsMeasured: ROUNDS, oldSource: OLD_SRC ?? null, measuredAt: new Date().toISOString() }

        // 1) wire a 10 s round, 20 sessions a Mac: nothing changes / one line changes every round
        const wire: Record<string, unknown>[] = []
        for (const macs of [2, 3, 5, 10]) {
            for (const kind of kinds) {
                for (const topology of (kind === 'old' ? ['mesh'] : ['mesh', 'hub']) as Topology[]) {
                    for (const change of [false, true]) {
                        const net = await build(kind, topology, macs, 20)
                        const numbers = await measure(net, change)
                        net.close()
                        wire.push({ macs, kind, topology, change, requests: numbers.requests, sshCalls: numbers.sshCalls, bytesUp: numbers.bytesUp, bytesDown: numbers.bytesDown, ipcPerMinutePerMac: numbers.ipcPerMinutePerMac })
                    }
                }
            }
        }
        result.wirePerRound = wire

        // 2) main time a round per Mac (all its asking and answering), 5 Macs that list each other, 20 · 100 · 500 sessions a Mac
        const main: Record<string, unknown>[] = []
        for (const sessions of [20, 100, 500]) {
            for (const kind of kinds) {
                for (const change of [false, true]) {
                    const medians: number[] = []
                    const maxes: number[] = []
                    let heapMb = 0
                    for (let rep = 0; rep < REPS; rep += 1) {
                        const heapBefore = process.memoryUsage().heapUsed
                        const net = await build(kind, 'mesh', 5, sessions)
                        const numbers = await measure(net, change)
                        heapMb = Math.max(heapMb, (process.memoryUsage().heapUsed - heapBefore) / 1024 / 1024 / 5)
                        net.close()
                        medians.push(median(numbers.cpuMsPerMac))
                        maxes.push(Math.max(...numbers.cpuMsPerMac))
                    }
                    main.push({
                        sessions, kind, change, macs: 5,
                        cpuMsPerRoundPerMac: { median: round2(median(medians)), min: round2(Math.min(...medians)), maxOfRounds: round2(median(maxes)) },
                        mainCpuPercent: round2((median(medians) / 10_000) * 100),
                        heapGrowthMbPerMac: round2(heapMb)
                    })
                }
            }
        }
        result.mainTime = main

        // 3) a Mac stops (as SIGSTOP or off) and comes back: seconds until another Mac shows it, and until it clears
        const detect: Record<string, unknown>[] = []
        for (const kind of kinds) {
            for (const topology of (kind === 'old' ? ['mesh'] : ['mesh', 'hub']) as Topology[]) {
                const net = await build(kind, topology, 3, 20)
                const stopped = net.macs.get('m2')!
                stopped.down = true
                let down = 0
                while (!net.view('m1', 'm2')?.unreachable && down < 30) {
                    await net.round()
                    down += 1
                }
                stopped.down = false
                let back = 0
                while (net.view('m1', 'm2')?.unreachable && back < 30) {
                    await net.round()
                    back += 1
                }
                net.close()
                detect.push({ kind, topology, via: topology === 'hub' ? 'passed on by m0' : 'm1 asks m2 itself', secondsUntilShownAtMost: down * 10, secondsUntilClearedAtMost: back * 10 })
            }
        }
        result.stoppedMac = detect

        saveMetrics('t802-host-catalog-load', result)
        console.log(`[T802] ${JSON.stringify(result)}`)
        const mesh10 = wire.filter((row) => row.macs === 10 && row.kind === 'new' && row.topology === 'mesh' && row.change === false)[0]
        expect(mesh10).toBeTruthy()
    })
})
