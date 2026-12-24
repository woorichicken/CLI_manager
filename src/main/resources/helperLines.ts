/** The lines native/resources/main.swift prints (its header lists them), read into one block per tick. */

export interface OwnProcess { pid: number; ppid: number; start: number; cpuMs: number; reapedMs: number; memKB: number }
export interface OtherProcess { pid: number; ppid: number; cpuMs: number; residentKB: number }

export interface SystemReading {
    at: number
    cpuPermille: number
    memTotal: number
    demand: number
    used: number
    compressed: number
    swapUsed: number
    swapTotal: number
    /** kern.memorystatus_vm_pressure_level: 1 normal, 2 warning, 4 critical. */
    pressure: number
    diskFree: number
    diskTotal: number
    cores: number
    bootAt: number
    helperCpuMs: number
}

export interface HelperTick {
    system: SystemReading
    named: Array<{ pid: number; start: number; path: string }>
    own: OwnProcess[]
    /** This tick ends a minute: the one that looks at other users' programs too. */
    minute: boolean
    /** null when they were not looked at, or could not be. */
    others: OtherProcess[] | null
    footprints: Array<{ pid: number; memKB: number }> | null
}

const T_FIELDS = 14

export class HelperLines {
    private named: HelperTick['named'] = []
    private own: OwnProcess[] = []
    private others: OtherProcess[] = []
    private footprints: Array<{ pid: number; memKB: number }> = []
    private system: SystemReading | null = null

    /** The finished tick when `line` ends one. */
    take(line: string): HelperTick | null {
        const parts = line.split('\t')
        const kind = parts[0]
        if (kind === 'N' && parts.length >= 4) {
            this.named.push({ pid: Number(parts[1]), start: Number(parts[2]), path: parts.slice(3).join(' ') })
            return null
        }
        if (kind !== 'P' && kind !== 'O' && kind !== 'F' && kind !== 'T' && kind !== 'E') return null
        if (kind === 'E') return this.finish(parts[1] === 'o', parts[2] === 'f')
        const n = parts.slice(1).map(Number)
        if (n.some((value) => !Number.isFinite(value))) return null
        if (kind === 'P' && n.length === 6) this.own.push({ pid: n[0], ppid: n[1], start: n[2], cpuMs: n[3], reapedMs: n[4], memKB: n[5] })
        else if (kind === 'O' && n.length === 4) this.others.push({ pid: n[0], ppid: n[1], cpuMs: n[2], residentKB: n[3] })
        else if (kind === 'F' && n.length === 2) this.footprints.push({ pid: n[0], memKB: n[1] })
        else if (kind === 'T' && n.length === T_FIELDS) {
            this.system = {
                at: n[0], cpuPermille: n[1], memTotal: n[2], demand: n[3], used: n[4], compressed: n[5], swapUsed: n[6], swapTotal: n[7],
                pressure: n[8], diskFree: n[9], diskTotal: n[10], cores: n[11], bootAt: n[12] * 1000, helperCpuMs: n[13]
            }
        }
        return null
    }

    private finish(withOthers: boolean, withFootprints: boolean): HelperTick | null {
        const { system, named, own, others, footprints } = this
        this.system = null
        this.named = []
        this.own = []
        this.others = []
        this.footprints = []
        // ps or top that gave nothing (overdue, killed) is «not looked at», never «nobody else runs»
        return system && { system, named, own, minute: withOthers, others: withOthers && others.length ? others : null, footprints: withFootprints && footprints.length ? footprints : null }
    }
}
