import type { SystemInfo } from '../shared/types'
import { hookSaysRunning } from './hookRunning'

/**
 * Pure parts of the System Monitor tab (header button — a popover before fb-1203), kept free of Electron and
 * child_process so tests can feed them real command output.
 */

/**
 * Where user files live on macOS 10.15+. `/` is the sealed, read-only system volume:
 * `df /` reports its own few GB (11%) while the disk is nearly full (fb-1117 9aebd089).
 */
export const MAC_DATA_VOLUME = '/System/Volumes/Data'

/** Finder and "About This Mac" count storage in decimal units; matching them is the point. */
const BYTES_PER_GB = 1000 ** 3
const KIB = 1024

/** `df -kP` with the data volume first when it exists; `/` alone everywhere else. */
export function diskCommand(hasDataVolume: boolean): string {
    return hasDataVolume ? `df -kP ${MAC_DATA_VOLUME} /` : 'df -kP /'
}

/** "994 GB", "1.2 TB", "8.4 GB" — what Finder would print. */
export function formatStorage(bytes: number): string {
    const gb = bytes / BYTES_PER_GB
    if (gb >= 1000) return `${(gb / 1000).toFixed(1)} TB`
    if (gb >= 10) return `${Math.round(gb)} GB`
    return `${gb.toFixed(1)} GB`
}

/**
 * Read `df -kP <mounts>` output (POSIX format, 1024-byte blocks) and describe the disk the
 * way Finder does: used = size − available, so used + free adds up to the size.
 *
 * APFS volumes share one container, so the data volume's own "Used" leaves out the system
 * volume, snapshots and VM files; size − available counts everything that is taken.
 * Prefers the data volume's line, falls back to `/`, then to the first line.
 * Returns null when nothing parses.
 */
export function parseDiskUsage(dfOutput: string): SystemInfo['disk'] | null {
    const rows = dfOutput
        .split('\n')
        .slice(1)
        .map((line) => line.trim().split(/\s+/))
        // Filesystem, blocks, used, available, capacity, mounted on (a mount path may hold spaces)
        .filter((parts) => parts.length >= 6)
        .map((parts) => ({
            mount: parts.slice(5).join(' '),
            sizeKiB: Number(parts[1]),
            availableKiB: Number(parts[3])
        }))
        .filter((row) => Number.isFinite(row.sizeKiB) && Number.isFinite(row.availableKiB) && row.sizeKiB > 0)

    const row = rows.find((r) => r.mount === MAC_DATA_VOLUME)
        ?? rows.find((r) => r.mount === '/')
        ?? rows[0]
    if (!row) return null

    const available = Math.min(row.availableKiB, row.sizeKiB)
    const used = row.sizeKiB - available
    return {
        total: formatStorage(row.sizeKiB * KIB),
        used: formatStorage(used * KIB),
        available: formatStorage(available * KIB),
        usagePercent: `${Math.round((used / row.sizeKiB) * 100)}%`
    }
}

export interface SessionActivityReader {
    ids(): string[]
    hasExited(id: string): boolean
    screenStatus(id: string): { busy: boolean; question: string | null }
    showsIdleInputBox?(id: string): boolean
}

export interface SessionActivityHook {
    status?: string
    source?: string
    awaitingInput?: boolean
    at?: number
}

/**
 * How many sessions are working on a turn or waiting for the person right now: read when the System Monitor tab comes
 * to the front, and by the recording on each of its ticks (`only`: the sessions that run on this Mac). Same rule as the sidebar status dots
 * (SessionScreenStatusPoller.judge): a question — on screen or from a hook — is waiting,
 * otherwise a busy screen or a running hook is working.
 */
export function countSessionActivity(
    mirror: SessionActivityReader,
    hookStatus: (id: string) => SessionActivityHook | null,
    only?: ReadonlySet<string>
): { working: number; waiting: number } {
    let working = 0
    let waiting = 0
    for (const id of mirror.ids()) {
        if ((only && !only.has(id)) || mirror.hasExited(id)) continue
        const screen = mirror.screenStatus(id)
        const hook = hookStatus(id)
        if (screen.question !== null || hook?.awaitingInput === true) {
            waiting += 1
        } else if (screen.busy || hookSaysRunning(hook, { idleBox: mirror.showsIdleInputBox?.(id) ?? false }, Date.now())) {
            working += 1
        }
    }
    return { working, waiting }
}

/**
 * The same for the sessions `ids` that run on this Mac. One with no screen here (such as one another Mac opened, which this
 * one does not show) is `unseen`: whether it works is not known, and that is not «0 working».
 */
export function sessionActivityHere(
    mirror: SessionActivityReader,
    hookStatus: (id: string) => SessionActivityHook | null,
    ids: ReadonlySet<string>
): { working: number; waiting: number; unseen: number } {
    const seen = new Set(mirror.ids())
    return { ...countSessionActivity(mirror, hookStatus, ids), unseen: [...ids].filter((id) => !seen.has(id)).length }
}

/** The per-core counters `os.cpus()` reports (milliseconds since boot). */
export interface CpuTimes {
    user: number
    nice: number
    sys: number
    idle: number
    irq: number
}

const round1 = (value: number): number => Math.round(value * 10) / 10

/**
 * CPU use between two `os.cpus()` readings, as a whole and per core (fb-1129 2eef9f1a).
 *
 * The monitor used to run `top -l 1`: one sample, so its percentages come from a very short window and jump
 * from run to run (three back-to-back runs on an Apple M5 printed 45 %, 67 % and 35 % busy while the Mac sat
 * idle). The counters from two readings half a second apart are an average over a real window, and they give
 * each core's own figure. user = user + nice, sys = sys + irq, idle = idle; total = user + sys.
 * A core whose counters did not move (or went backwards) reads 0 %, and a pair of readings with a different
 * number of cores — a core went offline between them — gives null.
 */
export function cpuUsageBetween(
    before: readonly CpuTimes[],
    after: readonly CpuTimes[]
): { user: number; sys: number; idle: number; total: number; perCore: number[] } | null {
    if (before.length === 0 || before.length !== after.length) return null
    let user = 0
    let sys = 0
    let idle = 0
    const perCore: number[] = []
    after.forEach((now, index) => {
        const then = before[index]
        const dUser = Math.max(0, now.user + now.nice - (then.user + then.nice))
        const dSys = Math.max(0, now.sys + now.irq - (then.sys + then.irq))
        const dIdle = Math.max(0, now.idle - then.idle)
        const dTotal = dUser + dSys + dIdle
        user += dUser
        sys += dSys
        idle += dIdle
        perCore.push(dTotal > 0 ? round1(((dUser + dSys) / dTotal) * 100) : 0)
    })
    const total = user + sys + idle
    if (total <= 0) return { user: 0, sys: 0, idle: 100, total: 0, perCore }
    return {
        user: round1((user / total) * 100),
        sys: round1((sys / total) * 100),
        idle: round1((idle / total) * 100),
        total: round1(((user + sys) / total) * 100),
        perCore
    }
}

/**
 * Apple Silicon splits its cores into performance and efficiency levels: `sysctl -n hw.perflevel0.logicalcpu
 * hw.perflevel1.logicalcpu` prints one number per line (level 0 is the fast one). Anything else — an Intel Mac
 * prints an error for these keys, an old output has one line — gives null and the monitor shows the plain count.
 */
export function parsePerfLevels(sysctlOutput: string): { performance: number; efficiency: number } | null {
    const lines = sysctlOutput.trim().split('\n').map((line) => line.trim())
    if (lines.length !== 2 || !lines.every((line) => /^\d+$/.test(line))) return null
    const [performance, efficiency] = lines.map(Number)
    if (performance <= 0) return null
    return { performance, efficiency }
}

/** «10 cores», or «10 cores (4 P + 6 E)» when the split is known. */
export function describeCores(count: number, levels: { performance: number; efficiency: number } | null): string {
    const base = `${count} cores`
    if (!levels || levels.performance + levels.efficiency !== count) return base
    return levels.efficiency > 0 ? `${base} (${levels.performance} P + ${levels.efficiency} E)` : `${base} (${levels.performance} P)`
}
