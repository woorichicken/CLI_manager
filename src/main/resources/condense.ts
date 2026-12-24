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
    memMB: number
    memPeakMB: number
    atLeast: boolean
}

type Packed = [number, number, number, number | null, number | null, number, number, 0 | 1]

export const packUsers = (rows: UserRow[]): string =>
    JSON.stringify(rows.map((r): Packed => [r.who, r.programs, r.processes, r.cpu, r.cpuPeak, r.memMB, r.memPeakMB, r.atLeast ? 1 : 0]))

export const unpackUsers = (text: string): UserRow[] =>
    (JSON.parse(text) as Packed[]).map(([who, programs, processes, cpu, cpuPeak, memMB, memPeakMB, atLeast]) => ({ who, programs, processes, cpu, cpuPeak, memMB, memPeakMB, atLeast: atLeast === 1 }))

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
        pressure: max(rows.map((r) => r.pressure)), diskFree: min(rows.map((r) => r.diskFree))
    }
}

/** The same for the users: who was there in any of the stretches is there in the whole, with its last memory and its highest. */
export function condenseUsers(stretches: Array<{ ms: number; users: UserRow[] }>): UserRow[] {
    const all = new Map<number, { last: UserRow; used: number; measuredMs: number; cpuPeak: number | null; memPeakMB: number }>()
    const total = stretches.reduce((sum, s) => sum + s.ms, 0)
    for (const { ms, users } of stretches) {
        for (const user of users) {
            const kept = all.get(user.who)
            all.set(user.who, {
                last: user,
                used: (kept?.used ?? 0) + (user.cpu ?? 0) * ms,
                measuredMs: (kept?.measuredMs ?? 0) + (user.cpu === null ? 0 : ms),
                cpuPeak: user.cpuPeak === null ? kept?.cpuPeak ?? null : Math.max(kept?.cpuPeak ?? 0, user.cpuPeak),
                memPeakMB: Math.max(kept?.memPeakMB ?? 0, user.memPeakMB)
            })
        }
    }
    return [...all.values()].map(({ last, used, measuredMs, cpuPeak, memPeakMB }) => ({
        ...last, cpu: measuredMs > 0 ? Math.round(used / total) : null, cpuPeak, memPeakMB
    }))
}
