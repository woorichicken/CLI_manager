import type { MemoryKnown } from '../../shared/resources'

/** What the log keeps: one row per minute, and per five minutes once it is a day old — averages, with the highest kept beside them. */

export interface SystemRow {
    /** The end of the stretch, and how long it was. */
    at: number
    ms: number
    cpu: number
    cpuPeak: number
    demand: number
    compressed: number
    swap: number
    swapPeak: number
    pressure: number
    diskFree: number
    memTotal: number
    diskTotal: number
}

export interface UserRow {
    /** Id of the name (kind, key, name, workspace) in the log. */
    who: number
    /** Id of the «what runs in it» words; 0 for none. */
    programs: number
    processes: number
    /** Tenths of a percent of one core; null: not measured. */
    cpu: number | null
    cpuPeak: number | null
    /** Not measured, and the next row that is measured holds the time of this one too. */
    cpuLater?: true
    memMB: number
    memPeakMB: number
    known: MemoryKnown
}

/** The last is there only for `cpuLater`. */
type Packed = [number, number, number, number | null, number | null, number, number, number, 1?]

/** Best known first. */
const KNOWN: MemoryKnown[] = ['exact', 'recent', 'at-least']
export const leastKnown = (a: MemoryKnown, b: MemoryKnown): MemoryKnown => (KNOWN.indexOf(a) >= KNOWN.indexOf(b) ? a : b)

export const packUsers = (rows: UserRow[]): string =>
    JSON.stringify(rows.map((r): Packed => {
        const packed: Packed = [r.who, r.programs, r.processes, r.cpu, r.cpuPeak, r.memMB, r.memPeakMB, KNOWN.indexOf(r.known)]
        if (r.cpuLater) packed[8] = 1
        return packed
    }))

export const unpackUsers = (text: string): UserRow[] =>
    (JSON.parse(text) as Packed[]).map(([who, programs, processes, cpu, cpuPeak, memMB, memPeakMB, known, later]) => ({ who, programs, processes, cpu, cpuPeak, memMB, memPeakMB, known: KNOWN[known] ?? 'at-least', ...(later && { cpuLater: true as const }) }))

const max = (values: number[]): number => values.reduce((a, b) => Math.max(a, b), -Infinity)
const min = (values: number[]): number => values.reduce((a, b) => Math.min(a, b), Infinity)

/** Several stretches as one: averages by how long each was, the highest use, the least free disk. */
export function condenseSystem(rows: SystemRow[]): SystemRow {
    const ms = rows.reduce((sum, r) => sum + r.ms, 0)
    const mean = (of: (r: SystemRow) => number): number => (ms > 0 ? rows.reduce((sum, r) => sum + of(r) * r.ms, 0) / ms : of(rows[rows.length - 1]))
    return {
        at: max(rows.map((r) => r.at)), ms,
        cpu: mean((r) => r.cpu), cpuPeak: max(rows.map((r) => r.cpuPeak)),
        demand: Math.round(mean((r) => r.demand)), compressed: Math.round(mean((r) => r.compressed)),
        swap: Math.round(mean((r) => r.swap)), swapPeak: max(rows.map((r) => r.swapPeak)),
        pressure: max(rows.map((r) => r.pressure)), diskFree: min(rows.map((r) => r.diskFree)),
        memTotal: rows[rows.length - 1].memTotal, diskTotal: rows[rows.length - 1].diskTotal
    }
}

/**
 * The same for the users: who was there in any of the stretches is there in the whole, with its last memory and its highest.
 * `sameUser`: the names in the log that are one user — a session renamed in between is not two.
 */
export function condenseUsers(stretches: Array<{ ms: number; users: UserRow[] }>, sameUser: (who: number) => string = String): UserRow[] {
    const all = new Map<string, { last: UserRow; used: number; measuredMs: number; unmeasuredMs: number; laterMs: number; cpuPeak: number | null; memPeakMB: number }>()
    const total = stretches.reduce((sum, s) => sum + s.ms, 0)
    for (const { ms, users } of stretches) {
        for (const { cpuLater, ...user } of users) {
            const key = sameUser(user.who)
            const kept = all.get(key)
            all.set(key, {
                last: user,
                used: (kept?.used ?? 0) + (user.cpu ?? 0) * ms,
                measuredMs: (kept?.measuredMs ?? 0) + (user.cpu === null ? 0 : ms),
                unmeasuredMs: (kept?.unmeasuredMs ?? 0) + (user.cpu === null && !cpuLater ? ms : 0),
                // told with the next that is measured; none comes in these stretches when it is still open at their end
                laterMs: user.cpu !== null ? 0 : (kept?.laterMs ?? 0) + (cpuLater ? ms : 0),
                cpuPeak: user.cpuPeak === null ? kept?.cpuPeak ?? null : Math.max(kept?.cpuPeak ?? 0, user.cpuPeak),
                memPeakMB: Math.max(kept?.memPeakMB ?? 0, user.memPeakMB)
            })
        }
    }
    return [...all.values()].map(({ last, used, measuredMs, unmeasuredMs, laterMs, cpuPeak, memPeakMB }) => ({
        // not there is 0, not measured is not
        ...last, cpu: measuredMs > 0 ? Math.round(used / (total - unmeasuredMs - laterMs)) : null, cpuPeak, memPeakMB
    }))
}
